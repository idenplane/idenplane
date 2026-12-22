import { MCP_REGISTRATIONS, mcpRealm } from '../mcp/mcp-config.js';
import {
  checkMcpCapacity,
  validateMcpRegistration,
} from './mcp-registration.js';
import { Injectable, Logger } from '@nestjs/common';
import { withoutRemovedGrantTypes } from '../clients/grant-types.js';
import { Prisma, type Client, type Realm } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createLocalJWKSet, type JSONWebKeySet } from 'jose';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { CacheService } from '../cache/cache.service.js';
import { ClientsService } from '../clients/clients.service.js';
import { GROUPS_SCOPE } from '../scopes/group-membership-claim.js';
import type { UpdateClientDto } from '../clients/dto/update-client.dto.js';
import { clientJwksProblem } from '../client-auth/client-jwks.js';
import { safeGet } from '../common/security/safe-http-client.js';
import { EventsService } from '../events/events.service.js';
import {
  LoginEventType,
  OperationType,
  ResourceType,
} from '../events/event-types.js';
import {
  RegistrationError,
  validateRegistration,
  type StoredRegistrationMetadata,
  type ValidatedRegistration,
} from './client-registration-policy.js';
import { InitialAccessTokensService } from './initial-access-tokens.service.js';
import { signingAlgorithmProblem } from '../realms/signing-algorithm-settings.js';
import { tokenSigningAlgorithm } from '../crypto/signing-algorithms.js';

/** Who an admin event of a registration names as its actor. */
const REGISTRATION_ACTOR = 'client-registration';
const JWKS_FETCH_TIMEOUT_MS = 5_000;
const MAX_JWKS_BYTES = 256 * 1024;

/** What a registration request carries besides its body. */
export interface RegistrationRequest {
  /** The `Authorization` header (an initial or registration access token). */
  authorization?: string;
  ip?: string;
}

/** The token of an `Authorization: Bearer` header, or undefined. */
export function bearerToken(authorization: string | undefined) {
  const match = /^Bearer\s+([\x21-\x7e]+)\s*$/i.exec(authorization ?? '');
  return match?.[1];
}

const notEnabled = () =>
  new RegistrationError(
    'access_denied',
    'Client registration is not enabled for this realm',
    403,
  );
const invalidToken = (description: string) =>
  new RegistrationError('invalid_token', description, 401);

/** Policy errors can quote a callback (including credentials) or arbitrary JSON. */
function registrationLogDescription(description: string): string {
  if (description.startsWith('jwks_uri:'))
    return 'jwks_uri: key set check failed';
  return description
    .replace(
      /^(token_endpoint_auth_method|id_token_signed_response_alg) (?!"[\w-]{1,64}" ).* is not /s,
      '$1 [redacted] is not ',
    )
    .replace(/'.*'/s, "'[redacted]'")
    .replace(/\.kid ".*" is used twice/s, '.kid is used twice')
    .replace(/[\r\n]/g, ' ');
}

/** The client columns a client information response is built from. */
const INFO_SELECT = {
  id: true,
  clientId: true,
  clientType: true,
  clientSecret: true,
  name: true,
  redirectUris: true,
  postLogoutRedirectUris: true,
  grantTypes: true,
  tokenEndpointAuthMethod: true,
  idTokenSignedResponseAlg: true,
  jwks: true,
  jwksUri: true,
  requirePushedAuthorizationRequests: true,
  requireSignedRequestObject: true,
  requireDpopBoundTokens: true,
  serviceAccountUserId: true,
  registrationMetadata: true,
  createdAt: true,
} satisfies Prisma.ClientSelect;

type RegisteredClient = Prisma.ClientGetPayload<{ select: typeof INFO_SELECT }>;

/**
 * Dynamic client registration (RFC 7591) and client configuration
 * (RFC 7592), per realm and off until an admin turns it on.
 *
 * A registration needs an initial access token an admin created
 * (InitialAccessTokensService), or none when the realm also allows open
 * registration. Either way the realm's registration policy limits the client
 * (client-registration-policy.ts), it gets no roles, and it must ask for
 * consent. It gets a registration access token, stored hashed, to read,
 * update and delete its registration; every update replaces it.
 */
@Injectable()
export class ClientRegistrationService {
  private readonly logger = new Logger(ClientRegistrationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly cache: CacheService,
    private readonly clients: ClientsService,
    private readonly events: EventsService,
    private readonly initialAccessTokens: InitialAccessTokensService,
  ) {}

  /** RFC 7591 §3.1: registers a client. */
  async register(
    realm: Realm,
    body: unknown,
    req: RegistrationRequest,
  ): Promise<Record<string, unknown>> {
    return this.audited(realm, 'register', req, undefined, async () => {
      if (mcpRealm(realm)) return this.registerMcp(realm, body, req);
      if (!realm.clientRegistrationEnabled) throw notEnabled();
      const token = bearerToken(req.authorization);
      let initialAccessTokenId: string | null = null;
      if (token) {
        initialAccessTokenId = await this.initialAccessTokens.check(
          realm,
          token,
        );
        if (!initialAccessTokenId) {
          throw invalidToken('The initial access token is invalid or used up');
        }
      } else if (!realm.clientRegistrationOpen) {
        throw invalidToken('An initial access token is required');
      }

      const registration = await this.validated(realm, body);

      // Counted only now, so a refused request does not use the token up.
      if (
        initialAccessTokenId &&
        !(await this.initialAccessTokens.consume(initialAccessTokenId))
      ) {
        throw invalidToken('The initial access token is invalid or used up');
      }

      const clientId = randomUUID();
      const created = await this.clients.create(realm, {
        clientId,
        name: registration.clientName ?? undefined,
        clientType:
          registration.tokenEndpointAuthMethod === 'none'
            ? 'PUBLIC'
            : 'CONFIDENTIAL',
        redirectUris: registration.redirectUris,
        postLogoutRedirectUris: registration.postLogoutRedirectUris,
        grantTypes: registration.grantTypes,
        // A registered client is not vetted by an admin: its users decide.
        requireConsent: true,
        tokenEndpointAuthMethod: registration.tokenEndpointAuthMethod,
        idTokenSignedResponseAlg: registration.idTokenSignedResponseAlg,
        jwks: registration.jwks,
        jwksUri: registration.jwksUri,
        requirePushedAuthorizationRequests:
          registration.requirePushedAuthorizationRequests,
        requireSignedRequestObject: registration.requireSignedRequestObject,
        requireDpopBoundTokens: registration.dpopBoundAccessTokens,
      });
      const rawSecret =
        'clientSecret' in created && typeof created.clientSecret === 'string'
          ? created.clientSecret
          : undefined;

      const registrationAccessToken = this.crypto.generateSecret();
      await this.prisma.client.update({
        where: { id: created.id },
        data: {
          dynamicallyRegistered: true,
          registrationAccessTokenHash: this.crypto.sha256(
            registrationAccessToken,
          ),
          registrationMetadata: registration.metadata as Prisma.InputJsonValue,
        },
      });
      await this.assignScopes(realm, created.id, registration.clientScopes);
      await this.cache.invalidateClientCache(`${realm.id}:${clientId}`);

      const client = await this.load(realm, clientId);
      this.recordAdminEvent(realm, OperationType.CREATE, client, req);
      void this.events.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.CLIENT_REGISTER,
        clientId,
        ipAddress: req.ip,
        details: {
          ...(initialAccessTokenId ? { initialAccessTokenId } : { open: true }),
          grantTypes: registration.grantTypes,
          tokenEndpointAuthMethod: registration.tokenEndpointAuthMethod,
        },
      });
      return this.information(realm, client, {
        registrationAccessToken,
        clientSecret: rawSecret,
      });
    });
  }

  /**
   * Count and insert together across replicas. Unlike regular DCR there
   * are no default scopes and no RFC 7592 management token: a callback
   * cannot be replaced underneath an admin's existing consent.
   */
  private async registerMcp(
    realm: Realm,
    body: unknown,
    req: RegistrationRequest,
  ) {
    const r = validateMcpRegistration(body);
    const clientId = randomUUID();
    const realmId = realm.id;
    const isPublic = r.tokenEndpointAuthMethod === 'none';
    const clientSecret = isPublic ? undefined : this.crypto.generateSecret();
    const secretHash = clientSecret
      ? await this.crypto.hashSecret(clientSecret)
      : null;
    const client = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7204311864)`;
      checkMcpCapacity(
        await tx.client.count({ where: { realmId, ...MCP_REGISTRATIONS } }),
      );
      return tx.client.create({
        data: {
          realmId,
          clientId,
          name: r.clientName,
          dynamicallyRegistered: true,
          clientType: isPublic ? 'PUBLIC' : 'CONFIDENTIAL',
          clientSecret: secretHash,
          tokenEndpointAuthMethod: r.tokenEndpointAuthMethod,
          requireConsent: true,
          redirectUris: r.redirectUris,
          webOrigins: [],
          grantTypes: r.grantTypes,
          postLogoutRedirectUris: r.postLogoutRedirectUris,
          requirePushedAuthorizationRequests:
            r.requirePushedAuthorizationRequests,
          registrationMetadata: { ...r.metadata, idenplaneMcp: 'connector' },
          optionalScopes: {
            create: r.clientScopes.map((name) => ({
              clientScope: { connect: { realmId_name: { realmId, name } } },
            })),
          },
        },
        select: INFO_SELECT,
      });
    });
    this.recordAdminEvent(realm, OperationType.CREATE, client, req);
    void this.events.recordLoginEvent({
      realmId,
      type: LoginEventType.CLIENT_REGISTER,
      clientId,
      ipAddress: req.ip,
      details: {
        open: true,
        mcp: true,
        grantTypes: r.grantTypes,
        tokenEndpointAuthMethod: r.tokenEndpointAuthMethod,
      },
    });
    return this.information(realm, client, { clientSecret });
  }

  /** RFC 7592 §2.1: the client's registration. */
  async read(
    realm: Realm,
    clientId: string,
    req: RegistrationRequest,
  ): Promise<Record<string, unknown>> {
    return this.audited(realm, 'read', req, clientId, async () => {
      const { client, token } = await this.authenticate(realm, clientId, req);
      return this.information(realm, client, {
        registrationAccessToken: token,
      });
    });
  }

  /**
   * RFC 7592 §2.2: replaces the client's registration with the request's
   * (fields left out go back to their defaults) and its registration access
   * token with a new one.
   */
  async update(
    realm: Realm,
    clientId: string,
    body: unknown,
    req: RegistrationRequest,
  ): Promise<Record<string, unknown>> {
    return this.audited(realm, 'update', req, clientId, async () => {
      const { client } = await this.authenticate(realm, clientId, req);
      const b = (body ?? {}) as Record<string, unknown>;
      if (b['client_id'] !== clientId) {
        throw new RegistrationError(
          'invalid_client_metadata',
          'client_id must be the client being updated',
        );
      }
      for (const name of [
        'registration_access_token',
        'registration_client_uri',
        'client_id_issued_at',
        'client_secret_expires_at',
      ]) {
        if (b[name] !== undefined) {
          throw new RegistrationError(
            'invalid_client_metadata',
            `${name} must not be sent in an update`,
          );
        }
      }
      if (b['client_secret'] !== undefined) {
        const matches =
          typeof b['client_secret'] === 'string' &&
          client.clientSecret !== null &&
          (
            await this.crypto.verifySecret(
              client.clientSecret,
              b['client_secret'],
            )
          ).valid;
        if (!matches) {
          throw new RegistrationError(
            'invalid_client_metadata',
            'client_secret is not the client’s secret',
          );
        }
      }

      const registration = await this.validated(realm, body);
      const isPublic = registration.tokenEndpointAuthMethod === 'none';
      if (isPublic !== (client.clientType === 'PUBLIC')) {
        throw new RegistrationError(
          'invalid_client_metadata',
          'A registered client cannot change between public (none) and confidential authentication; register a new client',
        );
      }

      await this.clients.update(realm, clientId, {
        name: registration.clientName,
        redirectUris: registration.redirectUris,
        postLogoutRedirectUris: registration.postLogoutRedirectUris,
        grantTypes: registration.grantTypes,
        tokenEndpointAuthMethod: registration.tokenEndpointAuthMethod,
        idTokenSignedResponseAlg: registration.idTokenSignedResponseAlg,
        jwks: registration.jwks,
        jwksUri: registration.jwksUri,
        requirePushedAuthorizationRequests:
          registration.requirePushedAuthorizationRequests,
        requireSignedRequestObject: registration.requireSignedRequestObject,
        requireDpopBoundTokens: registration.dpopBoundAccessTokens,
      } as UpdateClientDto);

      // A secret only while a secret method is registered: a new one when
      // the client moves to one, none when it moves away.
      const usesSecret =
        registration.tokenEndpointAuthMethod.startsWith('client_secret_');
      let rawSecret: string | undefined;
      let secretData: { clientSecret: string | null } | undefined;
      if (usesSecret && client.clientSecret === null) {
        rawSecret = this.crypto.generateSecret();
        secretData = { clientSecret: await this.crypto.hashSecret(rawSecret) };
      } else if (!usesSecret && client.clientSecret !== null) {
        secretData = { clientSecret: null };
      }

      const serviceAccountUserId =
        registration.grantTypes.includes('client_credentials') &&
        !client.serviceAccountUserId
          ? (
              await this.prisma.user.create({
                data: {
                  realmId: realm.id,
                  username: `service-account-${clientId}`,
                  enabled: true,
                },
                select: { id: true },
              })
            ).id
          : undefined;

      const registrationAccessToken = this.crypto.generateSecret();
      await this.prisma.client.update({
        where: { id: client.id },
        data: {
          ...secretData,
          ...(serviceAccountUserId ? { serviceAccountUserId } : {}),
          registrationAccessTokenHash: this.crypto.sha256(
            registrationAccessToken,
          ),
          registrationMetadata: registration.metadata as Prisma.InputJsonValue,
        },
      });
      await this.assignScopes(realm, client.id, registration.clientScopes);
      await this.cache.invalidateClientCache(`${realm.id}:${clientId}`);

      const updated = await this.load(realm, clientId);
      this.recordAdminEvent(realm, OperationType.UPDATE, updated, req);
      void this.events.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.CLIENT_UPDATE,
        clientId,
        ipAddress: req.ip,
      });
      return this.information(realm, updated, {
        registrationAccessToken,
        clientSecret: rawSecret,
      });
    });
  }

  /** RFC 7592 §2.3: deletes the client. */
  async remove(
    realm: Realm,
    clientId: string,
    req: RegistrationRequest,
  ): Promise<void> {
    await this.audited(realm, 'delete', req, clientId, async () => {
      const { client } = await this.authenticate(realm, clientId, req);
      await this.clients.remove(realm, clientId);
      this.recordAdminEvent(realm, OperationType.DELETE, client, req);
      void this.events.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.CLIENT_DELETE,
        clientId,
        ipAddress: req.ip,
      });
    });
  }

  /** The URL of a client's configuration endpoint (RFC 7592 §1). */
  configurationUrl(realm: Pick<Realm, 'name'>, clientId: string): string {
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    return `${baseUrl}/realms/${realm.name}/clients-registrations/openid-connect/${encodeURIComponent(clientId)}`;
  }

  // ─── Internals ────────────────────────────────────────────────────────────

  /** Runs an operation and records a CLIENT_REGISTER_ERROR when it is refused. */
  private async audited<T>(
    realm: Realm,
    operation: 'register' | 'read' | 'update' | 'delete',
    req: RegistrationRequest,
    clientId: string | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof RegistrationError) {
        if (operation === 'register') {
          this.logger.warn(
            `Registration refused in realm ${realm.name}: error=${err.code} error_description=${registrationLogDescription(err.description)}`,
          );
        }
        void this.events.recordLoginEvent({
          realmId: realm.id,
          type: LoginEventType.CLIENT_REGISTER_ERROR,
          ...(clientId ? { clientId } : {}),
          ipAddress: req.ip,
          error: err.code,
          details: { operation, reason: err.description },
        });
      }
      throw err;
    }
  }

  /**
   * The registered client a registration access token is for. A client that
   * was not registered dynamically has no such token, so it is never found.
   */
  private async authenticate(
    realm: Realm,
    clientId: string,
    req: RegistrationRequest,
  ): Promise<{ client: RegisteredClient; token: string }> {
    if (!realm.clientRegistrationEnabled) throw notEnabled();
    const token = bearerToken(req.authorization);
    if (!token) throw invalidToken('A registration access token is required');
    const client = await this.prisma.client.findFirst({
      where: {
        realmId: realm.id,
        clientId,
        dynamicallyRegistered: true,
        registrationAccessTokenHash: this.crypto.sha256(token),
      },
      select: INFO_SELECT,
    });
    if (!client) {
      throw invalidToken(
        'The registration access token is invalid for this client',
      );
    }
    return { client, token };
  }

  /** The request against the policy, its scopes and its jwks_uri. */
  private async validated(
    realm: Realm,
    body: unknown,
  ): Promise<ValidatedRegistration> {
    const requested =
      body &&
      typeof body === 'object' &&
      typeof (body as Record<string, unknown>)['scope'] === 'string'
        ? ((body as Record<string, unknown>)['scope'] as string)
            .split(' ')
            .filter(Boolean)
        : [];
    const realmScopes =
      requested.length > 0
        ? await this.prisma.clientScope.findMany({
            where: { realmId: realm.id, name: { in: requested } },
            select: { name: true },
          })
        : [];
    const registration = validateRegistration(
      body,
      realm,
      new Set(realmScopes.map((s) => s.name)),
    );
    if (registration.jwksUri) await this.checkJwksUri(registration.jwksUri);
    const algProblem = await signingAlgorithmProblem(
      this.prisma,
      realm.id,
      'id_token_signed_response_alg',
      registration.idTokenSignedResponseAlg,
    );
    if (algProblem) {
      throw new RegistrationError('invalid_client_metadata', algProblem);
    }
    return registration;
  }

  /**
   * Fetches a registered `jwks_uri` once, through the SSRF-safe client (DNS
   * pinned, redirects checked, private addresses refused), so a client
   * cannot register keys nobody can read, nor make this server probe an
   * internal address later.
   */
  private async checkJwksUri(url: string): Promise<void> {
    let problem: string | undefined;
    try {
      const response = await safeGet(
        url,
        { Accept: 'application/json, application/jwk-set+json' },
        { timeoutMs: JWKS_FETCH_TIMEOUT_MS, maxBytes: MAX_JWKS_BYTES },
      );
      if (response.statusCode !== 200) {
        problem = `answered HTTP ${response.statusCode}`;
      } else {
        const keys = JSON.parse(response.body) as unknown;
        problem = clientJwksProblem(keys);
        if (!problem) createLocalJWKSet(keys as JSONWebKeySet);
      }
    } catch (err) {
      problem = err instanceof Error ? err.message : 'could not be fetched';
    }
    if (problem) {
      throw new RegistrationError(
        'invalid_client_metadata',
        `jwks_uri: ${problem}`,
      );
    }
  }

  /**
   * Gives the client exactly these realm client scopes (as optional scopes),
   * replacing the ones it had. The groups scope, even when seeded, needs
   * the realm's registration policy and an explicit request.
   */
  private async assignScopes(
    realm: Realm,
    clientDbId: string,
    names: string[],
  ): Promise<void> {
    const managed = {
      clientId: clientDbId,
      clientScope: { OR: [{ builtIn: false }, { name: GROUPS_SCOPE }] },
    };
    await this.prisma.clientDefaultScope.deleteMany({ where: managed });
    await this.prisma.clientOptionalScope.deleteMany({ where: managed });
    if (names.length === 0) return;
    const scopes = await this.prisma.clientScope.findMany({
      where: { realmId: realm.id, name: { in: names } },
      select: { id: true },
    });
    await this.prisma.clientOptionalScope.createMany({
      data: scopes.map((s) => ({ clientId: clientDbId, clientScopeId: s.id })),
    });
  }

  private async load(
    realm: Realm,
    clientId: string,
  ): Promise<RegisteredClient> {
    return this.prisma.client.findUniqueOrThrow({
      where: { realmId_clientId: { realmId: realm.id, clientId } },
      select: INFO_SELECT,
    });
  }

  /** RFC 7591 §3.2.1 client information response (RFC 7592 §3). */
  private information(
    realm: Realm,
    client: RegisteredClient,
    extra: { registrationAccessToken?: string; clientSecret?: string },
  ): Record<string, unknown> {
    const metadata = (client.registrationMetadata ??
      {}) as StoredRegistrationMetadata;
    const usesCode = client.grantTypes.includes('authorization_code');
    return {
      client_id: client.clientId,
      ...(extra.clientSecret
        ? { client_secret: extra.clientSecret, client_secret_expires_at: 0 }
        : {}),
      client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
      ...(extra.registrationAccessToken && {
        registration_access_token: extra.registrationAccessToken,
        registration_client_uri: this.configurationUrl(realm, client.clientId),
      }),
      ...(client.name ? { client_name: client.name } : {}),
      redirect_uris: client.redirectUris,
      ...(client.postLogoutRedirectUris.length > 0
        ? { post_logout_redirect_uris: client.postLogoutRedirectUris }
        : {}),
      grant_types: withoutRemovedGrantTypes(client.grantTypes),
      response_types: metadata.response_types ?? (usesCode ? ['code'] : []),
      token_endpoint_auth_method:
        client.tokenEndpointAuthMethod ??
        (client.clientType === 'PUBLIC' ? 'none' : 'client_secret_basic'),
      // A client registered before 0.29.0 has none stored: the realm's
      // default signs its ID tokens.
      id_token_signed_response_alg: tokenSigningAlgorithm(
        realm,
        client.idTokenSignedResponseAlg,
      ),
      ...(client.jwks ? { jwks: client.jwks } : {}),
      ...(client.jwksUri ? { jwks_uri: client.jwksUri } : {}),
      require_pushed_authorization_requests:
        client.requirePushedAuthorizationRequests,
      require_signed_request_object: client.requireSignedRequestObject,
      ...(client.requireDpopBoundTokens
        ? { dpop_bound_access_tokens: true }
        : {}),
      ...(metadata.scope ? { scope: metadata.scope } : {}),
      ...(metadata.client_uri ? { client_uri: metadata.client_uri } : {}),
      ...(metadata.logo_uri ? { logo_uri: metadata.logo_uri } : {}),
      ...(metadata.tos_uri ? { tos_uri: metadata.tos_uri } : {}),
      ...(metadata.policy_uri ? { policy_uri: metadata.policy_uri } : {}),
      ...(metadata.contacts ? { contacts: metadata.contacts } : {}),
      ...(metadata.software_id ? { software_id: metadata.software_id } : {}),
      ...(metadata.software_version
        ? { software_version: metadata.software_version }
        : {}),
    };
  }

  /** The change in the realm's admin event trail, by "client-registration". */
  private recordAdminEvent(
    realm: Realm,
    operationType: (typeof OperationType)[keyof typeof OperationType],
    client: Pick<Client, 'clientId' | 'grantTypes' | 'redirectUris'>,
    req: RegistrationRequest,
  ): void {
    void this.events
      .recordAdminEvent({
        realmId: realm.id,
        adminUserId: REGISTRATION_ACTOR,
        operationType,
        resourceType: ResourceType.CLIENT,
        resourcePath: `/realms/${realm.name}/clients-registrations/openid-connect/${client.clientId}`,
        ...(operationType === OperationType.DELETE
          ? {}
          : {
              representation: {
                clientId: client.clientId,
                grantTypes: client.grantTypes,
                redirectUris: client.redirectUris,
              },
            }),
        ipAddress: req.ip,
      })
      .catch((err: unknown) =>
        this.logger.warn(
          `Could not record the registration event: ${(err as Error).message}`,
        ),
      );
  }
}
