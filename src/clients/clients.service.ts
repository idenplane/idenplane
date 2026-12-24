import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { Prisma } from '@prisma/client';
import type { PageRequest } from '../common/dto/pagination.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { ScopeSeedService } from '../scopes/scope-seed.service.js';
import { GROUPS_SCOPE } from '../scopes/group-membership-claim.js';
import { CacheService } from '../cache/cache.service.js';
import { CorsOriginService } from '../cors/cors-origin.service.js';
import { redirectUriListProblem } from '../common/redirect-uri.utils.js';
import { CreateClientDto } from './dto/create-client.dto.js';
import { UpdateClientDto } from './dto/update-client.dto.js';
import {
  clientAuthSettingsProblem,
  type ClientAuthSettings,
} from './client-auth-settings.js';
import { signingAlgorithmProblem } from '../realms/signing-algorithm-settings.js';
import { withoutRemovedGrantTypes } from './grant-types.js';
import { normalizeWebOrigin } from './web-origin.js';

const CLIENT_SELECT = {
  id: true,
  realmId: true,
  clientId: true,
  clientType: true,
  name: true,
  description: true,
  enabled: true,
  redirectUris: true,
  postLogoutRedirectUris: true,
  allowInsecureWildcardRedirectUris: true,
  webOrigins: true,
  grantTypes: true,
  requireConsent: true,
  backchannelLogoutUri: true,
  backchannelLogoutSessionRequired: true,
  idTokenSignedResponseAlg: true,
  accessTokenSignedResponseAlg: true,
  serviceAccountUserId: true,
  requiredAcr: true,
  stepUpCacheDuration: true,
  tokenEndpointAuthMethod: true,
  tlsClientAuthSubjectDn: true,
  tlsClientAuthSanDns: true,
  tlsClientAuthSanUri: true,
  tlsClientAuthSanIp: true,
  tlsClientAuthSanEmail: true,
  tlsClientCertificateBoundAccessTokens: true,
  requirePushedAuthorizationRequests: true,
  requireSignedRequestObject: true,
  requireDpopBoundTokens: true,
  jwks: true,
  jwksUri: true,
  nhiIdentityId: true,
  resourceIdentifier: true,
  requireApiScope: true,
  apiScopes: { select: { clientScope: { select: { name: true } } } },
  baseUrl: true,
  policyEnforcementMode: true,
  tokenExchangeAudiences: true,
  dynamicallyRegistered: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * A client as the admin API returns it. A grant type 1.0 removed (the
 * password grant) that a client stored before 1.0 still lists is left out:
 * it grants nothing, and the next save drops it from the row.
 */
function presented(
  client: Prisma.ClientGetPayload<{ select: typeof CLIENT_SELECT }>,
) {
  return {
    ...client,
    grantTypes: withoutRemovedGrantTypes(client.grantTypes),
    requireApiScope: client.requireApiScope ?? false,
    apiScopes: client.apiScopes?.map((a) => a.clientScope.name).sort() ?? [],
  };
}

/**
 * The settings of an NHI-backed client that only the NHI binding may set: it
 * is CONFIDENTIAL, `client_credentials` only, authenticates with its
 * identity's certificates and always receives bound tokens.
 */
const NHI_LOCKED_FIELDS = [
  'clientType',
  'publicClient',
  'tokenEndpointAuthMethod',
  'tlsClientAuthSubjectDn',
  'tlsClientAuthSanDns',
  'tlsClientAuthSanUri',
  'tlsClientAuthSanIp',
  'tlsClientAuthSanEmail',
  'tlsClientCertificateBoundAccessTokens',
  'jwks',
  'jwksUri',
  'grantTypes',
] as const;

/** What the NHI binding asks for when it creates an identity's client. */
export interface NhiBackedClientInput {
  clientId: string;
  name: string;
  nhiIdentityId: string;
  tokenEndpointAuthMethod:
    | 'tls_client_auth'
    | 'self_signed_tls_client_auth'
    // The secrets of the identity's OAUTH credentials (NhiTokenService).
    | 'client_secret_basic'
    | 'client_secret_post';
}

/** The authentication fields a create or update may set. */
const AUTH_FIELDS = [
  'tokenEndpointAuthMethod',
  'tlsClientAuthSubjectDn',
  'tlsClientAuthSanDns',
  'tlsClientAuthSanUri',
  'tlsClientAuthSanIp',
  'tlsClientAuthSanEmail',
  'jwks',
  'jwksUri',
] as const;

type AuthFieldValues = Pick<ClientAuthSettings, (typeof AUTH_FIELDS)[number]>;

/** The DTO's authentication fields, `null` clearing one, absent ones left out. */
function authFieldsFrom(dto: UpdateClientDto): Partial<AuthFieldValues> {
  const values: Partial<AuthFieldValues> = {};
  for (const field of AUTH_FIELDS) {
    if (dto[field] !== undefined) {
      (values as Record<string, unknown>)[field] =
        dto[field] === '' ? null : dto[field];
    }
  }
  return values;
}

/**
 * The authentication fields as Prisma data: a `null` JWK Set clears the
 * Json column (Prisma.DbNull), which a plain null cannot.
 */
function authData(values: Partial<AuthFieldValues>) {
  const { jwks, ...rest } = values;
  return {
    ...rest,
    ...(jwks === undefined
      ? {}
      : {
          jwks: jwks === null ? Prisma.DbNull : (jwks as Prisma.InputJsonValue),
        }),
  };
}

/**
 * Redirect URIs match exactly since 0.11.0 (RFC 9700): a wildcard is saved
 * only on a client that opts into insecure wildcards, and a fragment never.
 */
function assertRedirectUris(
  redirectUris: readonly string[] | undefined,
  postLogoutRedirectUris: readonly string[] | undefined,
  allowWildcard: boolean,
): void {
  const problem =
    redirectUriListProblem('redirectUris', redirectUris, allowWildcard) ??
    redirectUriListProblem(
      'postLogoutRedirectUris',
      postLogoutRedirectUris,
      allowWildcard,
    );
  if (problem) throw new BadRequestException(problem);
}

function assertAuthSettings(settings: ClientAuthSettings): void {
  const problem = clientAuthSettingsProblem(settings);
  if (problem) throw new BadRequestException(problem);
}

@Injectable()
export class ClientsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly scopeSeedService: ScopeSeedService,
    private readonly cache: CacheService,
    private readonly corsOriginService: CorsOriginService,
  ) {}

  async create(realm: Realm, dto: CreateClientDto) {
    const webOrigins = this.validateWebOrigins(dto.webOrigins);
    assertRedirectUris(
      dto.redirectUris,
      dto.postLogoutRedirectUris,
      dto.allowInsecureWildcardRedirectUris ?? false,
    );
    const existing = await this.prisma.client.findUnique({
      where: {
        realmId_clientId: { realmId: realm.id, clientId: dto.clientId },
      },
    });
    if (existing) {
      throw new ConflictException(
        `Client '${dto.clientId}' already exists in realm '${realm.name}'`,
      );
    }

    // Resolve clientType: explicit field takes precedence, then the publicClient
    // convenience alias, then the default of CONFIDENTIAL.
    const clientType =
      dto.clientType ?? (dto.publicClient === true ? 'PUBLIC' : 'CONFIDENTIAL');
    const auth = authFieldsFrom(dto);
    assertAuthSettings({
      clientType,
      tokenEndpointAuthMethod: null,
      tlsClientAuthSubjectDn: null,
      tlsClientAuthSanDns: null,
      tlsClientAuthSanUri: null,
      tlsClientAuthSanIp: null,
      tlsClientAuthSanEmail: null,
      ...auth,
    });
    let rawSecret: string | undefined;
    let secretHash: string | undefined;

    // A client that authenticates with a certificate gets no secret: it
    // could never use one.
    const usesSecret =
      !auth.tokenEndpointAuthMethod ||
      auth.tokenEndpointAuthMethod.startsWith('client_secret_');
    if (clientType === 'CONFIDENTIAL' && usesSecret) {
      rawSecret = this.crypto.generateSecret();
      secretHash = await this.crypto.hashSecret(rawSecret);
    }

    await this.assertSigningAlgorithms(realm, dto);
    const grantTypes = dto.grantTypes ?? ['authorization_code'];
    const resourceIdentifier = await this.resourceIdentifierFor(
      realm,
      dto.resourceIdentifier,
    );
    const apiScopes = await this.apiScopesFor(realm, dto, resourceIdentifier);
    const tokenExchangeAudiences = await this.tokenExchangeAudiencesFor(
      realm,
      dto.tokenExchangeAudiences,
    );

    // Create service account user if client_credentials grant is enabled
    let serviceAccountUserId: string | undefined;
    if (
      grantTypes.includes('client_credentials') &&
      clientType === 'CONFIDENTIAL'
    ) {
      const saUsername = `service-account-${dto.clientId}`;
      const saUser = await this.prisma.user.create({
        data: {
          realmId: realm.id,
          username: saUsername,
          enabled: true,
        },
      });
      serviceAccountUserId = saUser.id;
    }

    const client = await this.prisma.client.create({
      data: {
        realmId: realm.id,
        clientId: dto.clientId,
        clientSecret: secretHash,
        clientType,
        name: dto.name,
        description: dto.description,
        enabled: dto.enabled,
        redirectUris: dto.redirectUris ?? [],
        postLogoutRedirectUris: dto.postLogoutRedirectUris ?? [],
        allowInsecureWildcardRedirectUris:
          dto.allowInsecureWildcardRedirectUris ?? false,
        webOrigins: webOrigins ?? [],
        grantTypes,
        requireConsent: dto.requireConsent ?? false,
        backchannelLogoutUri: dto.backchannelLogoutUri,
        backchannelLogoutSessionRequired: dto.backchannelLogoutSessionRequired,
        idTokenSignedResponseAlg: dto.idTokenSignedResponseAlg ?? null,
        accessTokenSignedResponseAlg: dto.accessTokenSignedResponseAlg ?? null,
        resourceIdentifier,
        requireApiScope: dto.requireApiScope,
        apiScopes: apiScopes && { create: apiScopes },
        baseUrl: dto.baseUrl || null,
        policyEnforcementMode: dto.policyEnforcementMode,
        tokenExchangeAudiences,
        serviceAccountUserId,
        requiredAcr: dto.requiredAcr,
        stepUpCacheDuration: dto.stepUpCacheDuration,
        tlsClientCertificateBoundAccessTokens:
          dto.tlsClientCertificateBoundAccessTokens,
        requirePushedAuthorizationRequests:
          dto.requirePushedAuthorizationRequests,
        requireSignedRequestObject: dto.requireSignedRequestObject,
        requireDpopBoundTokens: dto.requireDpopBoundTokens,
        ...authData(auth),
      },
      select: CLIENT_SELECT,
    });

    // Assign default and optional scopes to the new client
    await this.assignBuiltInScopes(realm.id, client.id);

    // A new client may introduce additional allowed origins — bust the CORS cache.
    await this.cache.invalidateCorsOrigins();
    this.corsOriginService.invalidateLocalCache();

    return {
      ...presented(client),
      ...(rawSecret
        ? {
            clientSecret: rawSecret,
            secretDisplayedOnce: true,
            secretWarning:
              'This is the only time the client secret will be shown. Store it securely — it cannot be retrieved again.',
          }
        : {}),
    };
  }

  /**
   * The OAuth client of an NHI identity (RFC 8705 NHI binding):
   * CONFIDENTIAL, `client_credentials` only, no secret and no service
   * account (its tokens' subject is the client itself), authenticated by a
   * certificate method against the identity's credentials, and always
   * issuing certificate-bound tokens. A database trigger refuses an identity
   * of another realm. A taken `clientId` or an identity that already has a
   * client is a unique violation (P2002), left to the caller.
   */
  async createForNhiIdentity(realm: Realm, input: NhiBackedClientInput) {
    const client = await this.prisma.client.create({
      data: {
        realmId: realm.id,
        clientId: input.clientId,
        clientSecret: null,
        clientType: 'CONFIDENTIAL',
        name: input.name,
        redirectUris: [],
        postLogoutRedirectUris: [],
        webOrigins: [],
        grantTypes: ['client_credentials'],
        requireConsent: false,
        tokenEndpointAuthMethod: input.tokenEndpointAuthMethod,
        // Bound to the certificate that authenticated it; a secret method
        // has none to bind to.
        tlsClientCertificateBoundAccessTokens:
          input.tokenEndpointAuthMethod.endsWith('tls_client_auth'),
        nhiIdentityId: input.nhiIdentityId,
      },
      select: CLIENT_SELECT,
    });
    await this.assignBuiltInScopes(realm.id, client.id);
    return presented(client);
  }

  /** An NHI-backed client's identity, or `null` (from the row, not the cache). */
  private async nhiIdentityOf(clientDbId: string): Promise<string | null> {
    const row = await this.prisma.client.findUnique({
      where: { id: clientDbId },
      select: { nhiIdentityId: true },
    });
    return row?.nhiIdentityId ?? null;
  }

  /**
   * Refuses an update of an NHI-backed client that would change how it
   * authenticates or what it may ask for (NHI_LOCKED_FIELDS). Sending the
   * value the binding gave a field is allowed.
   */
  private async assertNhiClientUpdate(
    clientDbId: string,
    dto: UpdateClientDto,
  ): Promise<void> {
    const values = dto as unknown as Record<string, unknown>;
    const touched = NHI_LOCKED_FIELDS.filter((f) => values[f] !== undefined);
    if (touched.length === 0) return;
    const row = await this.prisma.client.findUnique({
      where: { id: clientDbId },
      select: {
        nhiIdentityId: true,
        tlsClientCertificateBoundAccessTokens: true,
      },
    });
    if (!row?.nhiIdentityId) return;
    const unchanged = (field: (typeof NHI_LOCKED_FIELDS)[number]) => {
      const value = values[field];
      switch (field) {
        case 'clientType':
          return value === 'CONFIDENTIAL';
        case 'publicClient':
          return value === false;
        case 'tlsClientCertificateBoundAccessTokens':
          // Set by the method: on for a certificate, off for a secret.
          return value === row.tlsClientCertificateBoundAccessTokens;
        case 'grantTypes':
          return (
            Array.isArray(value) &&
            value.length === 1 &&
            value[0] === 'client_credentials'
          );
        default:
          return false;
      }
    };
    const locked = touched.filter((field) => !unchanged(field));
    if (locked.length > 0) {
      throw new ConflictException(
        `This client is the OAuth client of an NHI identity; ${locked.join(', ')} cannot be changed. Manage it under /nhi/:id/oauth-client.`,
      );
    }
  }

  async findAll(realm: Realm, page?: PageRequest) {
    const clients = await this.prisma.client.findMany({
      where: { realmId: realm.id },
      select: CLIENT_SELECT,
      orderBy: page
        ? [{ createdAt: 'asc' }, { id: 'asc' }]
        : { createdAt: 'asc' },
      ...(page && { skip: page.first, take: page.max }),
    });
    return clients.map(presented);
  }

  async findByClientId(realm: Realm, clientId: string) {
    const cacheKey = `${realm.id}:${clientId}`;
    const cached =
      await this.cache.getCachedClientConfig<
        Prisma.ClientGetPayload<{ select: typeof CLIENT_SELECT }>
      >(cacheKey);
    if (cached && !cached.resourceIdentifier) return presented(cached);

    let client = await this.prisma.client.findUnique({
      where: {
        realmId_clientId: { realmId: realm.id, clientId },
      },
      select: CLIENT_SELECT,
    });

    // Fallback: if the identifier looks like a UUID, try the primary key (id column)
    if (
      !client &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        clientId,
      )
    ) {
      client =
        (await this.prisma.client.findUnique({
          where: { id: clientId },
          select: CLIENT_SELECT,
        })) ?? null;
      // Ensure the found client belongs to this realm
      if (client && client.realmId !== realm.id) {
        client = null;
      }
    }

    if (!client) {
      throw new NotFoundException(`Client '${clientId}' not found`);
    }

    // Deleting a scope cascades to the API list without a client update.
    if (!client.resourceIdentifier) {
      await this.cache.cacheClientConfig(cacheKey, client);
    }

    return presented(client);
  }

  async update(realm: Realm, clientIdOrUuid: string, dto: UpdateClientDto) {
    const webOrigins = this.validateWebOrigins(dto.webOrigins);
    // Resolve the identifier (may be clientId string OR UUID)
    const existing = await this.findByClientId(realm, clientIdOrUuid);
    const resolvedClientId = existing.clientId;
    await this.assertNhiClientUpdate(existing.id, dto);
    // Check the lists as they will be after the update, whenever the update
    // touches them or the opt-in: turning the opt-in off while a wildcard is
    // still registered would leave a URI that silently never matches.
    if (
      dto.redirectUris !== undefined ||
      dto.postLogoutRedirectUris !== undefined ||
      dto.allowInsecureWildcardRedirectUris !== undefined
    ) {
      assertRedirectUris(
        dto.redirectUris ?? existing.redirectUris,
        dto.postLogoutRedirectUris ?? existing.postLogoutRedirectUris,
        dto.allowInsecureWildcardRedirectUris ??
          existing.allowInsecureWildcardRedirectUris,
      );
    }

    // The settings after this update, from the row itself rather than the
    // cached copy, which may predate these columns.
    const auth = authFieldsFrom(dto);
    if (Object.keys(auth).length > 0 || dto.clientType !== undefined) {
      const stored = await this.prisma.client.findUnique({
        where: { id: existing.id },
        select: {
          clientType: true,
          tokenEndpointAuthMethod: true,
          tlsClientAuthSubjectDn: true,
          tlsClientAuthSanDns: true,
          tlsClientAuthSanUri: true,
          tlsClientAuthSanIp: true,
          tlsClientAuthSanEmail: true,
          jwks: true,
          jwksUri: true,
        },
      });
      if (!stored)
        throw new NotFoundException(`Client '${clientIdOrUuid}' not found`);
      assertAuthSettings({
        ...stored,
        ...(dto.clientType ? { clientType: dto.clientType } : {}),
        ...auth,
      });
    }

    await this.assertSigningAlgorithms(realm, dto);
    const resourceIdentifier = await this.resourceIdentifierFor(
      realm,
      dto.resourceIdentifier,
      existing.id,
    );
    const apiScopes = await this.apiScopesFor(
      realm,
      dto,
      resourceIdentifier === undefined
        ? existing.resourceIdentifier
        : resourceIdentifier,
      existing,
    );
    const tokenExchangeAudiences = await this.tokenExchangeAudiencesFor(
      realm,
      dto.tokenExchangeAudiences,
    );

    const updated = await this.prisma.client.update({
      where: {
        realmId_clientId: { realmId: realm.id, clientId: resolvedClientId },
      },
      data: {
        name: dto.name,
        description: dto.description,
        clientType: dto.clientType,
        enabled: dto.enabled,
        redirectUris: dto.redirectUris,
        postLogoutRedirectUris: dto.postLogoutRedirectUris,
        allowInsecureWildcardRedirectUris:
          dto.allowInsecureWildcardRedirectUris ?? undefined,
        webOrigins,
        // Unchanged, still written: a grant type 1.0 removed is dropped from
        // the row on the next save (`existing` no longer lists it).
        grantTypes: dto.grantTypes ?? existing.grantTypes,
        requireConsent: dto.requireConsent,
        backchannelLogoutUri: dto.backchannelLogoutUri,
        backchannelLogoutSessionRequired: dto.backchannelLogoutSessionRequired,
        // null: back to the realm's default; absent leaves it.
        idTokenSignedResponseAlg: dto.idTokenSignedResponseAlg,
        accessTokenSignedResponseAlg: dto.accessTokenSignedResponseAlg,
        resourceIdentifier,
        requireApiScope: dto.requireApiScope,
        apiScopes: apiScopes && { deleteMany: {}, create: apiScopes },
        // '' or null removes it; absent leaves it.
        baseUrl: dto.baseUrl === undefined ? undefined : dto.baseUrl || null,
        policyEnforcementMode: dto.policyEnforcementMode,
        tokenExchangeAudiences,
        requiredAcr: dto.requiredAcr,
        stepUpCacheDuration: dto.stepUpCacheDuration,
        tlsClientCertificateBoundAccessTokens:
          dto.tlsClientCertificateBoundAccessTokens,
        requirePushedAuthorizationRequests:
          dto.requirePushedAuthorizationRequests,
        requireSignedRequestObject: dto.requireSignedRequestObject,
        requireDpopBoundTokens: dto.requireDpopBoundTokens,
        ...authData(auth),
      },
      select: CLIENT_SELECT,
    });

    await this.cache.invalidateClientCache(`${realm.id}:${resolvedClientId}`);
    await this.cache.invalidateClientCache(`${realm.id}:${existing.id}`);

    // webOrigins may have changed — bust the CORS cache so new origins take effect
    // and revoked ones are no longer accepted.
    await this.cache.invalidateCorsOrigins();
    this.corsOriginService.invalidateLocalCache();

    return presented(updated);
  }

  /**
   * Refuses a token signing algorithm the realm has no active key of: the
   * client would otherwise get tokens in an algorithm it did not choose.
   */
  private async assertSigningAlgorithms(
    realm: Realm,
    dto: Pick<
      UpdateClientDto,
      'idTokenSignedResponseAlg' | 'accessTokenSignedResponseAlg'
    >,
  ): Promise<void> {
    for (const field of [
      'idTokenSignedResponseAlg',
      'accessTokenSignedResponseAlg',
    ] as const) {
      const problem = await signingAlgorithmProblem(
        this.prisma,
        realm.id,
        field,
        dto[field],
      );
      if (problem) throw new BadRequestException(problem);
    }
  }

  async remove(realm: Realm, clientIdOrUuid: string) {
    const client = await this.findByClientId(realm, clientIdOrUuid);
    const resolvedClientId = client.clientId;

    // Delete service account user if it exists
    if (client.serviceAccountUserId) {
      await this.prisma.user
        .delete({
          where: { id: client.serviceAccountUserId },
        })
        .catch(() => {
          /* user may already be deleted */
        });
    }

    await this.prisma.client.delete({
      where: {
        realmId_clientId: { realmId: realm.id, clientId: resolvedClientId },
      },
    });

    await this.cache.invalidateClientCache(`${realm.id}:${resolvedClientId}`);

    // Deleted client's origins should no longer be accepted — bust the CORS cache.
    await this.cache.invalidateCorsOrigins();
    this.corsOriginService.invalidateLocalCache();
  }

  async getServiceAccount(realm: Realm, clientId: string) {
    const client = await this.findByClientId(realm, clientId);
    if (!client.serviceAccountUserId) {
      throw new NotFoundException('Client does not have a service account');
    }
    return this.prisma.user.findUnique({
      where: { id: client.serviceAccountUserId },
      select: {
        id: true,
        username: true,
        enabled: true,
        createdAt: true,
        userRoles: { include: { role: true } },
      },
    });
  }

  async regenerateSecret(realm: Realm, clientIdOrUuid: string) {
    // The :clientId URL param can be either the human client_id string or the
    // row UUID — match what `update`/`remove` accept. Use the resolved row PK
    // for the Prisma update so the row is always found; previously this used
    // the raw URL param in the realmId_clientId compound key, which crashed
    // with P2025 whenever the caller passed the row UUID.
    const client = await this.findByClientId(realm, clientIdOrUuid);
    if (client.clientType !== 'CONFIDENTIAL') {
      throw new ConflictException('Cannot generate secret for a PUBLIC client');
    }
    if (await this.nhiIdentityOf(client.id)) {
      throw new ConflictException(
        'The OAuth client of an NHI identity has no secret of its own: it authenticates with the credentials of the identity (add an OAUTH credential for a secret)',
      );
    }

    const rawSecret = this.crypto.generateSecret();
    const secretHash = await this.crypto.hashSecret(rawSecret);

    await this.prisma.client.update({
      where: { id: client.id },
      data: { clientSecret: secretHash },
    });

    // Secret changed — invalidate so the next lookup re-fetches the updated record
    await this.cache.invalidateClientCache(`${realm.id}:${client.clientId}`);

    return {
      clientId: client.clientId,
      clientSecret: rawSecret,
      secretWarning: 'Store this secret securely. It will not be shown again.',
    };
  }

  /**
   * Defense-in-depth guard: reject '*' as a webOrigin even if the DTO
   * validation layer was somehow bypassed (e.g. direct service calls in tests,
   * seeding scripts, or future programmatic callers that skip the HTTP stack).
   *
   * The primary rejection point is the @IsNoWildcardOrigin() decorator on
   * CreateClientDto / UpdateClientDto, which catches this at request-validation
   * time and returns a structured 400 before we ever reach the service layer.
   */
  private validateWebOrigins(
    webOrigins: string[] | undefined,
  ): string[] | undefined {
    if (webOrigins?.includes('*')) {
      throw new BadRequestException(
        'webOrigins must not contain the wildcard "*". ' +
          'Specify explicit origins (e.g. "https://app.example.com") instead.',
      );
    }
    return webOrigins?.map((value) => {
      const origin = normalizeWebOrigin(value);
      if (origin === null) {
        throw new BadRequestException(
          'webOrigins must contain only origins such as https://app.example.com, with no path, query or fragment, or "+".',
        );
      }
      return origin;
    });
  }

  /**
   * The resource identifier a create or update stores: undefined when the
   * request leaves it out, null when it clears it (null or an empty string).
   * Another client of the realm with the same identifier is a 409: a
   * `resource` must name exactly one resource server.
   */
  private async resourceIdentifierFor(
    realm: Realm,
    value: string | null | undefined,
    clientDbId?: string,
  ): Promise<string | null | undefined> {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const taken = await this.prisma.client.findFirst({
      where: {
        realmId: realm.id,
        resourceIdentifier: value,
        ...(clientDbId ? { id: { not: clientDbId } } : {}),
      },
      select: { clientId: true },
    });
    if (taken) {
      throw new ConflictException(
        `Client '${taken.clientId}' already has the resource identifier '${value}'`,
      );
    }
    return value;
  }

  /** Validate the resulting settings even when a PUT changes only the switch. */
  private async apiScopesFor(
    realm: Realm,
    dto: UpdateClientDto,
    resourceIdentifier: string | null | undefined,
    existing?: { apiScopes: string[]; requireApiScope: boolean },
  ) {
    const names = dto.apiScopes ?? existing?.apiScopes ?? [];
    if ((dto.requireApiScope ?? existing?.requireApiScope) && !names.length) {
      throw new BadRequestException(
        'requireApiScope needs at least one API scope in apiScopes',
      );
    }
    if (names.length && !resourceIdentifier) {
      throw new BadRequestException('apiScopes requires a resourceIdentifier');
    }
    if (dto.apiScopes === undefined) return undefined;
    if (!names.length) return [];

    const unique = [...new Set(names)];
    const scopes = await this.prisma.clientScope.findMany({
      where: { realmId: realm.id, name: { in: unique } },
      select: { id: true, name: true },
    });
    const byName = new Map(scopes.map((s) => [s.name, s.id]));
    return unique.map((name) => {
      const clientScopeId = byName.get(name);
      if (!clientScopeId) {
        throw new BadRequestException(
          `apiScopes: no client scope '${name}' in realm '${realm.name}'`,
        );
      }
      return { clientScopeId };
    });
  }

  /**
   * The token exchange audiences a create or update stores (undefined when
   * the request leaves them out), without repeats. Each must be a client of
   * the realm: a 400 names the ones that are not.
   */
  private async tokenExchangeAudiencesFor(
    realm: Realm,
    audiences: string[] | undefined,
  ): Promise<string[] | undefined> {
    if (audiences === undefined) return undefined;
    const unique = [...new Set(audiences)];
    if (unique.length === 0) return [];
    const found = await this.prisma.client.findMany({
      where: { realmId: realm.id, clientId: { in: unique } },
      select: { clientId: true },
    });
    const known = new Set(found.map((c) => c.clientId));
    const unknown = unique.filter((a) => !known.has(a));
    if (unknown.length > 0) {
      throw new BadRequestException(
        `tokenExchangeAudiences: no client '${unknown.join("', '")}' in realm '${realm.name}'`,
      );
    }
    return unique;
  }

  private async assignBuiltInScopes(realmId: string, clientDbId: string) {
    const defaultNames = this.scopeSeedService.getDefaultScopeNames();
    const optionalNames = this.scopeSeedService.getOptionalScopeNames();

    const allScopes = await this.prisma.clientScope.findMany({
      where: { realmId, name: { in: [...defaultNames, ...optionalNames] } },
    });

    const defaultScopeIds = allScopes
      .filter((s) => defaultNames.includes(s.name))
      .map((s) => s.id);
    const optionalScopeIds = allScopes
      // A realm may already have its own groups scope with different claims.
      .filter(
        (s) =>
          optionalNames.includes(s.name) &&
          (s.name !== GROUPS_SCOPE || s.builtIn),
      )
      .map((s) => s.id);

    if (defaultScopeIds.length > 0) {
      await this.prisma.clientDefaultScope.createMany({
        data: defaultScopeIds.map((csId) => ({
          clientId: clientDbId,
          clientScopeId: csId,
        })),
      });
    }

    if (optionalScopeIds.length > 0) {
      await this.prisma.clientOptionalScope.createMany({
        data: optionalScopeIds.map((csId) => ({
          clientId: clientDbId,
          clientScopeId: csId,
        })),
      });
    }
  }
}
