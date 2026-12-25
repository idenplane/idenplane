import { MCP_SCOPES, mcpKind, mcpLifetime } from '../mcp/mcp-config.js';
import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import { Injectable, Logger, Optional, HttpStatus } from '@nestjs/common';
import { OAuthTokenError } from './oauth-token-error.js';
import { refreshReuseGraceSeconds } from './refresh-reuse-grace.config.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import {
  ClientAuthenticator,
  ClientAuthError,
  type AuthenticatedClient,
} from '../client-auth/client-authenticator.js';
import type { PresentedClientCertificate } from '../mtls/client-certificate.source.js';
import { X5T_S256 } from '../mtls/certificate-binding.js';
import {
  CERTIFICATE_BINDING_CLAIMS,
  type CertificateBindingClaims,
} from '../client-auth/client-certificate-resolver.js';
import { JwkService } from '../crypto/jwk.service.js';
import { ScopesService } from '../scopes/scopes.service.js';
import { withoutDeclinedScopes } from '../consent/consent-preferences.js';
import {
  clientCredentialsScopes,
  InvalidScopeError,
  scopeClaim,
  splitScopes,
  isBuiltInScope,
} from '../scopes/scope-names.js';
import {
  accessTokenAudiences,
  nestedRoleClaims,
  ProtocolMapperExecutor,
  withoutReservedClaims,
  hasGroupMembershipMapper,
  hasOrganizationMapper,
  type MapperContext,
} from '../scopes/protocol-mapper.executor.js';
import {
  API_SCOPE_REQUIRED,
  INVALID_TARGET,
  InvalidTargetError,
  missingResourceScope,
  narrowResources,
  resolveResources,
} from '../authn-core/resource-indicators.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';
import { MfaService } from '../mfa/mfa.service.js';
import { EventsService } from '../events/events.service.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { LoginEventType } from '../events/event-types.js';
import {
  resolveUserClaims,
  type UserClaimSource,
} from '../scopes/claims.resolver.js';
import { loadUserGrants } from './user-grants.js';
import { CustomAttributesService } from '../custom-attributes/custom-attributes.service.js';
import { StepUpService } from '../step-up/step-up.service.js';
import { ACR_PASSWORD, ACR_MFA, satisfiesAcr } from '../authn-core/acr.js';
import type { PluginManagerService } from '../plugins/plugin-manager.service.js';
import type { Client, Prisma, ProtocolMapper, Realm } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { JWTPayload } from 'jose';
import {
  refreshTokenExpiresAt,
  sessionExpiresAt,
  type SessionLifetimeSettings,
} from '../sessions/session-lifetime.js';
import { deleteSessionsReturning } from '../sessions/delete-sessions.js';
import { BackchannelLogoutService } from '../tokens/backchannel-logout.service.js';
import { UsageActivityRecorder } from '../usage/usage-activity.recorder.js';
import { SessionRiskEnrollment } from '../continuous-verification/session-risk-enrollment.service.js';
import { ServiceAccountsService } from '../service-accounts/service-accounts.service.js';
import {
  API_KEY_GRANT_TYPE,
  ApiKeyRejectedError,
  serviceAccountSubject,
} from '../service-accounts/api-key-access.js';
import { ACCESS_TOKEN_TYP } from '../tokens/access-token-type.js';
import { ClientAccessPolicyService } from '../authorization/client-access-policy.service.js';
import {
  DEVICE_CODE_GRANT_TYPE,
  TOKEN_EXCHANGE_GRANT_TYPE,
} from '../clients/grant-types.js';
import { TokenExchangeService } from '../token-exchange/token-exchange.service.js';
import { NhiTokenService } from '../nhi/nhi-token.service.js';
import { JWT_BEARER_GRANT_TYPE } from '../nhi/nhi-token-grants.js';
import {
  CNF_JKT,
  DPOP_TOKEN_TYPE,
  type VerifiedDpopProof,
} from '../dpop/dpop-proof.js';

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
  /** OIDC Session Management: the server-side session identifier. */
  session_state?: string;
  /** Token exchange (RFC 8693 §2.2.1): the type of the issued token. */
  issued_token_type?: string;
}

/**
 * What the token endpoint knows about a request besides its parameters, so
 * services never read the HTTP request.
 */
export interface TokenRequestContext {
  /** The `Authorization` header (HTTP Basic client authentication). */
  authorization?: string;
  /** The certificate the client presented, if any. */
  clientCert?: PresentedClientCertificate | null;
  /**
   * The request's DPoP proof (RFC 9449), already checked by the token
   * endpoint for its method, URI, time, nonce and replay; `null` or absent
   * when the request carried none.
   */
  dpop?: VerifiedDpopProof | null;
}

/**
 * What a token request's tokens are bound to by DPoP (RFC 9449 §5): the
 * JWK thumbprint of the key of the request's proof.
 */
export interface DpopBinding {
  /** Goes into the access token's `cnf.jkt`. */
  jkt: string;
  /**
   * Bind the refresh token as well, so a refresh must prove the same key:
   * for a public client only (§5). A confidential client's refresh token is
   * bound to its client authentication, and its refreshed access tokens
   * follow the proof of each refresh.
   */
  refreshToken: boolean;
}

/**
 * The DPoP binding of the tokens a client is about to receive: the key of
 * the request's proof, or none without a proof. A client registered with
 * `requireDpopBoundTokens` (RFC 9449 §5.2 `dpop_bound_access_tokens`) that
 * sent no proof gets `invalid_dpop_proof`, never an unbound token.
 */
export function dpopBindingFor(
  client: Pick<Client, 'clientType' | 'requireDpopBoundTokens'>,
  proof: VerifiedDpopProof | null | undefined,
): DpopBinding | null {
  if (!proof) {
    if (client.requireDpopBoundTokens === true) {
      throw new OAuthTokenError(
        'invalid_dpop_proof',
        'This client must send a DPoP proof',
        HttpStatus.BAD_REQUEST,
      );
    }
    return null;
  }
  return { jkt: proof.jkt, refreshToken: client.clientType === 'PUBLIC' };
}

/** The `token_type` of an access token (RFC 6749 §7.1, RFC 9449 §5). */
function tokenType(dpop: DpopBinding | null | undefined): string {
  return dpop ? DPOP_TOKEN_TYPE : 'Bearer';
}

/**
 * What a token request's tokens are bound to (RFC 8705 §3): the
 * `x5t#S256` of the certificate the client presented.
 */
export interface CertificateBinding {
  /** Goes into the access token's `cnf`. */
  x5tS256: string;
  /**
   * Bind the refresh token as well, so a refresh must present the same
   * certificate. For a public client, which has no other credential
   * (RFC 8705 §4); a confidential client's refresh is bound to its client
   * authentication instead and rebinds to the certificate it presents then.
   */
  refreshToken: boolean;
  /** Private claims the certificate resolver attached (e.g. `nhi_cid`). */
  claims?: CertificateBindingClaims;
}

interface RefreshRetry {
  tokenId: string;
  graceMs: number;
}

function recentRotationWhere(
  retry: RefreshRetry,
): Prisma.RefreshTokenWhereInput {
  const now = new Date();
  return {
    id: retry.tokenId,
    revoked: true,
    rotatedAt: { gt: new Date(now.getTime() - retry.graceMs) },
    session: { expiresAt: { gte: now } },
  };
}

interface IssueTokensOptions {
  refreshRetry?: RefreshRetry;
  mappers?: ProtocolMapper[];
  binding?: CertificateBinding | null;
  /** RFC 9449: the DPoP key the tokens are bound to. */
  dpop?: DpopBinding | null;
  /**
   * The expiry of the existing session a refresh token is issued into (the
   * refresh grant). A refresh token never outlives its session.
   */
  sessionExpiresAt?: Date;
  /**
   * The RFC 8707 resources the access token is for, already checked: they
   * become its `aud`, and the refresh token keeps them. Empty or left out:
   * the client itself, plus what its audience mappers add.
   */
  resources?: string[];
}

/**
 * Decides the binding of the tokens a client is about to receive. Bound when
 * a certificate method's resolver says so, or when the client is registered
 * with `tlsClientCertificateBoundAccessTokens` and presented a certificate
 * with any authentication method (RFC 8705 §3). A client that must receive
 * bound tokens but presented no certificate is `invalid_client`: it never
 * gets an unbound token instead.
 */
export function certificateBindingFor(
  auth: Pick<
    AuthenticatedClient,
    'client' | 'x5tS256' | 'certificate' | 'bindToCertificate'
  > &
    Partial<Pick<AuthenticatedClient, 'bindingClaims'>>,
): CertificateBinding | null {
  const required =
    auth.bindToCertificate ||
    auth.client.tlsClientCertificateBoundAccessTokens === true;
  if (!required) return null;
  const x5tS256 = auth.x5tS256 ?? auth.certificate?.x5tS256 ?? null;
  if (!x5tS256) throw new ClientAuthError('bound_tokens_need_certificate');
  return {
    x5tS256,
    refreshToken: auth.client.clientType === 'PUBLIC',
    ...(auth.bindingClaims ? { claims: auth.bindingClaims } : {}),
  };
}

/**
 * The access token's `cnf` claim for its bindings: the certificate's
 * `x5t#S256` (RFC 8705 §3.1) with the resolver's binding claims (only the
 * known names), and the DPoP key's `jkt` (RFC 9449 §6.1). Nothing for an
 * unbound token.
 */
function cnfClaim(
  binding: CertificateBinding | null,
  dpop: DpopBinding | null = null,
): JWTPayload {
  if (!binding && !dpop) return {};
  const extra: JWTPayload = {};
  for (const name of CERTIFICATE_BINDING_CLAIMS) {
    const value = binding?.claims?.[name];
    if (value !== undefined) extra[name] = value;
  }
  return {
    cnf: {
      ...(binding ? { [X5T_S256]: binding.x5tS256 } : {}),
      ...(dpop ? { [CNF_JKT]: dpop.jkt } : {}),
    },
    ...extra,
  };
}

/** See AuthService.newSession. */
interface NewSession {
  id: string;
  data: Omit<Prisma.SessionUncheckedCreateInput, 'id' | 'refreshTokens'>;
}

/**
 * Registered and assurance claims of an access token that only the server
 * sets. `exp`, `iat` and `jti` are set when signing.
 */
/**
 * How long after a code expires a replay by its own client still revokes the
 * tokens issued from it (RFC 6749 §4.1.2).
 */
const REPLAY_REVOCATION_WINDOW_MS = 5 * 60 * 1000;

const PROTECTED_ACCESS_TOKEN_CLAIMS = [
  'iss',
  'sub',
  'aud',
  'azp',
  'scope',
  'typ',
  'sid',
  'acr',
  'amr',
  'nbf',
  'cnf',
  ...CERTIFICATE_BINDING_CLAIMS,
  'auth_time',
  'nonce',
] as const;

/**
 * Restores the server's values of the protected claims after mappers and
 * plugins ran: a configured claim named `sub`, `acr` or `aud` must not let a
 * token speak for another user, assurance level or audience.
 */
export function withProtectedClaims(
  payload: Record<string, unknown>,
  protectedClaims: JWTPayload,
): JWTPayload {
  const result: Record<string, unknown> = { ...payload };
  for (const claim of PROTECTED_ACCESS_TOKEN_CLAIMS) {
    if (claim in protectedClaims) {
      result[claim] = protectedClaims[claim];
    } else {
      delete result[claim];
    }
  }
  return result;
}

/**
 * The `aud` of an access token issued to `clientId`:
 *
 * - the resources the request named (RFC 8707), when it named any: the
 *   token is for those APIs only;
 * - otherwise the client itself, then the audiences its audience mappers
 *   add. Without such a mapper that is the client's id alone, a string, as
 *   before 0.19.0.
 *
 * The client stays the token's `azp` either way.
 */
export function accessTokenAudience(
  clientId: string,
  resources: string[],
  mappers: Pick<ProtocolMapper, 'mapperType' | 'config'>[],
): string | string[] {
  const audience =
    resources.length > 0
      ? resources
      : [
          clientId,
          ...accessTokenAudiences(mappers).filter((a) => a !== clientId),
        ];
  return audience.length === 1 ? audience[0] : audience;
}

/** The `error` and HTTP status of a refused scope or resource. */
function asTokenError(err: unknown): unknown {
  if (err instanceof InvalidScopeError) {
    return new OAuthTokenError('invalid_scope', err.message);
  }
  if (err instanceof InvalidTargetError) {
    return new OAuthTokenError(INVALID_TARGET, err.message);
  }
  return err;
}

const TOKEN_FIELDS_BY_GRANT = new Map<string, string[]>([
  ['client_credentials', ['scope', 'resource']],
  ['refresh_token', ['refresh_token', 'scope', 'resource']],
  ['authorization_code', ['code', 'redirect_uri', 'code_verifier', 'resource']],
  [DEVICE_CODE_GRANT_TYPE, ['device_code', 'resource']],
  [API_KEY_GRANT_TYPE, ['api_key', 'scope', 'resource']],
  [JWT_BEARER_GRANT_TYPE, ['assertion', 'scope', 'resource']],
  [
    TOKEN_EXCHANGE_GRANT_TYPE,
    [
      'audience',
      'subject_token',
      'subject_token_type',
      'actor_token',
      'actor_token_type',
      'requested_token_type',
      'scope',
      'resource',
    ],
  ],
]);

/**
 * Throws `unauthorized_client` unless the client may use the grant.
 */
function assertGrantAllowed(
  client: Pick<Client, 'grantTypes'>,
  grantType: string,
): void {
  // For the device_code grant (RFC 8628) accept both the full URN and the
  // shorthand alias so that clients stored with either value are permitted
  // (issue #503).  All other grant types must match exactly.
  const DEVICE_URN = 'urn:ietf:params:oauth:grant-type:device_code';
  const isDeviceGrant = grantType === DEVICE_URN || grantType === 'device_code';
  const clientAllowsDevice =
    client.grantTypes.includes(DEVICE_URN) ||
    client.grantTypes.includes('device_code');

  const allowed = isDeviceGrant
    ? clientAllowsDevice
    : client.grantTypes.includes(grantType);
  if (!allowed) {
    throw new OAuthTokenError(
      'unauthorized_client',
      `Grant type '${grantType}' not allowed for this client`,
      HttpStatus.BAD_REQUEST,
    );
  }
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly lookups: CachedLookupsService,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly jwkService: JwkService,
    private readonly scopesService: ScopesService,
    private readonly bruteForceService: BruteForceService,
    private readonly mfaService: MfaService,
    private readonly protocolMapperExecutor: ProtocolMapperExecutor,
    private readonly eventsService: EventsService,
    private readonly metricsService: MetricsService,
    private readonly customAttributesService: CustomAttributesService,
    private readonly clientAuthenticator: ClientAuthenticator,
    private readonly usage: UsageActivityRecorder,
    private readonly serviceAccounts: ServiceAccountsService,
    @Optional() private readonly stepUpService?: StepUpService,
    @Optional() private readonly pluginManager?: PluginManagerService,
    @Optional() private readonly backchannelLogout?: BackchannelLogoutService,
    @Optional() private readonly sessionRiskEnrollment?: SessionRiskEnrollment,
    @Optional() private readonly clientAccess?: ClientAccessPolicyService,
    @Optional() private readonly tokenExchange?: TokenExchangeService,
    @Optional() private readonly nhiTokens?: NhiTokenService,
  ) {}

  /**
   * Redeem an authorization code for a client that lives inside this server:
   * forward-auth (proxy-auth), where Idenplane is both the authorization
   * server and the OAuth client. Client authentication proves the caller is
   * the client; here the caller is the server itself, so a secret would prove
   * nothing, and the server never holds the plaintext anyway (only its hash).
   *
   * Not reachable from the token endpoint: it is a separate method, never a
   * body field. In place of the secret it requires PKCE, whose verifier the
   * caller keeps in a cookie on the browser that began the sign-in, so a code
   * is only redeemable by that browser. Every other check of the ordinary
   * grant still runs: client enabled and allowed this grant, code single-use,
   * unexpired and issued to this client, redirect_uri byte-identical.
   */
  async redeemAuthorizationCodeForServerClient(
    realm: Realm,
    params: {
      code: string;
      clientId: string;
      redirectUri: string;
      codeVerifier: string;
    },
    ip?: string,
    userAgent?: string,
  ): Promise<TokenResponse> {
    return this.handleAuthorizationCodeGrant(
      realm,
      {
        grant_type: 'authorization_code',
        code: params.code,
        client_id: params.clientId,
        redirect_uri: params.redirectUri,
        code_verifier: params.codeVerifier,
      },
      ip,
      userAgent,
      { serverClient: true },
    );
  }

  async handleTokenRequest(
    realm: Realm,
    body: Record<string, string>,
    ip?: string,
    userAgent?: string,
    ctx: TokenRequestContext = {},
  ): Promise<TokenResponse> {
    const grantType = body['grant_type'];
    const fields = [
      'grant_type',
      'client_id',
      'client_secret',
      'client_assertion',
      'client_assertion_type',
      ...(TOKEN_FIELDS_BY_GRANT.get(grantType) ?? []),
    ];
    for (const name of fields) {
      const value: unknown = body[name];
      if (
        value !== undefined &&
        typeof value !== 'string' &&
        !(
          name === 'resource' &&
          Array.isArray(value) &&
          value.every((v) => typeof v === 'string')
        )
      ) {
        throw new OAuthTokenError(
          'invalid_request',
          `${name} must be sent once as a string`,
        );
      }
    }
    body = this.withPresentedClientId(body, ctx);

    if (!grantType) {
      throw new OAuthTokenError(
        'invalid_request',
        'grant_type is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    switch (grantType) {
      case 'client_credentials':
        // The OAuth client of an NHI identity with OAUTH credentials (their
        // secrets authenticate it); null for every other client.
        return (
          (await this.nhiTokens?.clientCredentialsGrant(
            realm,
            body,
            ip,
            ctx.authorization,
            ctx.dpop?.jkt,
          )) ?? this.handleClientCredentialsGrant(realm, body, ip, ctx)
        );
      case 'refresh_token':
        return this.handleRefreshTokenGrant(realm, body, ip, ctx);
      case 'authorization_code':
        return this.handleAuthorizationCodeGrant(realm, body, ip, userAgent, {
          ctx,
        });
      case 'urn:ietf:params:oauth:grant-type:device_code':
        return this.handleDeviceCodeGrant(realm, body, ip, userAgent, ctx);
      case API_KEY_GRANT_TYPE:
        return this.handleApiKeyGrant(realm, body, ip, ctx);
      case TOKEN_EXCHANGE_GRANT_TYPE:
        return this.handleTokenExchangeGrant(realm, body, ip, ctx);
      case JWT_BEARER_GRANT_TYPE:
        return this.handleJwtBearerGrant(realm, body, ip, ctx);
      default:
        throw new OAuthTokenError(
          'unsupported_grant_type',
          `Unsupported grant_type: ${grantType}`,
          HttpStatus.BAD_REQUEST,
        );
    }
  }

  private async handleClientCredentialsGrant(
    realm: Realm,
    body: Record<string, string>,
    ip?: string,
    ctx: TokenRequestContext = {},
  ): Promise<TokenResponse> {
    const { client_id, scope } = body;
    const { client, binding, dpop } = await this.validateClientForTokens(
      realm,
      body,
      'client_credentials',
      { ctx },
    );
    // The OAuth client of an NHI identity, authenticated with one of its
    // certificate credentials (its secret credentials answered above).
    if (client.nhiIdentityId) {
      return this.handleNhiCertificateGrant(
        realm,
        client,
        binding,
        dpop,
        body,
        ip,
      );
    }
    const { scopes: granted, resources } =
      await this.checkClientCredentialsRequest(realm, client, body);
    const user = client.serviceAccountUserId
      ? await this.lookups.userProfile(client.serviceAccountUserId)
      : null;
    const scopes = user
      ? this.applyConnectorConsent(client, granted, scope, resources)
      : granted;
    const mappers =
      user && !resources.length
        ? await this.tokenMappers(realm, client_id, scopes)
        : undefined;
    if (
      await missingResourceScope(this.prisma, realm.id, scopes, {
        clientId: client_id,
        resources,
        mappedAudiences: mappers && accessTokenAudiences(mappers),
      })
    ) {
      throw this.refuseMachineScope(
        realm,
        client.clientId,
        'client_credentials',
        ip,
        scopes.length
          ? API_SCOPE_REQUIRED
          : 'The client holds no scope for this request. Assign a client scope to the client or request one it holds.',
      );
    }

    // If client has a service account user, issue tokens through that user
    if (user) {
      // A machine-to-machine token carries the service account's claims but
      // no session: nobody logs in, so there is nothing to refresh or log
      // out of, and the client simply asks for a new token. Writing nothing
      // keeps this grant cheap under load, and no token can be pushed out by
      // newer ones. Disabling the service account, or revoking a token by
      // its jti, still ends it at introspection.
      return this.issueTokens(
        realm,
        user,
        client,
        null,
        scopes,
        scope,
        undefined,
        new Date(),
        undefined,
        undefined,
        undefined,
        { binding, dpop, resources, mappers },
      );
    }

    // Fallback: basic client_credentials token without user context. The
    // scope is validated like any other grant's, never copied as sent.
    const signingKey = await this.getSigningKey(
      realm,
      client.accessTokenSignedResponseAlg,
      client.clientId,
    );
    const grantedScope = this.scopesService.toString(scopes);

    const accessToken = await this.jwkService.signJwt(
      {
        iss: this.getIssuer(realm),
        sub: client.id,
        // No mapper runs on this path: the client, or the resources.
        aud: accessTokenAudience(client_id, resources, []),
        ...scopeClaim(grantedScope),
        typ: 'Bearer',
        azp: client_id,
        // No mapper or plugin runs on this path; cnf is set like the rest.
        ...cnfClaim(binding, dpop),
      },
      signingKey.privateKey,
      signingKey.kid,
      realm.accessTokenLifespan,
      undefined,
      signingKey.algorithm,
    );

    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.CLIENT_LOGIN,
      clientId: client_id,
      ipAddress: ip,
    });
    this.metricsService.authTokenIssuedTotal.inc({
      realm: realm.name,
      grant_type: 'client_credentials',
    });

    return {
      access_token: accessToken,
      token_type: tokenType(dpop),
      expires_in: realm.accessTokenLifespan,
      ...scopeClaim(grantedScope),
    };
  }

  /**
   * `client_credentials` for the OAuth client of an NHI identity that
   * authenticated with a certificate credential (RFC 8705): the identity's
   * credential policy, IP ranges and permissionScopes decide, as for its
   * other credential types (NhiTokenService.certificateGrant), and the
   * token is bound to the certificate and names the credential (`nhi_cid`)
   * like every token of such a client. Its `scope` is what the identity is
   * granted, not the client's client scopes.
   */
  private async handleNhiCertificateGrant(
    realm: Realm,
    client: Client,
    binding: CertificateBinding | null,
    dpop: DpopBinding | null,
    body: Record<string, string>,
    ip?: string,
  ): Promise<TokenResponse> {
    if (!this.nhiTokens || !binding) {
      // Without the NHI module nothing can check the identity's policy, and
      // without a certificate nothing authenticated it: fail closed.
      throw new OAuthTokenError(
        'unauthorized_client',
        'The client cannot use this grant',
      );
    }
    const decision = await this.nhiTokens.certificateGrant(
      realm,
      client,
      binding.claims?.nhi_cid,
      body,
      ip,
    );
    const signingKey = await this.getSigningKey(
      realm,
      client.accessTokenSignedResponseAlg,
      client.clientId,
    );
    const grantedScope = decision.scopes.join(' ');
    const accessToken = await this.jwkService.signJwt(
      {
        iss: this.getIssuer(realm),
        sub: client.id,
        aud: accessTokenAudience(client.clientId, decision.resources, []),
        ...scopeClaim(grantedScope),
        typ: 'Bearer',
        azp: client.clientId,
        ...cnfClaim(binding, dpop),
      },
      signingKey.privateKey,
      signingKey.kid,
      realm.accessTokenLifespan,
      undefined,
      signingKey.algorithm,
    );
    decision.granted();
    this.metricsService.authTokenIssuedTotal.inc({
      realm: realm.name,
      grant_type: 'client_credentials',
    });
    return {
      access_token: accessToken,
      token_type: tokenType(dpop),
      expires_in: realm.accessTokenLifespan,
      ...scopeClaim(grantedScope),
    };
  }

  /**
   * Token exchange (RFC 8693, see TokenExchangeService): the client is
   * authenticated and checked for the grant like any other, then exchanges
   * its subject token. The new token is bound like the client's other
   * tokens (its `cnf`).
   */
  private async handleTokenExchangeGrant(
    realm: Realm,
    body: Record<string, string>,
    ip?: string,
    ctx: TokenRequestContext = {},
  ): Promise<TokenResponse> {
    if (!this.tokenExchange) {
      throw new OAuthTokenError(
        'unsupported_grant_type',
        `Unsupported grant_type: ${TOKEN_EXCHANGE_GRANT_TYPE}`,
        HttpStatus.BAD_REQUEST,
      );
    }
    const { client, binding, dpop } = await this.validateClientForTokens(
      realm,
      body,
      TOKEN_EXCHANGE_GRANT_TYPE,
      { ctx },
    );
    return this.tokenExchange.exchange(
      realm,
      client,
      cnfClaim(binding, dpop),
      body,
      ip,
    );
  }

  /**
   * The JWT bearer grant (RFC 7523 §2.1). Only NHI identities use it: a JWT
   * signed with a key of one of their JWT credentials (NhiTokenService).
   */
  private async handleJwtBearerGrant(
    realm: Realm,
    body: Record<string, string>,
    ip?: string,
    ctx: TokenRequestContext = {},
  ): Promise<TokenResponse> {
    if (!this.nhiTokens) {
      throw new OAuthTokenError(
        'unsupported_grant_type',
        `Unsupported grant_type: ${JWT_BEARER_GRANT_TYPE}`,
      );
    }
    return this.nhiTokens.jwtBearerGrant(realm, body, ip, ctx.dpop?.jkt);
  }

  /**
   * The API key grant (`urn:idenplane:params:oauth:grant-type:api-key`, an
   * RFC 6749 §4.5 extension grant): a service account exchanges one of its
   * API keys, sent as `api_key`, for a short-lived access token. Resource
   * servers verify that token with the realm's JWKS like any other, so the
   * key itself is only ever sent here and is checked once per token, not
   * once per API call.
   *
   * No OAuth client is involved: the key is the credential, and the token is
   * issued to the service account itself (`sub` = `client_id` = `azp`, as
   * for a client_credentials token, RFC 9068 §2.2). No refresh token and no
   * ID token: the service account asks for a new token instead, and there is
   * no end-user. The token's lifetime is the realm's access token lifespan,
   * cut short so it never outlives the key. A `resource` (RFC 8707) makes
   * the resource server the token's `aud`, so it may introspect the token.
   */
  private async handleApiKeyGrant(
    realm: Realm,
    body: Record<string, string>,
    ip?: string,
    ctx: TokenRequestContext = {},
  ): Promise<TokenResponse> {
    const plainKey = body['api_key'];
    if (!plainKey) {
      throw new OAuthTokenError('invalid_request', 'api_key is required');
    }

    // An NHI identity's API key answers here (NhiTokenService); null for
    // any other key, which is then a service account's or invalid.
    const nhi = await this.nhiTokens?.apiKeyGrant(
      realm,
      body,
      ip,
      ctx.dpop?.jkt,
    );
    if (nhi) return nhi;

    let apiKey: Awaited<ReturnType<ServiceAccountsService['authorizeApiKey']>>;
    try {
      apiKey = await this.serviceAccounts.authorizeApiKey(
        realm.id,
        plainKey,
        ip,
      );
    } catch (err) {
      if (!(err instanceof ApiKeyRejectedError)) throw err;
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.CLIENT_LOGIN_ERROR,
        ipAddress: ip,
        error: err.reason,
        details: { grant_type: API_KEY_GRANT_TYPE },
      });
      // RFC 6749 §5.2 has no code for "valid, but used up": a throttled key
      // is invalid_grant with the 429 and rate-limit headers the key's
      // limits have always been reported with.
      const error = new OAuthTokenError(
        'invalid_grant',
        err.message,
        err.throttled ? HttpStatus.TOO_MANY_REQUESTS : HttpStatus.BAD_REQUEST,
      );
      error.retryAfterSeconds = err.limit?.retryAfterSeconds;
      error.headers = err.headers;
      throw error;
    }

    // The request's scope may narrow the key's scopes, never widen them
    // (RFC 6749 §3.3). Without one, the token gets all of them.
    let scopes = apiKey.scopes;
    if (body['scope'] !== undefined) {
      const requested = [...new Set(body['scope'].split(' ').filter(Boolean))];
      const extra = requested.filter((s) => !apiKey.scopes.includes(s));
      if (extra.length > 0) {
        throw new OAuthTokenError(
          'invalid_scope',
          `The API key is not granted: ${extra.join(' ')}`,
        );
      }
      scopes = requested;
    }
    const grantedScope = scopes.join(' ');
    // RFC 8707: the resource servers the token is for become its `aud`, so
    // they can introspect it.
    const resources = await this.grantResources(realm, [], body);
    const subject = serviceAccountSubject(apiKey.serviceAccountId);
    if (
      await missingResourceScope(this.prisma, realm.id, scopes, {
        clientId: subject,
        resources,
      })
    ) {
      throw this.refuseMachineScope(
        realm,
        subject,
        API_KEY_GRANT_TYPE,
        ip,
        scopes.length
          ? API_SCOPE_REQUIRED
          : 'The API key holds no scope for this request. Assign scopes to the key or request one it holds.',
      );
    }

    const expiresIn = apiKey.expiresAt
      ? Math.min(
          realm.accessTokenLifespan,
          Math.floor((apiKey.expiresAt.getTime() - Date.now()) / 1000),
        )
      : realm.accessTokenLifespan;
    if (expiresIn <= 0) {
      // Expired between the check and now.
      throw new OAuthTokenError('invalid_grant', 'Invalid or expired API key');
    }

    // No OAuth client, so no client setting: the proof alone binds.
    const dpop: DpopBinding | null = ctx.dpop
      ? { jkt: ctx.dpop.jkt, refreshToken: false }
      : null;
    // No client: the realm's default algorithm.
    const signingKey = await this.getSigningKey(realm);
    const accessToken = await this.jwkService.signJwt(
      {
        iss: this.getIssuer(realm),
        sub: subject,
        aud: accessTokenAudience(subject, resources, []),
        azp: subject,
        client_id: subject,
        typ: ACCESS_TOKEN_TYP,
        ...scopeClaim(grantedScope),
        // Which key: for the resource server's audit log, and so an admin
        // can trace a token back to the key to revoke.
        api_key_id: apiKey.id,
        // RFC 9449: bound to the key of the request's proof, if any.
        ...cnfClaim(null, dpop),
      },
      signingKey.privateKey,
      signingKey.kid,
      expiresIn,
      undefined,
      signingKey.algorithm,
    );

    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.CLIENT_LOGIN,
      clientId: subject,
      ipAddress: ip,
      details: {
        grant_type: API_KEY_GRANT_TYPE,
        service_account_id: apiKey.serviceAccountId,
        service_account_name: apiKey.serviceAccount.name,
        api_key_id: apiKey.id,
      },
    });
    this.metricsService.authTokenIssuedTotal.inc({
      realm: realm.name,
      grant_type: 'api_key',
    });

    return {
      access_token: accessToken,
      token_type: tokenType(dpop),
      expires_in: expiresIn,
      ...scopeClaim(grantedScope),
    };
  }

  /**
   * A refresh token was presented again after it had been redeemed: the
   * token may be stolen (RFC 9700 §4.14). Revoking the session's refresh
   * tokens is not enough on its own: a concurrent request that won the race
   * may not have stored its new refresh token yet, and would store it after
   * the revocation. Ending the session closes that window: the winner's
   * insert then fails (the session is gone, which issueTokens reports as
   * invalid_grant), or, if it already ran, the token goes with the session.
   *
   * The session's clients get a back-channel logout token: a reuse is a
   * security event, and an RP still holding the session must end it too.
   */
  private async endSessionOnRefreshTokenReuse(
    realm: Realm,
    sessionId: string,
  ): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { sessionId },
      data: { revoked: true },
    });
    const ended = await deleteSessionsReturning(this.prisma, [sessionId]);
    this.backchannelLogout?.notifySessionsEnded(realm, ended);
  }

  private async handleRefreshTokenGrant(
    realm: Realm,
    body: Record<string, string>,
    ip?: string,
    ctx: TokenRequestContext = {},
  ): Promise<TokenResponse> {
    const { refresh_token, client_id, scope } = body;

    if (!refresh_token) {
      throw new OAuthTokenError(
        'invalid_request',
        'refresh_token is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    const { client, binding, dpop } = await this.validateClientForTokens(
      realm,
      body,
      'refresh_token',
      { ctx },
    );

    const tokenHash = this.crypto.sha256(refresh_token);

    const storedToken = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        session: {
          include: { user: true },
        },
      },
    });

    // The session's own expiry is checked here too, not left to the hourly
    // clean-up: a session ends when it expires, not up to an hour later.
    const now = new Date();
    const graceMs = refreshReuseGraceSeconds() * 1000;
    const rotatedAt = storedToken?.rotatedAt?.getTime();
    const withinGrace =
      graceMs > 0 &&
      rotatedAt !== undefined &&
      now.getTime() - rotatedAt < graceMs;
    // findUnique loads the session with a second query, so a concurrent
    // reuse that ends the session in between leaves the token without one,
    // although the relation is required: that token is spent.
    if (
      !storedToken ||
      !storedToken.session ||
      storedToken.session.user.realmId !== realm.id ||
      (storedToken.revoked && !withinGrace) ||
      (!storedToken.revoked && storedToken.expiresAt < now) ||
      storedToken.session.expiresAt < now
    ) {
      if (
        storedToken?.revoked &&
        storedToken.session?.user.realmId === realm.id
      ) {
        await this.endSessionOnRefreshTokenReuse(realm, storedToken.sessionId);
      }
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.TOKEN_REFRESH_ERROR,
        clientId: client_id,
        ipAddress: ip,
        error: 'Invalid or expired refresh token',
      });
      throw new OAuthTokenError(
        'invalid_grant',
        'Invalid or expired refresh token',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Enforce that the refresh token was issued to the requesting client.
    // Tokens without a stored clientId are pre-migration legacy tokens —
    // they MUST be rejected because any client could claim ownership.
    // Users with legacy tokens simply need to re-authenticate once.
    if (!storedToken.clientId) {
      this.logger.warn(
        `Refresh token ${storedToken.id} has no clientId (legacy). ` +
          `Rejecting to prevent cross-client token reuse. User must re-authenticate.`,
      );
      throw new OAuthTokenError(
        'invalid_grant',
        'This refresh token predates client binding. Please log in again.',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (storedToken.clientId !== client_id) {
      throw new OAuthTokenError(
        'invalid_grant',
        'Refresh token was not issued to this client',
        HttpStatus.BAD_REQUEST,
      );
    }

    // RFC 8705 §4: a bound refresh token (a public client's) is refreshed
    // only with the certificate it is bound to, whatever the client's
    // registration says now. Checked before rotation, so a request with the
    // wrong certificate neither uses up the token nor revokes the session.
    if (
      storedToken.cnfX5tS256 &&
      ctx.clientCert?.x5tS256 !== storedToken.cnfX5tS256
    ) {
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.TOKEN_REFRESH_ERROR,
        clientId: client_id,
        ipAddress: ip,
        error: 'Refresh token bound to a different client certificate',
      });
      throw new OAuthTokenError(
        'invalid_grant',
        'The refresh token is bound to a different client certificate',
        HttpStatus.BAD_REQUEST,
      );
    }
    // RFC 9449 §5: the same for a refresh token bound to a DPoP key (a
    // public client's): the refresh must carry a proof of that key.
    if (storedToken.cnfJkt && dpop?.jkt !== storedToken.cnfJkt) {
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.TOKEN_REFRESH_ERROR,
        clientId: client_id,
        ipAddress: ip,
        error: 'Refresh token bound to a different DPoP key',
      });
      throw new OAuthTokenError(
        'invalid_grant',
        'The refresh token is bound to a different DPoP key',
        HttpStatus.BAD_REQUEST,
      );
    }

    const user = storedToken.session.user;
    if (!user.enabled) {
      throw new OAuthTokenError(
        'invalid_grant',
        'The user is disabled',
        HttpStatus.BAD_REQUEST,
      );
    }

    // RFC 6749 §6: a refresh may narrow the scope, never widen it. (A token
    // stored without a scope predates scope tracking; nothing to compare.)
    const grantedScopes = (storedToken.scope ?? '').split(' ').filter(Boolean);
    const requestedScopes = (scope ?? '').split(' ').filter(Boolean);
    const widened =
      storedToken.scope === null
        ? []
        : requestedScopes.filter((s) => !grantedScopes.includes(s));
    if (widened.length > 0) {
      throw new OAuthTokenError(
        'invalid_scope',
        `Scope not granted to this refresh token: ${widened.join(' ')}`,
        HttpStatus.BAD_REQUEST,
      );
    }
    // The same for its resources (RFC 8707 §2.2).
    const resources = await this.grantResources(
      realm,
      storedToken.resource ?? [],
      body,
    );
    // A request containing only spaces must not turn an empty grant into
    // the defaults for an omitted scope.
    const refreshScope =
      storedToken.scope === '' ? '' : scope || (storedToken.scope ?? undefined);
    const { scopes, mappers } = await this.checkUserGrantScopes(
      realm,
      client,
      refreshScope,
      resources,
      storedToken.isOffline,
      user.id,
    );

    // Claim the rotation once. A retry can use the old token only within the
    // window measured from this write, and never updates the timestamp.
    const rotationTime = new Date();
    const { count } = storedToken.revoked
      ? { count: 0 }
      : await this.prisma.refreshToken.updateMany({
          where: { id: storedToken.id, revoked: false },
          data: {
            revoked: true,
            ...(graceMs > 0 ? { rotatedAt: rotationTime } : {}),
          },
        });
    const refreshRetry =
      count === 0 && graceMs > 0
        ? { tokenId: storedToken.id, graceMs }
        : undefined;
    const recentRotation =
      refreshRetry &&
      (await this.prisma.refreshToken.findFirst({
        where: recentRotationWhere(refreshRetry),
        select: { id: true },
      }));
    if (count === 0 && !recentRotation) {
      await this.endSessionOnRefreshTokenReuse(realm, storedToken.sessionId);
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.TOKEN_REFRESH_ERROR,
        clientId: client_id,
        ipAddress: ip,
        error: 'Refresh token reused concurrently',
      });
      throw new OAuthTokenError(
        'invalid_grant',
        'Invalid or expired refresh token',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Preserve the session's satisfied auth context across refresh so the
    // rotated tokens keep their acr/amr (and don't silently downgrade to
    // password level). Legacy sessions with no stored context fall back.
    const session = storedToken.session;
    // An empty amr is left empty: a federated sign-in records no method (the
    // provider's are not known), and claiming `pwd` for it would be false.
    const acr = session.satisfiedAcr ?? ACR_PASSWORD;
    const amr = session.amr;

    const result = await this.issueTokens(
      realm,
      user,
      client,
      storedToken.sessionId,
      scopes,
      refreshScope,
      undefined,
      // The original sign-in time, not the refresh time (OIDC Core §12.2).
      session.authTime ?? session.createdAt,
      acr,
      amr,
      undefined,
      // RFC 8705 §3.1: the refreshed access token is bound to the
      // certificate presented now (for a public client, the same one), and
      // RFC 9449 §5 to the key of this request's proof.
      {
        binding,
        dpop,
        sessionExpiresAt: session.expiresAt,
        resources,
        mappers,
        refreshRetry,
      },
    );

    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.TOKEN_REFRESH,
      userId: user.id,
      sessionId: storedToken.sessionId,
      clientId: client_id,
      ipAddress: ip,
    });
    this.metricsService.authTokenIssuedTotal.inc({
      realm: realm.name,
      grant_type: 'refresh_token',
    });

    return result;
  }

  private async handleAuthorizationCodeGrant(
    realm: Realm,
    body: Record<string, string>,
    ip?: string,
    userAgent?: string,
    opts: { serverClient?: boolean; ctx?: TokenRequestContext } = {},
  ): Promise<TokenResponse> {
    const { code, client_id, redirect_uri, code_verifier } = body;

    if (!code) {
      throw new OAuthTokenError(
        'invalid_request',
        'code is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    const { client, binding, dpop } = await this.validateClientForTokens(
      realm,
      body,
      'authorization_code',
      { skipSecret: opts.serverClient === true, ctx: opts.ctx },
    );

    // Atomically mark the code as used in a single conditional UPDATE so that
    // concurrent requests racing to exchange the same code cannot both succeed.
    // Prisma throws P2025 when no row matches the where clause, which happens
    // when: (a) the code does not exist, (b) it was already used by a
    // concurrent request, or (c) it has already expired.  All three cases are
    // treated identically — the caller receives an "invalid or expired" error.
    // The session this exchange creates is recorded on the code, so that a
    // replay of the code can end it.
    const sessionId = randomUUID();
    let authCode: Awaited<
      ReturnType<typeof this.prisma.authorizationCode.update>
    >;
    try {
      authCode = await this.prisma.authorizationCode.update({
        where: {
          code,
          used: false,
          expiresAt: { gt: new Date() },
        },
        data: { used: true, sessionId },
      });
    } catch (err: unknown) {
      const isPrismaNotFound =
        typeof err === 'object' &&
        err !== null &&
        (err as { code?: string }).code === 'P2025';
      if (isPrismaNotFound) {
        await this.revokeReplayedCode(realm, code, client, code_verifier);
        throw new OAuthTokenError(
          'invalid_grant',
          'Invalid or expired authorization code',
          HttpStatus.BAD_REQUEST,
        );
      }
      throw err;
    }

    if (authCode.clientId !== client.id) {
      throw new OAuthTokenError(
        'invalid_grant',
        'Invalid or expired authorization code',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (authCode.redirectUri !== redirect_uri) {
      throw new OAuthTokenError(
        'invalid_grant',
        'redirect_uri mismatch',
        HttpStatus.BAD_REQUEST,
      );
    }

    // RFC 9449 §10: a code bound to a DPoP key by the authorization
    // request's dpop_jkt is redeemed only with a proof of that key.
    if (authCode.dpopJkt && dpop?.jkt !== authCode.dpopJkt) {
      throw new OAuthTokenError(
        'invalid_grant',
        'The authorization code is bound to a different DPoP key',
        HttpStatus.BAD_REQUEST,
      );
    }

    // MCP connectors need PKCE even when they also authenticate with a secret.
    // For an internal server client PKCE stands in for the secret.
    if (
      (client.clientType === 'PUBLIC' ||
        mcpKind(client) === 'connector' ||
        opts.serverClient === true) &&
      !authCode.codeChallenge
    ) {
      throw new OAuthTokenError(
        'invalid_request',
        'PKCE (code_challenge) is required for this client',
        HttpStatus.BAD_REQUEST,
      );
    }

    // PKCE verification
    if (authCode.codeChallenge) {
      if (!code_verifier) {
        throw new OAuthTokenError(
          'invalid_request',
          'code_verifier is required for PKCE',
          HttpStatus.BAD_REQUEST,
        );
      }
      const computedChallenge = Buffer.from(
        this.crypto.sha256(code_verifier),
        'hex',
      ).toString('base64url');

      if (computedChallenge !== authCode.codeChallenge) {
        throw new OAuthTokenError(
          'invalid_grant',
          'Invalid code_verifier',
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    // The authorization request's resources, narrowed by this request's.
    const resources = await this.grantResources(
      realm,
      authCode.resource ?? [],
      body,
    );

    const user = await this.prisma.user.findUnique({
      where: { id: authCode.userId },
    });
    // A user disabled between sign-in and code exchange gets no tokens.
    if (!user || !user.enabled) {
      throw new OAuthTokenError(
        'invalid_grant',
        'User not found',
        HttpStatus.BAD_REQUEST,
      );
    }

    const lockStatus = this.bruteForceService.checkLocked(realm, user);
    if (lockStatus.locked) {
      throw new OAuthTokenError(
        'invalid_grant',
        'Account is temporarily locked. Please try again later.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const { scopes, mappers } = await this.checkUserGrantScopes(
      realm,
      client,
      authCode.scope ?? undefined,
      resources,
      await this.clientAllowsOfflineAccess(client.id),
      user.id,
    );

    // Reflect the auth context actually *satisfied* during login (persisted on
    // the code at authorization time), not merely the client-*requested*
    // `acrValues`. Falls back to password-level for legacy/null codes.
    const acr = authCode.satisfiedAcr ?? ACR_PASSWORD;
    // Empty for a federated sign-in; the token then carries no amr claim.
    const amr = authCode.amr;

    const session = this.newSession(
      realm,
      {
        userId: user.id,
        ipAddress: ip,
        userAgent,
        // Persist so the refresh_token grant can preserve acr/amr (see
        // handleRefreshTokenGrant).
        satisfiedAcr: acr,
        amr,
        authTime: authCode.authTime ?? authCode.createdAt,
      },
      sessionId,
    );

    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.CODE_TO_TOKEN,
      userId: user.id,
      sessionId: session.id,
      clientId: client_id,
      ipAddress: ip,
    });
    this.metricsService.authTokenIssuedTotal.inc({
      realm: realm.name,
      grant_type: 'authorization_code',
    });

    return this.issueTokens(
      realm,
      user,
      client,
      session,
      scopes,
      authCode.scope ?? undefined,
      authCode.nonce ?? undefined,
      authCode.authTime ?? authCode.createdAt,
      acr,
      amr,
      authCode.code,
      { binding, dpop, resources, mappers },
    );
  }

  private async handleDeviceCodeGrant(
    realm: Realm,
    body: Record<string, string>,
    ip?: string,
    userAgent?: string,
    ctx: TokenRequestContext = {},
  ): Promise<TokenResponse> {
    const { device_code, client_id } = body;

    if (!device_code) {
      throw new OAuthTokenError(
        'invalid_request',
        'device_code is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    const { client, binding, dpop } = await this.validateClientForTokens(
      realm,
      body,
      'urn:ietf:params:oauth:grant-type:device_code',
      { ctx },
    );
    const resources = await this.grantResources(realm, [], body);

    const deviceCode = await this.prisma.deviceCode.findUnique({
      where: { deviceCode: device_code },
    });

    if (!deviceCode || deviceCode.realmId !== realm.id) {
      throw new OAuthTokenError(
        'authorization_pending',
        undefined,
        HttpStatus.BAD_REQUEST,
      );
    }

    // RFC 8628 §3.4: a device code is redeemed only by the client it was
    // issued to. Another client of the realm holding a leaked device_code
    // must not get the user's tokens.
    if (deviceCode.clientId !== client.id) {
      throw new OAuthTokenError(
        'invalid_grant',
        'The device code was issued to another client',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (deviceCode.expiresAt < new Date()) {
      throw new OAuthTokenError(
        'expired_token',
        undefined,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (deviceCode.denied) {
      throw new OAuthTokenError(
        'access_denied',
        undefined,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!deviceCode.approved || !deviceCode.userId) {
      throw new OAuthTokenError(
        'authorization_pending',
        undefined,
        HttpStatus.BAD_REQUEST,
      );
    }

    // RFC 8628 §3.5 — enforce minimum polling interval.
    // If the client polls before the required interval has elapsed, increase the
    // interval by 5 seconds and return `slow_down` so the client backs off.
    if (deviceCode.lastPolledAt) {
      const elapsed = Date.now() - deviceCode.lastPolledAt.getTime();
      if (elapsed < deviceCode.interval * 1000) {
        await this.prisma.deviceCode.update({
          where: { id: deviceCode.id },
          data: {
            lastPolledAt: new Date(),
            interval: deviceCode.interval + 5,
          },
        });
        throw new OAuthTokenError(
          'slow_down',
          undefined,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    // Polling is within the allowed window — record the timestamp.
    await this.prisma.deviceCode.update({
      where: { id: deviceCode.id },
      data: { lastPolledAt: new Date() },
    });

    if (!deviceCode.approved || !deviceCode.userId) {
      throw new OAuthTokenError(
        'authorization_pending',
        undefined,
        HttpStatus.BAD_REQUEST,
      );
    }

    // Device has been approved — issue tokens. The user may have been
    // disabled or locked since approving; refuse then (fail closed).
    const user = await this.prisma.user.findUnique({
      where: { id: deviceCode.userId },
    });
    if (
      !user ||
      !user.enabled ||
      this.bruteForceService.checkLocked(realm, user).locked
    ) {
      throw new OAuthTokenError(
        'invalid_grant',
        'User not found',
        HttpStatus.BAD_REQUEST,
      );
    }

    // The approval was made on the verification page, through the hosted
    // login (second factor included), and recorded the level it reached.
    // A user who has or needs a second factor gets tokens only from an
    // approval made at that level or above: a code approved before 0.23.0
    // (no level recorded) or from a session older than the user's MFA is
    // refused, as it always was.
    const acr = deviceCode.satisfiedAcr ?? ACR_PASSWORD;
    if (
      !satisfiesAcr(acr, ACR_MFA) &&
      (await this.mfaService.isMfaRequired(realm, user.id))
    ) {
      throw new OAuthTokenError(
        'invalid_grant',
        'The approval did not include the second factor this account requires. Approve the device again.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const { scopes, mappers } = await this.checkUserGrantScopes(
      realm,
      client,
      deviceCode.scope ?? undefined,
      resources,
      await this.clientAllowsOfflineAccess(client.id),
      user.id,
    );

    // Single use: of concurrent polls, only the one that removes the code
    // gets tokens.
    const { count } = await this.prisma.deviceCode.deleteMany({
      where: { id: deviceCode.id, approved: true },
    });
    if (count !== 1) {
      throw new OAuthTokenError(
        'invalid_grant',
        'The device code has already been used',
        HttpStatus.BAD_REQUEST,
      );
    }

    // The session carries how the user signed in to approve, as one from
    // the authorization code flow does (so refresh keeps acr/amr).
    const authTime = deviceCode.authTime ?? new Date();
    const session = this.newSession(realm, {
      userId: user.id,
      ipAddress: ip,
      userAgent,
      satisfiedAcr: acr,
      amr: deviceCode.amr,
      authTime,
    });

    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.DEVICE_CODE_TO_TOKEN,
      userId: user.id,
      sessionId: session.id,
      clientId: client_id,
      ipAddress: ip,
    });
    this.metricsService.authTokenIssuedTotal.inc({
      realm: realm.name,
      grant_type: 'device_code',
    });

    return this.issueTokens(
      realm,
      user,
      client,
      session,
      scopes,
      deviceCode.scope ?? undefined,
      undefined,
      authTime,
      acr,
      deviceCode.amr,
      undefined,
      { binding, dpop, resources, mappers },
    );
  }

  /**
   * Enforces one way of authenticating the client per request (RFC 6749
   * §2.3), before anything else, and returns the parameters with the
   * `client_id` HTTP Basic carried, which the handlers read from `body`.
   * The secret stays out of `body`.
   */
  private withPresentedClientId(
    body: Record<string, string>,
    ctx: TokenRequestContext,
  ): Record<string, string> {
    const presented = this.clientAuthenticator.readCredentials({
      body,
      authorization: ctx.authorization,
    });
    return presented.clientId !== undefined && body['client_id'] === undefined
      ? { ...body, client_id: presented.clientId }
      : body;
  }

  /**
   * Authenticates the client of a token request (see ClientAuthenticator)
   * and checks it may use the grant. The grant check runs once the client is
   * known and before its secret is checked, so a disallowed grant is
   * `unauthorized_client` whatever the secret.
   */
  private async validateClient(
    realm: Realm,
    body: Record<string, string>,
    grantType?: string,
    opts: { skipSecret?: boolean; ctx?: TokenRequestContext } = {},
  ): Promise<Client> {
    return (await this.authenticateClient(realm, body, grantType, opts)).client;
  }

  /**
   * {@link validateClient} for a grant that issues tokens: also decides what
   * they are bound to (RFC 8705 §3, RFC 9449 §5), and refuses a client that
   * must receive bound tokens but presented no certificate or no DPoP proof.
   */
  private async validateClientForTokens(
    realm: Realm,
    body: Record<string, string>,
    grantType: string,
    opts: { skipSecret?: boolean; ctx?: TokenRequestContext } = {},
  ): Promise<{
    client: Client;
    binding: CertificateBinding | null;
    dpop: DpopBinding | null;
  }> {
    const auth = await this.authenticateClient(realm, body, grantType, opts);
    return {
      client: auth.client,
      binding: certificateBindingFor(auth),
      dpop: dpopBindingFor(auth.client, opts.ctx?.dpop),
    };
  }

  private async authenticateClient(
    realm: Realm,
    body: Record<string, string>,
    grantType: string | undefined,
    opts: { skipSecret?: boolean; ctx?: TokenRequestContext },
  ): Promise<AuthenticatedClient> {
    return this.clientAuthenticator.authenticate({
      realm,
      body,
      authorization: opts.ctx?.authorization,
      clientCert: opts.ctx?.clientCert,
      skipCredentialCheck: opts.skipSecret === true,
      beforeCredentialCheck: grantType
        ? (client) => assertGrantAllowed(client, grantType)
        : undefined,
    });
  }

  private refuseMachineScope(
    realm: Realm,
    clientId: string,
    grantType: string,
    ip: string | undefined,
    description: string,
  ): OAuthTokenError {
    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.CLIENT_LOGIN_ERROR,
      clientId,
      ipAddress: ip,
      error: 'invalid_scope',
      details: { grant_type: grantType },
    });
    return new OAuthTokenError('invalid_scope', description);
  }

  /**
   * Resolve the grant once for both kinds of client credentials. Neither
   * gets an ID token or an offline session. Keep the client's custom
   * defaults, without the user grant's implicit openid.
   */
  private async checkClientCredentialsRequest(
    realm: Realm,
    client: Pick<Client, 'id' | 'realmId'>,
    body: Record<string, string>,
  ): Promise<{ scopes: string[]; resources: string[] }> {
    try {
      const granted = await this.scopesService.resolveClientScopes(
        client,
        body['scope'],
        { strict: true },
      );
      // Keep built-in scopes first, as on the user grants.
      const scopes = clientCredentialsScopes(granted);
      const builtIn = scopes.filter(
        (s) => isBuiltInScope(s) && s !== 'offline_access',
      );
      const custom = scopes.filter((s) => !isBuiltInScope(s));
      const resources = await resolveResources(
        this.prisma,
        realm.id,
        body['resource'],
      );
      return { scopes: [...builtIn, ...custom], resources };
    } catch (err) {
      throw asTokenError(err);
    }
  }

  /**
   * The resources of a grant that already named some (the authorization
   * request's, or a refresh token's), narrowed by the token request's own
   * `resource` (RFC 8707 §2.2).
   */
  private async grantResources(
    realm: Realm,
    granted: string[],
    body: Record<string, unknown>,
  ): Promise<string[]> {
    try {
      const requested = await resolveResources(
        this.prisma,
        realm.id,
        body['resource'],
      );
      return narrowResources(granted, requested);
    } catch (err) {
      throw asTokenError(err);
    }
  }

  /** Reuse the same mappers for the audience check and for issuance. */
  private async tokenMappers(
    realm: Realm,
    clientId: string,
    scopes: string[],
  ): Promise<ProtocolMapper[]> {
    try {
      return structuredClone(
        await this.lookups.scopeMappers(realm.id, scopes, () =>
          this.scopesService.getScopeMappers(scopes, realm.id),
        ),
      );
    } catch (err) {
      this.logger.warn(
        `Could not load the protocol mappers for client '${clientId}' in ` +
          `realm '${realm.name}'; tokens are issued without them ` +
          `(${err instanceof Error ? err.name : typeof err})`,
      );
      return [];
    }
  }

  /** Generic grants add defaults outside MCP consent. Remove them before
   * checking the API's scopes or spending a refresh token or device code. */
  private applyConnectorConsent(
    client: Client,
    granted: string[],
    scope: string | undefined,
    resources: string[],
  ): string[] {
    if (mcpKind(client) !== 'connector') return granted;
    const approved = splitScopes(scope);
    const narrowed = granted.filter(
      (s) => approved.includes(s) && MCP_SCOPES.includes(s),
    );
    if (
      !narrowed.length ||
      resources.length !== 1 ||
      resources[0] !== process.env['MCP_PUBLIC_URL']
    ) {
      throw new OAuthTokenError(
        'invalid_grant',
        'The MCP grant is no longer valid',
      );
    }
    return narrowed;
  }

  /** Check the grant before rotating a refresh token or redeeming a device. */
  private async checkUserGrantScopes(
    realm: Realm,
    client: Client,
    scope: string | undefined,
    resources: string[],
    offlineAccess: boolean,
    userId: string,
  ) {
    // An empty stored scope means none were granted, distinct from an omitted scope.
    const granted =
      scope === ''
        ? []
        : await this.grantedUserScopes(client, scope, offlineAccess);
    // Keep newly assigned defaults unless the user declined them.
    const scopes = this.applyConnectorConsent(
      client,
      await withoutDeclinedScopes(
        this.prisma,
        realm.id,
        userId,
        client.id,
        granted,
      ),
      scope,
      resources,
    );
    const mappers = resources.length
      ? undefined
      : await this.tokenMappers(realm, client.clientId, scopes);
    if (
      await missingResourceScope(this.prisma, realm.id, scopes, {
        clientId: client.clientId,
        resources,
        mappedAudiences: mappers && accessTokenAudiences(mappers),
      })
    ) {
      throw new OAuthTokenError(
        'invalid_scope',
        scopes.length
          ? API_SCOPE_REQUIRED
          : 'A token for a resource requires at least one granted scope. Request an assigned scope when authorizing.',
      );
    }
    return { scopes, mappers };
  }

  /**
   * The scopes a user token gets: the built-in OIDC scopes the request names
   * (`openid` if none; `offline_access` only where allowed), then the
   * client's own client scopes (ScopesService.resolveClientScopes). The
   * built-in part is what every token had before 0.19.0.
   */
  private async grantedUserScopes(
    client: Client,
    scope: string | undefined,
    offlineAccess: boolean,
  ): Promise<string[]> {
    const builtIn = this.scopesService
      .parseAndValidate(scope)
      .filter((s) => offlineAccess || s !== 'offline_access');
    const custom = (
      await this.scopesService.resolveClientScopes(
        { id: client.id, realmId: client.realmId },
        scope,
      )
    ).filter((s) => !isBuiltInScope(s));
    return [...(builtIn.length > 0 ? builtIn : ['openid']), ...custom];
  }

  /**
   * As for user grants, respect the client's default roles assignment.
   * Older clients can have no built-in assignments at all. Keep their
   * default role claims when no built-in scope was selected, whether or
   * not the request also names an API permission.
   */
  private async hasDefaultServiceAccountRoles(
    clientDbId: string,
    scopes: string[],
  ): Promise<boolean> {
    const { defaults, optional } =
      await this.scopesService.clientScopeNames(clientDbId);
    return (
      defaults.includes('roles') ||
      (!defaults.some(isBuiltInScope) &&
        !optional.some(isBuiltInScope) &&
        !scopes.some(isBuiltInScope))
    );
  }

  private async issueTokens(
    realm: Realm,
    user: UserClaimSource,
    client: Client,
    /**
     * The session the tokens belong to: the id of an existing one (refresh,
     * a browser login's code), a new one from `newSession`, which is created
     * here together with its refresh token, or `null` for a session-less
     * access token alone: no `sid`, no refresh token, no ID token. That is
     * what a service account gets from client_credentials (RFC 6749 §4.4.3).
     */
    session: string | NewSession | null,
    effectiveScopes: string[],
    scope?: string,
    nonce?: string,
    authTime?: Date,
    acr?: string,
    amr?: string[],
    code?: string,
    options: IssueTokensOptions = {},
  ): Promise<TokenResponse> {
    // The client's authorization policy (opt-in), for every grant that
    // issues tokens for a user (refresh included, so a policy change takes
    // effect at the next refresh). A service account's session-less token
    // is not for a user and is not checked.
    const { clientId } = client;
    if (session !== null && this.clientAccess) {
      const access = await this.clientAccess.check(
        realm,
        client,
        user.id,
        'token',
      );
      if (!access.allowed) {
        throw new OAuthTokenError(
          'access_denied',
          'The authorization policy does not allow this user to use this application',
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    const binding = options.binding ?? null;
    const dpop = options.dpop ?? null;
    const resources = options.resources ?? [];
    const sessionId =
      typeof session === 'string' ? session : (session?.id ?? null);
    const signingKey = await this.getSigningKey(
      realm,
      client.accessTokenSignedResponseAlg,
      clientId,
    );

    const connector = mcpKind(client) === 'connector';
    const lifetime = connector ? mcpLifetime() : realm.accessTokenLifespan;
    const validatedScope = this.scopesService.toString(effectiveScopes);
    // The ID token's key, resolved before anything is written: a missing key
    // fails the request (server_error) rather than leave a session behind.
    const idTokenSigningKey = this.scopesService.hasOpenidScope(effectiveScopes)
      ? await this.getSigningKey(
          realm,
          client.idTokenSignedResponseAlg,
          clientId,
        )
      : null;

    // Resolve scope-filtered user claims
    const allowedClaims =
      this.scopesService.getClaimsForScopes(effectiveScopes);
    // The user's roles (direct and through groups) and attribute claims,
    // from the in-process cache. A copy: the token payload, the mappers and
    // the enrichment plugins below may all modify what they are given.
    const { attributeClaims, realmRoles, resourceAccess } = structuredClone(
      await this.lookups.userGrants(user.id, () =>
        loadUserGrants(this.prisma, this.customAttributesService, user.id),
      ),
    );
    // Custom OIDC attributes normally bypass the scope filter. A connector
    // gets the subject and authentication context below, without a profile.
    const userClaims = connector
      ? {}
      : resolveUserClaims(user, allowedClaims, attributeClaims);

    const mappers =
      options.mappers ??
      (await this.tokenMappers(realm, clientId, effectiveScopes));
    const mapperContext: MapperContext = {
      userId: user.id,
      username: user.username ?? '',
      email: user.email ?? null,
      emailVerified: user.emailVerified ?? false,
      firstName: user.firstName ?? null,
      lastName: user.lastName ?? null,
      realmRoles,
      resourceAccess,
      omitEmptyRoles: session === null,
      // The organization claim's source: one query, and only when a
      // granted scope has an organization mapper.
      ...(hasOrganizationMapper(mappers)
        ? {
            organizations: await this.scopesService.organizationsForClaim(
              realm.id,
              user.id,
              effectiveScopes,
            ),
          }
        : {}),
      // The groups claim's source, likewise: only when a granted scope has
      // a group membership mapper.
      ...(hasGroupMembershipMapper(mappers)
        ? {
            groups: await this.scopesService.groupsForClaim(realm.id, user.id),
          }
        : {}),
    };
    const mapperLog = { realm: realm.name, clientId };
    const mapperClaims = this.protocolMapperExecutor.executeMappers(
      mappers,
      mapperContext,
      {},
      'access',
      mapperLog,
    );

    // Claims the server decides. Protocol mappers and enrichment plugins run
    // after them and may add claims, but never change or remove these.
    const protectedClaims: JWTPayload = {
      iss: this.getIssuer(realm),
      sub: user.id,
      aud: accessTokenAudience(clientId, resources, mappers),
      ...scopeClaim(validatedScope),
      typ: 'Bearer',
      azp: clientId,
      ...(sessionId ? { sid: sessionId } : {}),
      // RFC 9068 §2.2: surface the authentication context (acr) and methods
      // (amr) in the access token too, so a resource server can make step-up /
      // assurance decisions from the bearer token without needing the id_token.
      // Only user grants have an authentication context. Default those to password.
      ...(session === null ? {} : { acr: acr ?? ACR_PASSWORD }),
      ...(connector &&
        authTime && { auth_time: Math.floor(authTime.getTime() / 1000) }),
      ...(amr && amr.length > 0 ? { amr } : {}),
      // RFC 8705 §3.1, RFC 9449 §6.1. Protected, so withProtectedClaims
      // restores it after mappers and plugins: none of them can rebind or
      // unbind a token.
      ...cnfClaim(binding, dpop),
    };

    // Only check the service account's default assignment when it has
    // roles to include. User tokens keep the legacy omitted-scope default.
    const roles = nestedRoleClaims(mapperContext);
    const includeRoles =
      allowedClaims.has('realm_access') ||
      (session === null
        ? Object.keys(roles).length > 0 &&
          (await this.hasDefaultServiceAccountRoles(client.id, effectiveScopes))
        : scope === undefined);
    const accessTokenPayload: JWTPayload = {
      ...protectedClaims,
      ...userClaims,
      ...(includeRoles ? roles : {}),
      // withProtectedClaims below restores the server's claims after the
      // plugins too; the mappers are also kept from the ones it leaves to
      // signing (exp, iat, jti) and to the ID token (at_hash, c_hash).
      ...withoutReservedClaims(mapperClaims),
    };

    // Allow token-enrichment plugins to add custom claims (non-blocking)
    const enrichedPayload = withProtectedClaims(
      this.pluginManager
        ? await this.pluginManager.enrichToken(
            accessTokenPayload,
            { ...user },
            realm.name,
          )
        : accessTokenPayload,
      protectedClaims,
    );

    const accessToken = await this.jwkService.signJwt(
      enrichedPayload,
      signingKey.privateKey,
      signingKey.kid,
      lifetime,
      undefined,
      signingKey.algorithm,
    );

    if (sessionId === null) {
      return {
        access_token: accessToken,
        token_type: tokenType(dpop),
        expires_in: lifetime,
        ...scopeClaim(validatedScope),
      };
    }

    // Determine if this is an offline token
    const isOffline = effectiveScopes.includes('offline_access');

    // A new session granted offline_access is an offline session: it lives
    // for the offline lifespan, not the normal session lifespan the grant
    // that created it asked for (see sessions/session-lifetime.ts). Without
    // this the hourly clean-up deleted it, and its offline tokens with it,
    // after refreshTokenLifespan.
    let sessionExpiry: Date | null = options.sessionExpiresAt ?? null;
    if (session && typeof session !== 'string') {
      if (isOffline) {
        session.data.expiresAt = sessionExpiresAt(
          realm,
          true,
          session.data.createdAt as Date,
        );
      }
      sessionExpiry = new Date(session.data.expiresAt);
    }

    // Generate opaque refresh token
    const rawRefreshToken = this.crypto.generateSecret(64);
    const refreshTokenHash = this.crypto.sha256(rawRefreshToken);

    const refreshToken = {
      tokenHash: refreshTokenHash,
      // An empty grant must stay distinct from a legacy, untracked (null) scope.
      scope: validatedScope,
      expiresAt: refreshTokenExpiresAt(realm, isOffline, sessionExpiry),
      isOffline,
      clientId,
      // RFC 8705 §4: a public client's refresh token is bound too, so only
      // the holder of the certificate can refresh it.
      ...(binding?.refreshToken ? { cnfX5tS256: binding.x5tS256 } : {}),
      // RFC 9449 §5: likewise to the DPoP key, for the holder of that key.
      ...(dpop?.refreshToken ? { cnfJkt: dpop.jkt } : {}),
      // A refresh issues access tokens for the same resources (RFC 8707).
      ...(resources.length > 0 ? { resource: resources } : {}),
    };
    if (typeof session === 'string') {
      try {
        const data = { ...refreshToken, sessionId };
        const retry = options.refreshRetry;
        if (retry) {
          // Lock the rotated row until the successor is stored. Explicit
          // revocation uses the same row to close the grace window.
          const issued = await this.prisma.$transaction(async (tx) => {
            const { count } = await tx.refreshToken.updateMany({
              where: recentRotationWhere(retry),
              data: { revoked: true },
            });
            if (count === 0) return false;
            await tx.refreshToken.create({ data });
            return true;
          });
          if (!issued) {
            await this.endSessionOnRefreshTokenReuse(realm, sessionId);
            throw new OAuthTokenError(
              'invalid_grant',
              'Invalid or expired refresh token',
            );
          }
        } else {
          await this.prisma.refreshToken.create({ data });
        }
      } catch (err) {
        // The session ended (logout, revocation, or evicted by a newer
        // login) after this request was authorised: that is a grant that
        // no longer holds, not a server error.
        if ((err as { code?: string }).code === 'P2003') {
          throw new OAuthTokenError(
            'invalid_grant',
            'The session has ended',
            HttpStatus.BAD_REQUEST,
          );
        }
        throw err;
      }
    } else if (session) {
      // A new session and its refresh token are one write, so no concurrent
      // login can evict the session while it has no token yet. The cap is
      // enforced afterwards, against the user's other sessions only.
      await this.prisma.session.create({
        data: {
          ...session.data,
          id: session.id,
          // Recorded here, where every grant that creates a session passes,
          // so none can leave them out. clientId is the OAuth client_id the
          // session was issued to, as on its refresh tokens. Before 0.17.0
          // neither was written: realm_id stayed '' and client_id null.
          realmId: realm.id,
          clientId,
          refreshTokens: { create: refreshToken },
        },
      });
      await this.enforceSessionLimit(realm, session, isOffline);

      // Continuous verification watches the new session from here on, where
      // the realm has it on. Not awaited: it may wait on a geo-IP lookup, and
      // the sign-in must neither wait for it nor fail with it (enroll logs
      // and swallows its errors). The session is already committed.
      void this.sessionRiskEnrollment?.enroll(realm, {
        id: session.id,
        userId: session.data.userId,
        clientId,
        ipAddress: session.data.ipAddress,
      });
    }

    // A user's tokens were issued (a new session or a refresh of one): the
    // user is active this month. Service accounts never get here (no
    // session). At most one write per user per month; never throws.
    await this.usage.record(realm.id, user.id);

    // Build ID token if openid scope is present
    let idToken: string | undefined;
    if (idTokenSigningKey) {
      idToken = await this.buildIdToken({
        realm,
        user,
        clientId,
        sessionId,
        scopes: effectiveScopes,
        accessToken,
        nonce,
        authTime,
        // OIDC Dynamic Client Registration 1.0 §2 id_token_signed_response_alg.
        signingKey: idTokenSigningKey,
        acr,
        amr,
        code,
        attributeClaims,
        // Their own copy of the context: the enrichment plugins above were
        // handed the access token's payload, which shares the role lists.
        mapperClaims: this.protocolMapperExecutor.executeMappers(
          mappers,
          structuredClone(mapperContext),
          {},
          'id',
          mapperLog,
        ),
      });
    }

    return {
      access_token: accessToken,
      token_type: tokenType(dpop),
      expires_in: lifetime,
      refresh_token: rawRefreshToken,
      ...scopeClaim(validatedScope),
      session_state: sessionId,
      ...(idToken ? { id_token: idToken } : {}),
    };
  }

  private async buildIdToken(params: {
    realm: Realm;
    user: UserClaimSource;
    clientId: string;
    sessionId: string;
    scopes: string[];
    accessToken: string;
    nonce?: string;
    authTime?: Date;
    signingKey: { privateKey: string; kid: string; algorithm: string };
    acr?: string;
    amr?: string[];
    code?: string;
    attributeClaims: Record<string, string>;
    /** What the protocol mappers that go to the ID token produced. */
    mapperClaims: Record<string, unknown>;
  }): Promise<string> {
    const allowedClaims = this.scopesService.getClaimsForScopes(params.scopes);
    const userClaims = resolveUserClaims(
      params.user,
      allowedClaims,
      params.attributeClaims,
    );

    // Resolve the ACR claim:
    //  - Use explicitly provided acr (from step-up flow) if available
    //  - Otherwise default to ACR_PASSWORD ("urn:idenplane:acr:password")
    const resolvedAcr = params.acr ?? ACR_PASSWORD;

    // User and mapper claims first, without the claims only the server sets:
    // an attribute or a mapper naming a registered claim must neither
    // replace the server's value nor add one the server left out (a nonce
    // the request did not send, say).
    const idTokenPayload: JWTPayload = {
      ...withoutReservedClaims({ ...userClaims, ...params.mapperClaims }),
      iss: this.getIssuer(params.realm),
      sub: params.user.id,
      aud: params.clientId,
      azp: params.clientId,
      typ: 'ID',
      sid: params.sessionId,
      // Hashed with the hash of the ID token's own algorithm (§3.3.2.11).
      at_hash: this.jwkService.computeAtHash(
        params.accessToken,
        params.signingKey.algorithm,
      ),
      auth_time: params.authTime
        ? Math.floor(params.authTime.getTime() / 1000)
        : Math.floor(Date.now() / 1000),
      acr: resolvedAcr,
      ...(params.amr && params.amr.length > 0 ? { amr: params.amr } : {}),
      ...(params.code
        ? {
            c_hash: this.jwkService.computeChash(
              params.code,
              params.signingKey.algorithm,
            ),
          }
        : {}),
    };

    if (params.nonce) {
      idTokenPayload['nonce'] = params.nonce;
    }

    // The ID token lives as long as the access token, as in Keycloak: it is
    // read once at sign-in, and there is no separate lifespan to configure.
    return this.jwkService.signJwt(
      idTokenPayload,
      params.signingKey.privateKey,
      params.signingKey.kid,
      params.realm.accessTokenLifespan,
      undefined,
      params.signingKey.algorithm,
    );
  }

  /**
   * The key a token is signed with: the current key of the algorithm the
   * client chose for this kind of token, or of the realm's default.
   */
  private async getSigningKey(
    realm: Realm,
    chosen?: string | null,
    clientId?: string | null,
  ) {
    const key = await this.lookups.tokenSigningKey(realm, chosen, clientId);
    if (!key) {
      throw new Error('No active signing key found for realm');
    }
    return key;
  }

  private getIssuer(realm: Realm): string {
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    return `${baseUrl}/realms/${realm.name}`;
  }

  /**
   * A session for a fresh sign-in, not yet written: `issueTokens` creates it
   * together with its refresh token and then applies the realm's session
   * cap. Its id and creation time are fixed now, so the tokens and login
   * events can name it and the cap can order it against concurrent logins.
   */
  private newSession(
    realm: SessionLifetimeSettings,
    data: Omit<
      Prisma.SessionUncheckedCreateInput,
      'id' | 'refreshTokens' | 'createdAt' | 'expiresAt'
    >,
    id: string = randomUUID(),
  ): NewSession {
    const now = new Date();
    // auth_time defaults to now: the password, MFA and device grants
    // authenticate the user in this request. The expiry is counted from the
    // same instant as createdAt (a normal session; issuing an offline token
    // later moves it to the offline lifespan).
    return {
      id,
      data: {
        ...data,
        authTime: data.authTime ?? now,
        createdAt: now,
        expiresAt: sessionExpiresAt(realm, false, now),
      },
    };
  }

  /**
   * An administrator opts a client into offline tokens by assigning it the
   * `offline_access` client scope (default or optional).
   */
  private async clientAllowsOfflineAccess(
    clientDbId: string,
  ): Promise<boolean> {
    const where = {
      clientId: clientDbId,
      clientScope: { name: 'offline_access' },
    };
    const [asDefault, asOptional] = await Promise.all([
      this.prisma.clientDefaultScope.count({ where }),
      this.prisma.clientOptionalScope.count({ where }),
    ]);
    return asDefault + asOptional > 0;
  }

  /**
   * RFC 6749 §4.1.2: when a used code is presented again, revoke the tokens
   * issued from it. Ending their session deletes its refresh tokens and makes
   * its access tokens introspect as inactive (they carry its `sid`).
   *
   * Only the code's own client can trigger this, proving itself the way the
   * exchange does (its secret, already checked, or the PKCE verifier), and only
   * shortly after the code expired: a used code that leaked later must not let
   * anyone end the user's session.
   */
  private async revokeReplayedCode(
    realm: Realm,
    code: string,
    client: { id: string; clientType: string },
    codeVerifier: string | undefined,
  ): Promise<void> {
    const replayed = await this.prisma.authorizationCode.findUnique({
      where: { code },
      select: {
        used: true,
        sessionId: true,
        clientId: true,
        codeChallenge: true,
        expiresAt: true,
      },
    });
    if (!replayed?.used || !replayed.sessionId) return;
    if (replayed.clientId !== client.id) return;
    if (Date.now() > replayed.expiresAt.getTime() + REPLAY_REVOCATION_WINDOW_MS)
      return;
    if (client.clientType !== 'CONFIDENTIAL') {
      const proven =
        !!replayed.codeChallenge &&
        !!codeVerifier &&
        Buffer.from(this.crypto.sha256(codeVerifier), 'hex').toString(
          'base64url',
        ) === replayed.codeChallenge;
      if (!proven) return;
    }
    const ended = await deleteSessionsReturning(this.prisma, [
      replayed.sessionId,
    ]);
    // The client that replayed the code is told too: it may be the
    // attacker's copy of the client, but the genuine one shares its
    // registration and must drop the session.
    this.backchannelLogout?.notifySessionsEnded(realm, ended);
    this.logger.warn(
      `Authorization code replayed by client ${client.id}; revoked the tokens issued from it`,
    );
  }

  /**
   * Enforce the per-realm maximum concurrent OAuth sessions for a user, right
   * after `session` was created: of the user's sessions *older* than it, all
   * but the newest `maxSessionsPerUser - 1` are deleted (FIFO), so with the
   * new one the user is at the cap.
   *
   * Only older sessions are considered. Concurrent sign-ins therefore never
   * evict each other's brand-new session from both sides (which, with a cap
   * of 1, would leave the user with none); the newest always survives, and
   * each newer sign-in trims what came before it.
   *
   * Offline sessions (created with `offline_access`) are outside the cap:
   * they are long-lived grants an app holds for the user, not concurrent
   * sign-ins. They neither count toward it nor are evicted by it, and
   * creating one evicts nothing. A session is offline when any of its
   * refresh tokens is (the kind is fixed at creation; see
   * sessions/session-lifetime.ts): a refresh that narrows the scope to a
   * normal token keeps the original offline token's row, revoked, until the
   * session ends.
   *
   * A `maxSessionsPerUser` value of 0 means "unlimited" — no eviction occurs.
   */
  private async enforceSessionLimit(
    realm: Realm,
    session: NewSession,
    isOffline: boolean,
  ): Promise<void> {
    if (isOffline) return;
    const maxSessions = (realm as Realm & { maxSessionsPerUser?: number })
      .maxSessionsPerUser;
    if (!maxSessions || maxSessions <= 0) return;

    const createdAt = session.data.createdAt as Date;
    const activeSessions = await this.prisma.session.findMany({
      where: {
        userId: session.data.userId,
        user: { realmId: realm.id },
        expiresAt: { gt: new Date() },
        refreshTokens: { none: { isOffline: true } },
        OR: [
          { createdAt: { lt: createdAt } },
          { createdAt, id: { lt: session.id } },
        ],
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });

    if (activeSessions.length >= maxSessions) {
      const toEvict = activeSessions.slice(
        0,
        activeSessions.length - maxSessions + 1,
      );
      const evictIds = toEvict.map((s) => s.id);

      // One statement: deleting a session deletes its refresh tokens
      // (ON DELETE CASCADE), so revoking them first only took more locks,
      // which concurrent sign-ins evicting overlapping sessions could take
      // in opposite orders and deadlock on. Eviction is housekeeping: the
      // new session is already written, so a failure here (a deadlock that
      // PostgreSQL broke by aborting this side) must not fail the sign-in;
      // the user's next sign-in trims again.
      try {
        const evicted = await deleteSessionsReturning(this.prisma, evictIds);
        // The clients holding an evicted session still think it is live.
        this.backchannelLogout?.notifySessionsEnded(realm, evicted);
      } catch (err) {
        this.logger.warn(
          `Could not evict ${evictIds.length} old session(s) of user ${session.data.userId}: ${String(err)}`,
        );
      }
    }
  }
}
