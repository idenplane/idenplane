import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type {
  NhiCredentialPolicy,
  NhiCredentialType,
  Prisma,
  Realm,
} from '@prisma/client';
import { decodeProtectedHeader } from 'jose';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { JwkService } from '../crypto/jwk.service.js';
import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import { RedisService } from '../redis/redis.service.js';
import { EventsService } from '../events/events.service.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { LoginEventType } from '../events/event-types.js';
import { OAuthTokenError } from '../auth/oauth-token-error.js';
import { ACCESS_TOKEN_TYP } from '../tokens/access-token-type.js';
import {
  API_KEY_GRANT_TYPE,
  ipInRanges,
} from '../service-accounts/api-key-access.js';
import { parseBasicClientCredentials } from '../common/utils/basic-client-auth.util.js';
import {
  ClientAssertionError,
  JWT_BEARER_ASSERTION_TYPE,
  unverifiedAssertionSubject,
  verifyClientAssertion,
} from '../client-auth/client-assertion.js';
import { ClientJwksService } from '../client-auth/client-jwks.service.js';
import { ClientAssertionReplayCache } from '../client-auth/client-assertion-replay.js';
import { NhiAuditService } from './nhi-audit.service.js';
import { authenticates, nhiCredentialStatus } from './nhi-credential-status.js';
import {
  JWT_BEARER_GRANT_TYPE,
  NHI_CREDENTIAL_CLAIM,
  nhiSubject,
} from './nhi-token-grants.js';

/** What the token endpoint answers (AuthService's TokenResponse, minus what an NHI never gets). */
export interface NhiTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope?: string;
}

/** The client authentication methods an OAUTH credential's client uses. */
export const NHI_SECRET_METHODS = [
  'client_secret_basic',
  'client_secret_post',
] as const;

/** Most JWT credentials tried for one assertion. */
const MAX_JWT_CREDENTIALS = 20;

const CREDENTIAL_SELECT = {
  id: true,
  realmId: true,
  nhiIdentityId: true,
  credentialType: true,
  keyHash: true,
  enabled: true,
  revoked: true,
  expiresAt: true,
  certNotBefore: true,
  certNotAfter: true,
  supersededById: true,
  rotationGraceUntil: true,
  allowedIpRanges: true,
  jwtSigningAlgorithm: true,
  jwtIssuer: true,
  jwtAudience: true,
  jwks: true,
  jwksUri: true,
  createdAt: true,
  nhiIdentity: {
    select: {
      id: true,
      name: true,
      enabled: true,
      lifecycleStatus: true,
      permissionScopes: true,
    },
  },
} as const satisfies Prisma.NhiCredentialSelect;

type CredentialRow = Prisma.NhiCredentialGetPayload<{
  select: typeof CREDENTIAL_SELECT;
}>;

type GrantName = 'api_key' | 'jwt_bearer' | 'client_credentials';

const GRANT_TYPE_OF: Record<GrantName, string> = {
  api_key: API_KEY_GRANT_TYPE,
  jwt_bearer: JWT_BEARER_GRANT_TYPE,
  client_credentials: 'client_credentials',
};

/** One token request on its way: who asks, how, and from where. */
interface IssueRequest {
  realm: Realm;
  grant: GrantName;
  credential: CredentialRow;
  ip?: string;
  /** The `scope` parameter, as sent. */
  scope?: string;
  /** The OAuth client an OAUTH credential authenticated as. */
  clientId?: string;
  /** Runs once every check has passed, before the token is signed (the jti claim). */
  lastCheck?: () => Promise<string | undefined>;
}

/**
 * Why a request was refused, for the audit log and the events, never for
 * the response, which says no more than the OAuth error.
 */
class NhiTokenDenied extends Error {
  constructor(
    readonly reason: string,
    readonly error: OAuthTokenError,
  ) {
    super(reason);
  }
}

/**
 * Access tokens for non-human identities that authenticate with an API_KEY,
 * JWT or OAUTH credential (certificate credentials authenticate the
 * identity's OAuth client over mutual TLS instead; see
 * NhiClientCertificateResolver).
 *
 * - API_KEY: the API key grant (`urn:idenplane:params:oauth:grant-type:api-key`)
 *   that service accounts use; the key goes in `api_key`.
 * - JWT: the JWT bearer grant (RFC 7523 §2.1): a JWT the identity signed
 *   with a key of the credential, `sub` the identity's id, `iss` the
 *   credential's `jwtIssuer` (default: the identity's id), `aud` the realm
 *   issuer or token endpoint (or the credential's `jwtAudience`), `exp` at
 *   most five minutes ahead and a `jti` used once.
 * - OAUTH: `client_credentials` with the client_id of the identity's OAuth
 *   client and the secret of one of its OAUTH credentials, sent with the
 *   client's method (client_secret_basic or client_secret_post).
 *
 * Every path then runs the same checks: the credential's computed status
 * (enabled, not revoked, not expired, identity enabled and ACTIVE), the
 * realm's highest-priority enabled credential policy for the credential's
 * type (requireCertificate, maxCredentialAgeDays, requireIpRestriction,
 * rateLimitPerMinute, maxRequestsPerDay, maxRequestsPerMonth), the
 * credential's own allowedIpRanges, and the requested scope against the
 * identity's permissionScopes. Secrets are compared as hashes, in constant
 * time.
 *
 * The token: `sub` `nhi:<identity id>`, `client_id`/`azp`/`aud` the same
 * (for OAUTH the client's client_id), `scope`, and `nhi_cid`, the credential,
 * which introspection checks. No refresh token. It never outlives the
 * credential. Each decision is an NHI audit entry (ACCESS_GRANTED /
 * ACCESS_DENIED with the reason) and a login event (CLIENT_LOGIN /
 * CLIENT_LOGIN_ERROR); a grant also updates the credential's lastUsedAt and
 * requestCount and the identity's usage statistics.
 */
@Injectable()
export class NhiTokenService {
  private readonly logger = new Logger(NhiTokenService.name);
  /** Use counters when Redis is not available (see countUse). */
  private readonly localCounters = new Map<
    string,
    { count: number; expiresAt: number }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly jwk: JwkService,
    private readonly lookups: CachedLookupsService,
    private readonly redis: RedisService,
    private readonly events: EventsService,
    private readonly metrics: MetricsService,
    private readonly audit: NhiAuditService,
    private readonly clientJwks: ClientJwksService,
    private readonly replay: ClientAssertionReplayCache,
  ) {}

  // ── API_KEY ────────────────────────────────────────────────────────────────

  /**
   * The API key grant for an NHI API key. `null` when `api_key` is not one
   * (no NHI API key of the realm has its hash), so the service-account path
   * decides; otherwise a token or an error.
   */
  async apiKeyGrant(
    realm: Realm,
    body: Record<string, string>,
    ip?: string,
  ): Promise<NhiTokenResponse | null> {
    const plainKey = body['api_key'];
    if (!plainKey) return null;
    const credential = await this.findBySecret(realm, 'API_KEY', plainKey);
    if (!credential) return null;
    return this.issue({
      realm,
      grant: 'api_key',
      credential,
      ip,
      scope: body['scope'],
    });
  }

  // ── JWT ────────────────────────────────────────────────────────────────────

  /** The JWT bearer grant (RFC 7523 §2.1) for an NHI identity's JWT credential. */
  async jwtBearerGrant(
    realm: Realm,
    body: Record<string, string>,
    ip?: string,
  ): Promise<NhiTokenResponse> {
    const assertion = body['assertion'];
    if (!assertion) {
      throw new OAuthTokenError('invalid_request', 'assertion is required');
    }
    const rejected = () =>
      new OAuthTokenError('invalid_grant', 'The assertion was rejected');

    const sub = unverifiedAssertionSubject(assertion);
    const credentials = sub
      ? await this.prisma.nhiCredential.findMany({
          where: {
            realmId: realm.id,
            nhiIdentityId: sub,
            credentialType: 'JWT',
          },
          select: CREDENTIAL_SELECT,
          orderBy: { createdAt: 'desc' },
          take: MAX_JWT_CREDENTIALS,
        })
      : [];
    if (credentials.length === 0) {
      // Not an identity of this realm, or one without a JWT credential:
      // nothing to audit against.
      this.recordEvent(realm, 'jwt_bearer', null, 'unknown_subject', ip);
      throw rejected();
    }

    // Live credentials first: a revoked one that also verifies only decides
    // when no live one does, and then refuses with its status.
    const now = new Date();
    const ordered = [...credentials].sort(
      (a, b) => Number(this.isLive(b, now)) - Number(this.isLive(a, now)),
    );
    let firstRejection: string | undefined;
    for (const credential of ordered) {
      const verified = await this.verifyAssertion(realm, credential, assertion);
      if (typeof verified === 'string') {
        firstRejection ??= verified;
        continue;
      }
      return this.issue({
        realm,
        grant: 'jwt_bearer',
        credential,
        ip,
        scope: body['scope'],
        lastCheck: async () =>
          (await this.replay.claimForNhiIdentity(
            credential.nhiIdentityId,
            verified.jti,
            new Date(verified.rememberUntil * 1000),
          ))
            ? undefined
            : 'assertion_replayed',
      });
    }
    const reason = `assertion_${firstRejection ?? 'rejected'}`;
    this.recordDenied(realm, 'jwt_bearer', ordered[0], reason, ip);
    throw rejected();
  }

  /** The verified assertion's jti, or why the credential does not verify it. */
  private async verifyAssertion(
    realm: Realm,
    credential: CredentialRow,
    assertion: string,
  ): Promise<{ jti: string; rememberUntil: number } | string> {
    if (!credential.jwks && !credential.jwksUri) return 'no_keys';
    if (credential.jwtSigningAlgorithm) {
      let alg: unknown;
      try {
        alg = decodeProtectedHeader(assertion).alg;
      } catch {
        return 'malformed';
      }
      if (alg !== credential.jwtSigningAlgorithm) {
        return 'algorithm_not_allowed';
      }
    }
    const issuer = this.issuer(realm);
    try {
      return await verifyClientAssertion({
        type: JWT_BEARER_ASSERTION_TYPE,
        assertion,
        clientId: credential.nhiIdentityId,
        issuer: credential.jwtIssuer ?? credential.nhiIdentityId,
        audiences: credential.jwtAudience
          ? [credential.jwtAudience]
          : [issuer, `${issuer}/protocol/openid-connect/token`],
        keys: this.clientJwks.resolverFor({
          clientId: `nhi-credential:${credential.id}`,
          jwks: credential.jwks,
          jwksUri: credential.jwksUri,
        }),
      });
    } catch (err) {
      if (err instanceof ClientAssertionError) return err.rejection;
      throw err;
    }
  }

  // ── OAUTH ──────────────────────────────────────────────────────────────────

  /**
   * `client_credentials` for the OAuth client of an NHI identity that
   * authenticates with the secrets of its OAUTH credentials. `null` for
   * any other client, so the regular client_credentials path decides.
   */
  async clientCredentialsGrant(
    realm: Realm,
    body: Record<string, string>,
    ip?: string,
    authorization?: string,
  ): Promise<NhiTokenResponse | null> {
    const basic = parseBasicClientCredentials(authorization);
    if (basic === 'malformed') return null;
    const clientId = basic?.clientId ?? body['client_id'];
    if (!clientId) return null;
    const client = await this.lookups.client(realm.id, clientId);
    const method = client?.tokenEndpointAuthMethod as
      (typeof NHI_SECRET_METHODS)[number] | null | undefined;
    if (
      !client?.nhiIdentityId ||
      !method ||
      !NHI_SECRET_METHODS.includes(method)
    ) {
      return null;
    }

    const invalidClient = () =>
      new OAuthTokenError(
        'invalid_client',
        'Client authentication failed',
        HttpStatus.UNAUTHORIZED,
      );
    if (
      basic &&
      body['client_id'] !== undefined &&
      body['client_id'] !== clientId
    ) {
      throw new OAuthTokenError(
        'invalid_request',
        'client_id does not match the Authorization header',
      );
    }
    if (basic && body['client_secret'] !== undefined) {
      throw new OAuthTokenError(
        'invalid_request',
        'Use either HTTP Basic or client_secret, not both',
      );
    }
    const presented = basic
      ? { method: 'client_secret_basic', secret: basic.clientSecret }
      : { method: 'client_secret_post', secret: body['client_secret'] };
    if (!client.enabled || presented.method !== method || !presented.secret) {
      this.recordEvent(
        realm,
        'client_credentials',
        client.nhiIdentityId,
        !client.enabled
          ? 'client_disabled'
          : !presented.secret
            ? 'missing_secret'
            : 'wrong_method',
        ip,
        clientId,
      );
      throw invalidClient();
    }

    const credential = await this.findBySecret(
      realm,
      'OAUTH',
      presented.secret,
      client.nhiIdentityId,
    );
    if (!credential) {
      void this.audit.recordAudit({
        realmId: realm.id,
        nhiIdentityId: client.nhiIdentityId,
        action: 'ACCESS_DENIED',
        success: false,
        errorCode: 'invalid_secret',
        ipAddress: ip,
        details: { grantType: 'client_credentials', clientId },
      });
      this.recordEvent(
        realm,
        'client_credentials',
        client.nhiIdentityId,
        'invalid_secret',
        ip,
        clientId,
      );
      throw invalidClient();
    }
    return this.issue({
      realm,
      grant: 'client_credentials',
      credential,
      ip,
      scope: body['scope'],
      clientId,
    });
  }

  // ── Shared ─────────────────────────────────────────────────────────────────

  /**
   * The realm's credential of `type` whose stored hash matches `plain`
   * (looked up by its first 8 characters, then compared in constant time),
   * revoked and expired ones included so the refusal can say why. A hash
   * written before 0.25.0 (Argon2) is replaced by the fast one on first use.
   */
  private async findBySecret(
    realm: Realm,
    type: NhiCredentialType,
    plain: string,
    nhiIdentityId?: string,
  ): Promise<CredentialRow | null> {
    if (plain.length < 8) return null;
    const candidates = await this.prisma.nhiCredential.findMany({
      where: {
        realmId: realm.id,
        credentialType: type,
        keyPrefix: plain.slice(0, 8),
        keyHash: { not: null },
        ...(nhiIdentityId ? { nhiIdentityId } : {}),
      },
      select: CREDENTIAL_SELECT,
    });
    for (const candidate of candidates) {
      const { valid, rehash } = await this.crypto.verifySecret(
        candidate.keyHash!,
        plain,
      );
      if (!valid) continue;
      if (rehash) {
        await this.prisma.nhiCredential
          .updateMany({
            where: { id: candidate.id, keyHash: candidate.keyHash },
            data: { keyHash: rehash },
          })
          .catch(() => {
            // Retried on the next use.
          });
      }
      return candidate;
    }
    return null;
  }

  private isLive(credential: CredentialRow, now: Date): boolean {
    return authenticates(
      nhiCredentialStatus(credential, credential.nhiIdentity, now),
    );
  }

  /** The checks every credential type shares, then the token. */
  private async issue(req: IssueRequest): Promise<NhiTokenResponse> {
    const { realm, grant, credential, ip } = req;
    try {
      const scopes = await this.authorize(req);
      return await this.sign(req, scopes);
    } catch (err) {
      if (!(err instanceof NhiTokenDenied)) throw err;
      this.recordDenied(realm, grant, credential, err.reason, ip, req.clientId);
      throw err.error;
    }
  }

  /** Every check; the scopes the token gets. Throws NhiTokenDenied. */
  private async authorize(req: IssueRequest): Promise<string[]> {
    const { realm, grant, credential, ip } = req;
    const identity = credential.nhiIdentity;
    const now = new Date();
    const invalid =
      grant === 'client_credentials'
        ? new OAuthTokenError(
            'invalid_client',
            'Client authentication failed',
            HttpStatus.UNAUTHORIZED,
          )
        : new OAuthTokenError(
            'invalid_grant',
            grant === 'api_key'
              ? 'Invalid or expired API key'
              : 'The assertion was rejected',
          );

    const status = nhiCredentialStatus(credential, identity, now);
    if (!authenticates(status)) {
      throw new NhiTokenDenied(
        status === 'identity_inactive' ? status : `credential_${status}`,
        invalid,
      );
    }

    const policy = await this.prisma.nhiCredentialPolicy.findFirst({
      where: {
        realmId: realm.id,
        enabled: true,
        credentialType: credential.credentialType,
      },
      orderBy: { priority: 'asc' },
    });
    const refuse = (reason: string, description: string) =>
      new NhiTokenDenied(
        reason,
        new OAuthTokenError(
          grant === 'client_credentials'
            ? 'unauthorized_client'
            : 'invalid_grant',
          description,
        ),
      );

    if (policy?.requireCertificate) {
      throw refuse(
        'certificate_required',
        'The credential policy requires certificate authentication',
      );
    }
    if (policy && policy.maxCredentialAgeDays > 0) {
      const maxAge = policy.maxCredentialAgeDays * 86_400_000;
      if (now.getTime() - credential.createdAt.getTime() > maxAge) {
        throw refuse(
          'credential_too_old',
          'The credential is older than the credential policy allows; rotate it',
        );
      }
    }
    // With requireIpRestriction and no ranges nothing is allowed: an empty
    // list must not turn the restriction off.
    if (
      (policy?.requireIpRestriction || credential.allowedIpRanges.length > 0) &&
      !ipInRanges(ip, credential.allowedIpRanges)
    ) {
      throw refuse(
        'ip_not_allowed',
        'The client IP address is not allowed to use this credential',
      );
    }

    const scopes = this.grantedScopes(identity.permissionScopes, req.scope);

    const replay = await req.lastCheck?.();
    if (replay) throw new NhiTokenDenied(replay, invalid);

    if (policy) await this.checkLimits(policy, credential.nhiIdentityId, now);
    return scopes;
  }

  /**
   * The request's scope may narrow the identity's permissionScopes, never
   * widen them (RFC 6749 §3.3). Without one, the token gets all of them.
   */
  private grantedScopes(allowed: string[], requested?: string): string[] {
    if (requested === undefined) return allowed;
    const scopes = [...new Set(requested.split(' ').filter(Boolean))];
    const extra = scopes.filter((s) => !allowed.includes(s));
    if (extra.length > 0) {
      throw new NhiTokenDenied(
        'invalid_scope',
        new OAuthTokenError(
          'invalid_scope',
          `The identity is not granted: ${extra.join(' ')}`,
        ),
      );
    }
    return scopes;
  }

  /**
   * The policy's rate limit and quotas, per identity, in fixed UTC windows
   * (minute, day, month), counted in Redis when it is configured and in
   * memory otherwise, like service-account API keys. A use counts against
   * every limit. Exceeding one is invalid_grant with HTTP 429.
   */
  private async checkLimits(
    policy: NhiCredentialPolicy,
    nhiIdentityId: string,
    now: Date,
  ): Promise<void> {
    const stamp = now.toISOString();
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth();
    const d = now.getUTCDate();
    const limits = [
      {
        max: policy.rateLimitPerMinute,
        reason: 'rate_limited',
        label: 'Rate limit',
        window: stamp.slice(0, 16),
        endsAt: Date.UTC(y, m, d, now.getUTCHours(), now.getUTCMinutes() + 1),
      },
      {
        max: policy.maxRequestsPerDay,
        reason: 'daily_quota_exceeded',
        label: 'Daily quota',
        reset: 'daily',
        window: stamp.slice(0, 10),
        endsAt: Date.UTC(y, m, d + 1),
      },
      {
        max: policy.maxRequestsPerMonth,
        reason: 'monthly_quota_exceeded',
        label: 'Monthly quota',
        reset: 'monthly',
        window: stamp.slice(0, 7),
        endsAt: Date.UTC(y, m + 1, 1),
      },
    ];
    for (const limit of limits) {
      if (limit.max == null || limit.max <= 0) continue;
      const secondsLeft = Math.max(
        1,
        Math.ceil((limit.endsAt - now.getTime()) / 1000),
      );
      const count = await this.countUse(
        `nhi:${limit.reason}:${nhiIdentityId}:${limit.window}`,
        secondsLeft,
      );
      if (count > limit.max) {
        const error = new OAuthTokenError(
          'invalid_grant',
          `${limit.label} exceeded (${limit.max} requests)`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
        if (limit.reset) {
          error.headers = {
            'X-RateLimit-Limit': String(limit.max),
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': limit.reset,
          };
        } else {
          error.retryAfterSeconds = secondsLeft;
          error.headers = {
            'X-RateLimit-Limit': String(limit.max),
            'X-RateLimit-Remaining': '0',
          };
        }
        throw new NhiTokenDenied(limit.reason, error);
      }
    }
  }

  private async countUse(key: string, ttlSeconds: number): Promise<number> {
    if (this.redis.isAvailable()) {
      try {
        return await this.redis.incr(key, ttlSeconds);
      } catch {
        // Count in memory until Redis is back.
      }
    }
    const now = Date.now();
    if (this.localCounters.size >= 10_000) {
      for (const [k, v] of this.localCounters) {
        if (v.expiresAt <= now) this.localCounters.delete(k);
      }
    }
    const entry = this.localCounters.get(key);
    if (!entry || entry.expiresAt <= now) {
      this.localCounters.set(key, {
        count: 1,
        expiresAt: now + ttlSeconds * 1000,
      });
      return 1;
    }
    return ++entry.count;
  }

  private async sign(
    req: IssueRequest,
    scopes: string[],
  ): Promise<NhiTokenResponse> {
    const { realm, grant, credential, ip } = req;
    const expiresIn = credential.expiresAt
      ? Math.min(
          realm.accessTokenLifespan,
          Math.floor((credential.expiresAt.getTime() - Date.now()) / 1000),
        )
      : realm.accessTokenLifespan;
    if (expiresIn <= 0) {
      // Expired between the check and now.
      throw new NhiTokenDenied(
        'credential_expired',
        new OAuthTokenError('invalid_grant', 'The credential has expired'),
      );
    }
    const signingKey = await this.lookups.activeSigningKey(realm.id);
    if (!signingKey) throw new Error('No active signing key found for realm');

    const subject = nhiSubject(credential.nhiIdentityId);
    const clientId = req.clientId ?? subject;
    const grantedScope = scopes.join(' ');
    const accessToken = await this.jwk.signJwt(
      {
        iss: this.issuer(realm),
        sub: subject,
        aud: clientId,
        azp: clientId,
        client_id: clientId,
        typ: ACCESS_TOKEN_TYP,
        ...(grantedScope ? { scope: grantedScope } : {}),
        [NHI_CREDENTIAL_CLAIM]: credential.id,
      },
      signingKey.privateKey,
      signingKey.kid,
      expiresIn,
    );

    this.recordGranted(realm, grant, credential, ip, req.clientId);
    this.metrics.authTokenIssuedTotal.inc({
      realm: realm.name,
      grant_type: `nhi_${grant}`,
    });
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: expiresIn,
      ...(grantedScope ? { scope: grantedScope } : {}),
    };
  }

  private issuer(realm: Realm): string {
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    return `${baseUrl}/realms/${realm.name}`;
  }

  // ── Records (never block or fail the response) ─────────────────────────────

  private recordGranted(
    realm: Realm,
    grant: GrantName,
    credential: CredentialRow,
    ip: string | undefined,
    clientId: string | undefined,
  ): void {
    const now = new Date();
    const warn = (what: string) => (err: Error) =>
      this.logger.warn(`Could not record ${what}: ${err.message}`);
    void this.prisma.nhiCredential
      .update({
        where: { id: credential.id, realmId: realm.id },
        data: { lastUsedAt: now, requestCount: { increment: 1 } },
        select: { id: true },
      })
      .catch(warn(`the use of NHI credential ${credential.id}`));
    this.recordUsage(credential.nhiIdentityId, true, now);
    void this.audit.recordAudit({
      realmId: realm.id,
      nhiIdentityId: credential.nhiIdentityId,
      action: 'ACCESS_GRANTED',
      credentialId: credential.id,
      ipAddress: ip,
      details: this.details(grant, credential, clientId),
    });
    void this.events.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.CLIENT_LOGIN,
      clientId: clientId ?? nhiSubject(credential.nhiIdentityId),
      ipAddress: ip,
      details: {
        ...this.details(grant, credential, clientId),
        nhi_identity_id: credential.nhiIdentityId,
        nhi_identity_name: credential.nhiIdentity.name,
      },
    });
  }

  private recordDenied(
    realm: Realm,
    grant: GrantName,
    credential: CredentialRow,
    reason: string,
    ip: string | undefined,
    clientId?: string,
  ): void {
    this.recordUsage(credential.nhiIdentityId, false, new Date());
    void this.audit.recordAudit({
      realmId: realm.id,
      nhiIdentityId: credential.nhiIdentityId,
      action: 'ACCESS_DENIED',
      credentialId: credential.id,
      success: false,
      errorCode: reason,
      ipAddress: ip,
      details: this.details(grant, credential, clientId),
    });
    this.recordEvent(
      realm,
      grant,
      credential.nhiIdentityId,
      reason,
      ip,
      clientId,
      credential.id,
    );
  }

  /** A CLIENT_LOGIN_ERROR event. */
  private recordEvent(
    realm: Realm,
    grant: GrantName,
    nhiIdentityId: string | null,
    reason: string,
    ip: string | undefined,
    clientId?: string,
    credentialId?: string,
  ): void {
    void this.events.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.CLIENT_LOGIN_ERROR,
      clientId:
        clientId ?? (nhiIdentityId ? nhiSubject(nhiIdentityId) : undefined),
      ipAddress: ip,
      error: reason,
      details: {
        grant_type: GRANT_TYPE_OF[grant],
        ...(nhiIdentityId ? { nhi_identity_id: nhiIdentityId } : {}),
        ...(credentialId ? { nhi_credential_id: credentialId } : {}),
      },
    });
  }

  private details(
    grant: GrantName,
    credential: CredentialRow,
    clientId: string | undefined,
  ): Record<string, unknown> {
    return {
      grant_type: GRANT_TYPE_OF[grant],
      credential_type: credential.credentialType,
      nhi_credential_id: credential.id,
      ...(clientId ? { client_id: clientId } : {}),
    };
  }

  private recordUsage(nhiIdentityId: string, success: boolean, at: Date): void {
    const counts = success
      ? { successCount: 1, lastSuccessfulAt: at }
      : { errorCount: 1, lastFailedAt: at };
    void this.prisma.nhiUsageStats
      .upsert({
        where: { nhiIdentityId },
        create: {
          nhiIdentityId,
          totalRequests: 1,
          lastActiveAt: at,
          ...counts,
        },
        update: {
          totalRequests: { increment: 1 },
          lastActiveAt: at,
          ...(success
            ? { successCount: { increment: 1 }, lastSuccessfulAt: at }
            : { errorCount: { increment: 1 }, lastFailedAt: at }),
        },
        select: { id: true },
      })
      .catch((err: Error) =>
        this.logger.warn(
          `Could not record the usage of NHI identity ${nhiIdentityId}: ${err.message}`,
        ),
      );
  }
}
