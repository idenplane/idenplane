import { decodeProtectedHeader, type JWTPayload } from 'jose';
import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import { loadUserGrants } from '../auth/user-grants.js';
import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ForbiddenException,
  Logger,
  Optional,
} from '@nestjs/common';
import type { ProtocolMapper, Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { revokeRefreshToken } from '../sessions/revoke-refresh-token.js';
import { JwkService } from '../crypto/jwk.service.js';
import { ScopesService } from '../scopes/scopes.service.js';
import { scopeClaim, splitScopes } from '../scopes/scope-names.js';
import {
  ACR_AMR_MAPPER_TYPE,
  ProtocolMapperExecutor,
  hasGroupMembershipMapper,
  hasOrganizationMapper,
  mapperAppliesTo,
  withoutReservedClaims,
} from '../scopes/protocol-mapper.executor.js';
import { resolveUserClaims } from '../scopes/claims.resolver.js';
import { GROUP_MEMBERSHIP_MAPPER_TYPE } from '../scopes/group-membership-claim.js';
import { CustomAttributesService } from '../custom-attributes/custom-attributes.service.js';
import { TokenBlacklistService } from './token-blacklist.service.js';
import {
  BackchannelLogoutService,
  LOGOUT_TOKEN_TYPE,
} from './backchannel-logout.service.js';
import {
  EventsService,
  type RecordLoginEventParams,
} from '../events/events.service.js';
import { LoginEventType } from '../events/event-types.js';
import { redactUrl } from '../common/logging/redact-url.js';
import { matchesRedirectUri } from '../common/redirect-uri.utils.js';
import {
  assertCertificateBinding,
  X5T_S256,
  type PresentedCertificateInput,
} from '../mtls/certificate-binding.js';
import {
  CERTIFICATE_BINDING_CLAIMS,
  ClientCertificateResolverRegistry,
} from '../client-auth/client-certificate-resolver.js';
import { isAccessTokenPayload } from './access-token-type.js';
import {
  NHI_CREDENTIAL_CLAIM,
  nhiIdentityIdOfSubject,
} from '../nhi/nhi-token-grants.js';
import {
  authenticates,
  nhiCredentialStatus,
} from '../nhi/nhi-credential-status.js';
import { serviceAccountIdOfSubject } from '../service-accounts/api-key-access.js';
import { DpopService, type DpopRequest } from '../dpop/dpop.service.js';
import {
  CNF_JKT,
  DPOP_TOKEN_TYPE,
  DpopProofError,
  boundDpopThumbprint,
} from '../dpop/dpop-proof.js';
import { OAuthTokenError } from '../auth/oauth-token-error.js';
import { DpopTokenError } from '../dpop/dpop-binding.js';

/** How a resource request presented its access token (RFC 9449 §7). */
export interface ResourceTokenPresentation extends DpopRequest {
  scheme: 'Bearer' | 'DPoP';
}

type LogoutContext = Pick<
  RecordLoginEventParams,
  'clientId' | 'userId' | 'ipAddress'
>;

@Injectable()
export class TokensService {
  private readonly logger = new Logger(TokensService.name);

  constructor(
    private readonly lookups: CachedLookupsService,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly jwkService: JwkService,
    private readonly scopesService: ScopesService,
    private readonly blacklist: TokenBlacklistService,
    private readonly backchannelLogout: BackchannelLogoutService,
    private readonly eventsService: EventsService,
    private readonly customAttributesService: CustomAttributesService,
    private readonly certificateResolvers: ClientCertificateResolverRegistry,
    private readonly protocolMapperExecutor: ProtocolMapperExecutor,
    @Optional() private readonly dpop?: DpopService,
  ) {}

  async introspect(
    realm: Realm,
    token: string,
  ): Promise<JWTPayload & { active: boolean; scope?: string }> {
    try {
      // The published key the token names (a rotation leaves the old one published).
      const signingKey = await this.lookups.verificationKey(realm.id, token);

      // No published key for it: not one of this realm's JWTs (a refresh
      // token is opaque), or one whose key was retired. The refresh token
      // lookup in the catch below answers for both.
      if (!signingKey) throw new Error('no published key for this token');

      // cert-binding: exempt: introspection reports cnf (RFC 8705 §3.2); the resource server enforces it
      const payload = await this.jwkService.verifyJwt(
        token,
        signingKey.publicKey,
        signingKey.algorithm,
      );

      // Only an access token introspects as active: an ID token or a logout
      // token carries the same signature but is not a credential.
      if (!isAccessTokenPayload(payload)) {
        return { active: false };
      }

      // Check token blacklist
      const jti = payload['jti'];
      if (jti && (await this.blacklist.isBlacklisted(jti))) {
        return { active: false };
      }

      // Check session validity (logout deletes sessions).
      // client_credentials tokens have no session — skip the check when sid
      // is absent so that service-account tokens do not introspect as inactive.
      const sid = payload['sid'] as string | undefined;
      if (sid && !(await this.lookups.sessionExists(sid))) {
        return { active: false };
      }

      // Look up the user identified by `sub` so we can include their current
      // username in the response.  RFC 7662 §2.2 recommends including
      // `username` when the resource server needs it, and many clients rely
      // on it being present even when the claim is not embedded in the JWT.
      const sub = payload.sub;
      let username: string | undefined;
      // What the mappers that go to introspection add for a user's token.
      let mapperClaims: Record<string, unknown> = {};
      const active = true;
      // azp (authorized party) identifies the client the token was issued to.
      // RFC 7662 / OIDC clients rely on it (and client_id) to verify audience.
      const azp = payload['azp'] as string | undefined;
      const client = azp ? await this.lookups.client(realm.id, azp) : null;

      const nhiIdentityId = nhiIdentityIdOfSubject(sub);
      const serviceAccountId = serviceAccountIdOfSubject(sub);
      if (nhiIdentityId) {
        // A token an NHI identity got with an API_KEY, JWT or OAUTH
        // credential: active while that credential (nhi_cid) still
        // authenticates, and for OAUTH while its client is enabled.
        if (
          azp !== sub &&
          (!client?.enabled || client.nhiIdentityId !== nhiIdentityId)
        ) {
          return { active: false };
        }
        const credentialLive = await this.nhiCredentialActive(
          realm.id,
          nhiIdentityId,
          payload[NHI_CREDENTIAL_CLAIM],
        );
        if (!credentialLive) return { active: false };
      } else if (serviceAccountId) {
        // A token a service account got for one of its API keys: active
        // while that key (api_key_id) is not revoked or expired and its
        // service account is enabled.
        if (
          azp !== sub ||
          !(await this.apiKeyActive(
            realm.id,
            serviceAccountId,
            payload['api_key_id'],
          ))
        ) {
          return { active: false };
        }
      } else if (client?.nhiIdentityId) {
        // A token of an NHI-backed client (RFC 8705 NHI binding). Its subject
        // is the client, never a user, so no user is looked up. It is active
        // while the client is enabled and its certificate binding still
        // holds: the realm allows certificate authentication, the identity
        // is active and the bound credential is active or in its rotation
        // grace period. With no resolver to ask, it is not active.
        if (!client.enabled || client.id !== sub) return { active: false };
        const cnf = payload['cnf'] as Record<string, unknown> | undefined;
        const x5t = cnf?.[X5T_S256];
        const bound = await this.certificateResolvers.bindingActive({
          realm,
          client,
          x5tS256: typeof x5t === 'string' ? x5t : null,
          claims: Object.fromEntries(
            CERTIFICATE_BINDING_CLAIMS.map((name) => [name, payload[name]]),
          ),
        });
        if (bound !== true) return { active: false };
      } else if (sub) {
        const user = await this.lookups.userProfile(sub);
        if (user) {
          if (!user.enabled) return { active: false };
          username = user.username;
          mapperClaims = await this.introspectionMapperClaims(
            realm,
            user.id,
            payload,
          );
        } else if (!client || client.id !== sub || !client.enabled) {
          // A client_credentials token of a client without a service account
          // has the client as its subject. It is active while that client
          // exists and is enabled; a deleted user's token is not.
          return { active: false };
        }
      }

      return {
        // First, so none of them replaces a member below. Typed as nothing:
        // the claim's name is configured, and callers read only the
        // members below.
        ...(mapperClaims as object),
        active,
        sub: payload.sub,
        iss: payload.iss,
        aud: payload.aud,
        exp: payload.exp,
        iat: payload.iat,
        ...scopeClaim(payload['scope']),
        azp,
        client_id: azp,
        username,
        preferred_username: payload['preferred_username'],
        email: payload['email'],
        realm_access: payload['realm_access'],
        resource_access: payload['resource_access'],
        // RFC 8705 §3.2 and RFC 9449 §6.2: the resource server checks the
        // binding itself. Absent (undefined, left out of the JSON) for an
        // unbound token.
        cnf: payload['cnf'] as Record<string, unknown> | undefined,
        // RFC 7662 §2.2, RFC 9449 §6.2: how the token must be presented.
        token_type:
          boundDpopThumbprint(payload) !== null
            ? DPOP_TOKEN_TYPE
            : ('Bearer' as const),
      };
    } catch {
      // Not a verifiable JWT (access/id token). Treat it as an opaque refresh
      // token so introspection (RFC 7662) also covers refresh tokens — a valid
      // refresh token must report active:true, not false.
      return this.introspectRefreshToken(realm, token);
    }
  }

  /**
   * Whether the service-account API key a token names still works: it
   * exists for that service account in this realm, is not revoked or
   * expired, and the service account is enabled. A token without the claim
   * is not active.
   */
  private async apiKeyActive(
    realmId: string,
    serviceAccountId: string,
    apiKeyId: unknown,
  ): Promise<boolean> {
    if (typeof apiKeyId !== 'string') return false;
    const key = await this.prisma.apiKey.findFirst({
      where: {
        id: apiKeyId,
        serviceAccountId,
        serviceAccount: { realmId },
      },
      select: {
        revoked: true,
        expiresAt: true,
        serviceAccount: { select: { enabled: true } },
      },
    });
    return (
      !!key &&
      !key.revoked &&
      (!key.expiresAt || key.expiresAt.getTime() > Date.now()) &&
      key.serviceAccount.enabled
    );
  }

  /**
   * Whether the NHI credential a token names still authenticates: its
   * computed status is active (or in its rotation grace period) and its
   * identity is enabled and ACTIVE. A token without the claim is not active.
   */
  private async nhiCredentialActive(
    realmId: string,
    nhiIdentityId: string,
    credentialId: unknown,
  ): Promise<boolean> {
    if (typeof credentialId !== 'string') return false;
    const credential = await this.prisma.nhiCredential.findFirst({
      where: { id: credentialId, realmId, nhiIdentityId },
      select: {
        enabled: true,
        revoked: true,
        expiresAt: true,
        certNotBefore: true,
        certNotAfter: true,
        supersededById: true,
        rotationGraceUntil: true,
        nhiIdentity: { select: { enabled: true, lifecycleStatus: true } },
      },
    });
    if (!credential) return false;
    return authenticates(
      nhiCredentialStatus(credential, credential.nhiIdentity),
    );
  }

  private async introspectRefreshToken(realm: Realm, token: string) {
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.crypto.sha256(token) },
      include: { session: { include: { user: true } } },
    });

    const now = new Date();
    if (
      !stored ||
      stored.revoked ||
      stored.expiresAt < now ||
      // The session has ended even if the clean-up has not deleted it yet.
      (stored.session && stored.session.expiresAt < now)
    ) {
      return { active: false };
    }

    const user = stored.session?.user;
    if (!user || !user.enabled || user.realmId !== realm.id) {
      return { active: false };
    }

    return {
      active: true,
      token_type: 'refresh_token',
      sub: user.id,
      username: user.username,
      preferred_username: user.username,
      // azp/client_id let the controller's ownership check confirm the caller
      // is the client the token was issued to.
      azp: stored.clientId ?? undefined,
      client_id: stored.clientId ?? undefined,
      ...scopeClaim(stored.scope),
      exp: Math.floor(stored.expiresAt.getTime() / 1000),
      iat: Math.floor(stored.createdAt.getTime() / 1000),
      // A public client's refresh token bound to its certificate (RFC 8705
      // §4) or its DPoP key (RFC 9449 §5).
      ...(stored.cnfX5tS256 || stored.cnfJkt
        ? {
            cnf: {
              ...(stored.cnfX5tS256 ? { [X5T_S256]: stored.cnfX5tS256 } : {}),
              ...(stored.cnfJkt ? { [CNF_JKT]: stored.cnfJkt } : {}),
            },
          }
        : {}),
    };
  }

  /**
   * Verify that the given token was issued to `callerClientId`.
   *
   * For refresh tokens the ownership check is done against the stored record's
   * clientId column.  For access tokens (JWTs) the azp / aud claim is used.
   * Throws ForbiddenException when the token belongs to a different client so
   * that a public client cannot revoke another client's tokens.
   */
  async assertTokenBelongsToClient(
    realm: Realm,
    token: string,
    callerClientId: string,
    tokenTypeHint?: string,
  ): Promise<void> {
    // --- Refresh token check ---
    if (tokenTypeHint === 'refresh_token' || !tokenTypeHint) {
      const tokenHash = this.crypto.sha256(token);
      const storedToken = await this.prisma.refreshToken.findUnique({
        where: { tokenHash },
        select: { clientId: true },
      });

      if (storedToken) {
        if (storedToken.clientId && storedToken.clientId !== callerClientId) {
          throw new ForbiddenException({
            error: 'access_denied',
            error_description: 'The token was not issued to this client.',
          });
        }
        // Token belongs to caller (or has no stored clientId) — allow.
        return;
      }
    }

    // --- Access token (JWT) check ---
    if (tokenTypeHint === 'access_token' || !tokenTypeHint) {
      try {
        const signingKey = await this.lookups.verificationKey(realm.id, token);
        if (signingKey) {
          // cert-binding: exempt: revocation ownership check, the token is not used for access
          const payload = await this.jwkService.verifyJwt(
            token,
            signingKey.publicKey,
            signingKey.algorithm,
          );
          const p = payload as Record<string, unknown>;
          const azp = p['azp'] as string | undefined;
          const aud = p['aud'];
          const audiences: string[] = azp
            ? [azp]
            : Array.isArray(aud)
              ? (aud as string[])
              : aud
                ? [aud as string]
                : [];

          if (audiences.length > 0 && !audiences.includes(callerClientId)) {
            throw new ForbiddenException({
              error: 'access_denied',
              error_description: 'The token was not issued to this client.',
            });
          }
        }
      } catch (err) {
        if (err instanceof ForbiddenException) throw err;
        // Expired/invalid JWT — nothing to revoke, fall through silently.
      }
    }
  }

  async revoke(realm: Realm, token: string, tokenTypeHint?: string) {
    if (tokenTypeHint === 'refresh_token' || !tokenTypeHint) {
      const tokenHash = this.crypto.sha256(token);
      const storedToken = await this.prisma.refreshToken.findUnique({
        where: { tokenHash },
      });

      if (storedToken) {
        await revokeRefreshToken(this.prisma, storedToken);
        return;
      }
    }

    // For access tokens (JWTs), blacklist them by jti
    if (tokenTypeHint === 'access_token' || !tokenTypeHint) {
      try {
        const signingKey = await this.lookups.verificationKey(realm.id, token);
        if (signingKey) {
          // cert-binding: exempt: revocation reads jti to blacklist the token, it grants no access
          const payload = await this.jwkService.verifyJwt(
            token,
            signingKey.publicKey,
            signingKey.algorithm,
          );
          const jti = payload['jti'];
          const exp = payload.exp;
          if (jti && exp) {
            await this.blacklist.blacklistToken(jti, exp);
          }
        }
      } catch {
        // Token is already invalid/expired, nothing to blacklist
      }
    }
  }

  async logout(
    realm: Realm,
    ip?: string,
    refreshToken?: string,
    requestedClientId?: string,
  ) {
    if (!refreshToken) {
      // No refresh token provided — nothing to revoke, return gracefully
      return;
    }

    const tokenHash = this.crypto.sha256(refreshToken);
    const storedToken = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { session: true },
    });

    if (!storedToken) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    await this.endSession(realm, storedToken.sessionId, {
      userId: storedToken.session.userId,
      ipAddress: ip,
      clientId:
        storedToken.clientId ??
        storedToken.session.clientId ??
        logoutField(requestedClientId),
    });
  }

  private async verifyLogoutHint(realm: Realm, token: string) {
    const key = await this.lookups.verificationKey(realm.id, token);
    if (!key) return;
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    // cert-binding: exempt: verifies an ID token solely for RP-initiated logout
    const payload = await this.jwkService.verifyLogoutHint(
      token,
      key.publicKey,
      key.algorithm,
      [
        `${baseUrl}/realms/${realm.name}`,
        // Older installations could add a slash to an already suffixed URL.
        `${baseUrl}//realms/${realm.name}`,
      ],
    );
    if (payload['typ'] === 'ID') return payload;
  }

  async logoutByIdToken(
    realm: Realm,
    ip?: string,
    idTokenHint?: string,
    options: { clientId?: string; rejectedRedirectUri?: string } = {},
  ) {
    let payload: JWTPayload | undefined;
    if (idTokenHint) {
      // cert-binding: exempt: the ID token identifies a session to end
      const hint = this.verifyLogoutHint(realm, idTokenHint);
      payload = await hint.catch(() => undefined);
      if (!payload) {
        this.logger.warn('logoutByIdToken failed: invalid ID token hint');
      }
    }

    const sid = payload?.['sid'] as string | undefined;
    const aud = payload?.aud;
    const context = {
      userId: payload?.sub,
      ipAddress: ip,
      clientId:
        logoutField(options.clientId) ||
        logoutField(Array.isArray(aud) ? aud[0] : aud) ||
        logoutField(payload?.['azp']),
    };

    // A redirect can be refused even when there is no session to end.
    if (options.rejectedRedirectUri) {
      const uri = rejectedLogoutUri(options.rejectedRedirectUri);
      this.logger.warn(
        `Rejected post_logout_redirect_uri=${JSON.stringify(uri)} for client_id=${JSON.stringify(context.clientId ?? 'unknown')} in realm ${realm.name}`,
      );
      await this.eventsService
        .recordLoginEvent({
          realmId: realm.id,
          type: LoginEventType.LOGOUT_ERROR,
          ...context,
          sessionId: sid,
          error: 'invalid_post_logout_redirect_uri',
          details: { post_logout_redirect_uri: uri },
        })
        .catch(() => this.logger.warn('Failed to record LOGOUT_ERROR'));
    }

    try {
      await this.endTokenSessions(realm, sid, context);
    } catch (err) {
      // Session teardown is best-effort.
      this.logger.warn(
        `logoutByIdToken failed: ${(err as Error)?.message ?? 'Unknown error'}`,
      );
    }
  }

  /** Validate the redirect URI against the resolved client's registrations. */
  async validatePostLogoutRedirectUri(
    realm: Realm,
    postLogoutRedirectUri: string,
    idTokenHint?: string,
    requestedClientId?: string,
  ): Promise<void> {
    let payload: Record<string, unknown> | undefined;
    if (idTokenHint) {
      try {
        // cert-binding: exempt: the ID token identifies the redirect URI registrations
        payload = await this.verifyLogoutHint(realm, idTokenHint);
      } catch {
        // An unverifiable hint leaves client_id as the source of client context.
      }
    }

    let clientId = requestedClientId;
    if (payload) {
      const audience = payload['aud'];
      const tokenClientId: unknown =
        payload['azp'] ??
        (Array.isArray(audience) ? (audience as unknown[])[0] : audience);
      if (
        typeof tokenClientId !== 'string' ||
        !tokenClientId ||
        (requestedClientId !== undefined && requestedClientId !== tokenClientId)
      ) {
        throw new BadRequestException('Invalid logout request');
      }
      clientId = tokenClientId;
    }

    if (!clientId) {
      throw new BadRequestException(
        'id_token_hint or client_id is required when post_logout_redirect_uri is specified',
      );
    }
    if (typeof clientId !== 'string') {
      throw new BadRequestException('Invalid logout request');
    }

    const client = await this.prisma.client.findUnique({
      where: { realmId_clientId: { realmId: realm.id, clientId } },
      select: {
        enabled: true,
        redirectUris: true,
        postLogoutRedirectUris: true,
        allowInsecureWildcardRedirectUris: true,
      },
    });

    if (!client?.enabled) {
      throw new BadRequestException('Invalid logout request');
    }

    // OIDC RP-Initiated Logout: validate against the client's dedicated
    // post_logout_redirect_uris. Fall back to redirectUris for clients that
    // predate the field so existing integrations keep working.
    const allowed =
      client.postLogoutRedirectUris.length > 0
        ? client.postLogoutRedirectUris
        : client.redirectUris;

    if (
      !matchesRedirectUri(postLogoutRedirectUri, allowed, {
        allowWildcard: client.allowInsecureWildcardRedirectUris,
      })
    ) {
      throw new BadRequestException(
        'post_logout_redirect_uri is not valid for this client',
      );
    }
  }

  /** A hint or back-channel token can identify a session or just a user. */
  private async endTokenSessions(
    realm: Realm,
    sid: string | undefined,
    context: LogoutContext,
  ) {
    if (sid) return this.endSession(realm, sid, context);
    if (!context.userId) return;

    // A token naming only the user leaves offline sessions in place
    // (Back-Channel Logout 1.0 §2.7).
    const sessions = await this.prisma.session.findMany({
      where: onlineSessionsOf(realm, context.userId),
      select: { id: true },
    });
    await Promise.all(
      sessions.map((session) => this.endSession(realm, session.id, context)),
    );
  }

  private async endSession(
    realm: Realm,
    sessionId: string,
    context: LogoutContext,
  ) {
    // The clients to tell, read while the session's refresh tokens (which
    // name them) still exist.
    const ended = await this.backchannelLogout.endedSessions([sessionId]);

    // Revoke the session's normal refresh tokens. Deleting the session below
    // deletes the rest with it: signing out of a session ends it, an offline
    // session included when it is the one named (its own ID token or refresh
    // token). The user's other sessions, offline ones included, are untouched.
    await this.prisma.refreshToken.updateMany({
      where: { sessionId, isOffline: false },
      data: { revoked: true },
    });

    // Record logout event before deleting session
    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.LOGOUT,
      ...context,
      sessionId,
    });

    // Delete the session. It may already be deleted, by whatever ended it
    // first, which has told its clients.
    const deleted = await this.prisma.session
      .delete({
        where: { id: sessionId },
      })
      .then(
        () => true,
        () => false,
      );

    // Back-channel logout to the clients this session was used with, now
    // that it is gone.
    if (deleted) this.backchannelLogout.notifySessionsEnded(realm, ended);
  }

  /**
   * Invalidate the browser SSO (login) session behind an IDENPLANE_SESSION
   * cookie. RP-initiated logout must call this so a still-valid cookie cannot
   * be replayed to silently re-authenticate at /authorize after sign-out.
   */
  async invalidateLoginSession(sessionToken: string): Promise<void> {
    const tokenHash = this.crypto.sha256(sessionToken);
    await this.prisma.loginSession
      .delete({ where: { tokenHash } })
      .catch(() => {
        // Login session may already be absent/expired — nothing to do.
      });
  }

  /**
   * RFC 9449 §7.1 at a resource endpoint: a token sent with the DPoP scheme
   * must be DPoP-bound, and the request's proof must be valid for this
   * endpoint and token (`ath`) and signed with the key the token is bound
   * to. True when that was checked. A bound token sent as Bearer is left to
   * assertCertificateBinding, which refuses it (§7.2).
   */
  private async verifyDpopPresentation(
    realm: Realm,
    payload: Record<string, unknown>,
    accessToken: string,
    presentation: ResourceTokenPresentation | undefined,
  ): Promise<boolean> {
    if (presentation?.scheme !== 'DPoP') return false;
    const jkt = boundDpopThumbprint(payload);
    if (jkt === null || !this.dpop) throw DpopTokenError.of('not_bound');
    let proof;
    try {
      proof = await this.dpop.verify(realm, presentation, {
        path: DpopService.protocolPath(realm, 'userinfo'),
        accessToken,
      });
    } catch (err) {
      if (err instanceof DpopProofError) throw DpopTokenError.fromProof(err);
      throw err;
    }
    if (proof.jkt !== jkt) throw DpopTokenError.of('key_mismatch');
    return true;
  }

  /**
   * UserInfo and the admin API both need the signed access-token claims and
   * the current user. Stop before applying UserInfo mappers: they describe
   * the user to a client and must never supply the caller's authority.
   * A resource server still checks its own issuer, audience and scopes.
   * Only UserInfo accepts the DPoP scheme and passes a presentation here.
   */
  async validateUserAccessToken(
    realm: Realm,
    accessToken: string,
    presentedCert: PresentedCertificateInput = null,
    presentation?: ResourceTokenPresentation,
  ) {
    const invalidToken = (description: string) => {
      const error = new OAuthTokenError('invalid_token', description, 401);
      error.wwwAuthenticate = `${presentation?.scheme ?? 'Bearer'} error="invalid_token", error_description="${description}"`;
      return error;
    };
    const signingKey = await this.lookups.verificationKey(
      realm.id,
      accessToken,
    );

    if (!signingKey) {
      throw invalidToken('Invalid access token');
    }

    let payload;
    try {
      // cert-binding: enforced
      payload = await this.jwkService.verifyJwt(
        accessToken,
        signingKey.publicKey,
        signingKey.algorithm,
      );
    } catch {
      throw invalidToken('Invalid access token');
    }
    // An ID token (or any other JWT the realm signs) is not an access token.
    if (!isAccessTokenPayload(payload)) {
      throw invalidToken('Invalid access token');
    }
    const dpopVerified = await this.verifyDpopPresentation(
      realm,
      payload,
      accessToken,
      presentation,
    );
    assertCertificateBinding(payload, presentedCert, { dpopVerified });

    // Check blacklist
    const jti = payload['jti'];
    if (jti && (await this.blacklist.isBlacklisted(jti))) {
      throw invalidToken('Token has been revoked');
    }

    // Check session validity (logout revokes sessions)
    const sid = payload['sid'] as string | undefined;
    if (sid && !(await this.lookups.sessionExists(sid))) {
      throw invalidToken('Session has been revoked');
    }

    const user = await this.lookups.userProfile(payload.sub as string);

    if (!user) {
      throw invalidToken('User not found');
    }
    // A session-less token (a service account's) has no session to delete
    // when its user is disabled, so the user's own state must be checked.
    if (!user.enabled) {
      throw invalidToken('User is disabled');
    }

    return { payload, user };
  }

  /**
   * OIDC UserInfo. `presentedCert` is the certificate the request presented
   * (see ClientCertificateSource), read only when the token is
   * certificate-bound: a bound token without its certificate is 401
   * `invalid_token` (RFC 8705 §3).
   */
  async userinfo(
    realm: Realm,
    accessToken: string,
    presentedCert: PresentedCertificateInput = null,
    presentation?: ResourceTokenPresentation,
  ) {
    const { payload, user } = await this.validateUserAccessToken(
      realm,
      accessToken,
      presentedCert,
      presentation,
    );
    // The token's scopes were checked when it was issued: its client's own
    // client scopes count too, so their UserInfo mappers run.
    const scopes = splitScopes(payload['scope'] as string | undefined);
    // Only a user session gets the legacy openid fallback. A service
    // account with no scopes still has a sub, but no openid mapper applies.
    const effectiveScopes =
      scopes.length === 0 && payload['sid'] ? ['openid'] : scopes;
    const allowedClaims =
      this.scopesService.getClaimsForScopes(effectiveScopes);
    const { attributeClaims, realmRoles, resourceAccess } = structuredClone(
      await this.lookups.userGrants(user.id, () =>
        loadUserGrants(this.prisma, this.customAttributesService, user.id),
      ),
    );

    const clientId = typeof payload['azp'] === 'string' ? payload['azp'] : '';
    // The protocol mappers that go to UserInfo (`userinfo.token.claim`),
    // after the standard claims as in the tokens. They never set a claim
    // only the server decides, `sub` above all.
    let mappers: ProtocolMapper[] = [];
    try {
      mappers = structuredClone(
        await this.lookups.scopeMappers(realm.id, effectiveScopes, () =>
          this.scopesService.getScopeMappers(effectiveScopes, realm.id),
        ),
      );
    } catch (err) {
      this.logger.warn(
        `Could not load the protocol mappers for client '${clientId}' in ` +
          `realm '${realm.name}'; UserInfo is answered without them ` +
          `(${err instanceof Error ? err.name : typeof err})`,
      );
    }
    const mapperClaims = this.protocolMapperExecutor.executeMappers(
      mappers,
      {
        userId: user.id,
        username: user.username ?? '',
        email: user.email ?? null,
        emailVerified: user.emailVerified ?? false,
        firstName: user.firstName ?? null,
        lastName: user.lastName ?? null,
        realmRoles,
        resourceAccess,
        // Membership as it is now, for the scopes the token was issued with.
        ...(hasOrganizationMapper(mappers)
          ? {
              organizations: await this.scopesService.organizationsForClaim(
                realm.id,
                user.id,
                effectiveScopes,
              ),
            }
          : {}),
        ...(hasGroupMembershipMapper(mappers)
          ? {
              groups: await this.scopesService.groupsForClaim(
                realm.id,
                user.id,
              ),
            }
          : {}),
      },
      {},
      'userinfo',
      { realm: realm.name, clientId },
    );

    const claims: Record<string, unknown> = {
      ...resolveUserClaims(user, allowedClaims, attributeClaims),
      ...withoutReservedClaims(mapperClaims),
    };
    // Only the verified token can supply these reserved claims. A later
    // step-up must not raise the assurance of a token issued before it.
    if (
      mappers.some(
        (m) =>
          m.mapperType === ACR_AMR_MAPPER_TYPE &&
          mapperAppliesTo(m, 'userinfo'),
      )
    ) {
      // A custom user attribute must not stand in for a missing token claim.
      delete claims['acr'];
      delete claims['amr'];
      const { acr, amr } = payload;
      if (typeof acr === 'string') claims['acr'] = acr;
      if (Array.isArray(amr) && amr.every((m) => typeof m === 'string')) {
        claims['amr'] = amr;
      }
    }
    return claims;
  }

  /**
   * The claims the protocol mappers of a user token's scopes add to its
   * introspection response (`introspection.token.claim`, on when left
   * out, as in Keycloak). Only the group membership mapper
   * adds one: the groups claim, with the user's groups as they are now.
   * Empty when there is none, or when the mappers cannot be loaded (logged).
   */
  private async introspectionMapperClaims(
    realm: Realm,
    userId: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const scopes = splitScopes(
      typeof payload['scope'] === 'string' ? payload['scope'] : undefined,
    );
    const clientId = typeof payload['azp'] === 'string' ? payload['azp'] : '';
    let mappers: ProtocolMapper[];
    try {
      mappers = structuredClone(
        await this.lookups.scopeMappers(realm.id, scopes, () =>
          this.scopesService.getScopeMappers(scopes, realm.id),
        ),
      ).filter((m) => m.mapperType === GROUP_MEMBERSHIP_MAPPER_TYPE);
    } catch (err) {
      this.logger.warn(
        `Could not load the protocol mappers for client '${clientId}' in ` +
          `realm '${realm.name}'; introspection is answered without them ` +
          `(${err instanceof Error ? err.name : typeof err})`,
      );
      return {};
    }
    if (!mappers.some((m) => mapperAppliesTo(m, 'introspection'))) return {};
    const claims = this.protocolMapperExecutor.executeMappers(
      mappers,
      {
        userId,
        username: '',
        email: null,
        emailVerified: false,
        firstName: null,
        lastName: null,
        realmRoles: [],
        resourceAccess: {},
        groups: await this.scopesService.groupsForClaim(realm.id, userId),
      },
      {},
      'introspection',
      { realm: realm.name, clientId },
    );
    return withoutReservedClaims(claims);
  }

  async handleBackchannelLogout(realm: Realm, logoutToken: string) {
    // A logout token (Back-Channel Logout 1.0 §2.4) and nothing else: its
    // explicit type, so an access or ID token signed by the same key is
    // refused before anything else is looked at.
    let typ: string | undefined;
    try {
      typ = decodeProtectedHeader(logoutToken).typ;
    } catch {
      throw new BadRequestException('Invalid logout token');
    }
    if (typ !== LOGOUT_TOKEN_TYPE) {
      throw new BadRequestException(
        `Invalid logout token: typ must be ${LOGOUT_TOKEN_TYPE}`,
      );
    }

    const signingKey = await this.lookups.verificationKey(
      realm.id,
      logoutToken,
    );

    if (!signingKey) {
      throw new UnauthorizedException('No signing key');
    }

    // cert-binding: exempt: back-channel logout token, signed by this server and never bound
    const payload = await this.jwkService.verifyJwt(
      logoutToken,
      signingKey.publicKey,
      signingKey.algorithm,
    );
    const p = payload as Record<string, unknown>;

    // Issued by this realm, to one of its clients, never with a nonce (§2.4,
    // §2.6), and with a jti that has not been seen: the clients this server
    // sends logout tokens to must not be able to replay one here.
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    if (p['iss'] !== `${baseUrl}/realms/${realm.name}`) {
      throw new BadRequestException('Invalid logout token: wrong issuer');
    }
    if ('nonce' in p) {
      throw new BadRequestException('Invalid logout token: nonce present');
    }
    const aud = Array.isArray(p['aud']) ? p['aud'] : [p['aud']];
    const audiences = aud.filter((a): a is string => typeof a === 'string');
    const audienceClient =
      audiences.length > 0
        ? await this.prisma.client.findFirst({
            where: { realmId: realm.id, clientId: { in: audiences } },
            select: { clientId: true },
          })
        : null;
    if (!audienceClient) {
      throw new BadRequestException(
        'Invalid logout token: aud is not a client of this realm',
      );
    }
    const jti = p['jti'];
    const exp = p['exp'];
    if (typeof jti !== 'string' || !jti || typeof exp !== 'number') {
      throw new BadRequestException(
        'Invalid logout token: jti and exp required',
      );
    }
    const replayKey = `backchannel-logout:${jti}`;
    if (await this.blacklist.isBlacklisted(replayKey)) {
      throw new BadRequestException('Invalid logout token: already used');
    }
    await this.blacklist.blacklistToken(replayKey, exp);

    const events = p['events'] as Record<string, unknown> | undefined;
    if (
      !events ||
      !events['http://schemas.openid.net/event/backchannel-logout']
    ) {
      throw new BadRequestException(
        'Invalid logout token: missing backchannel-logout event',
      );
    }

    const sub = p['sub'] as string | undefined;
    const sid = p['sid'] as string | undefined;

    if (!sub && !sid) {
      throw new BadRequestException('Invalid logout token: missing sub or sid');
    }

    await this.endTokenSessions(realm, sid, {
      userId: sub,
      clientId: audienceClient.clientId,
    });
  }
}

// Include line separators and lone surrogates left by the length limit.
const LOGOUT_CONTROLS = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu;

/** Only for diagnostics. Validation always compares the original values. */
function logoutField(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  return value.slice(0, 512).replace(LOGOUT_CONTROLS, '');
}

function rejectedLogoutUri(value: unknown): string {
  if (typeof value !== 'string') return '[invalid]';
  // redactUrl handles secret query parameters and invitation paths. A
  // rejected URI can also contain credentials or a fragment.
  const uri = value
    .replace(LOGOUT_CONTROLS, '')
    .trimStart()
    .replace(/^([a-z][a-z\d+.-]*:)?\/\/[^/?#]*@/i, '$1//[REDACTED]@')
    .replace(/#.*/s, '#[REDACTED]');
  return logoutField(redactUrl(uri)) || '[invalid]';
}

/**
 * A user's sessions in this realm that hold no offline refresh token (the
 * same test as the session cap: a session is offline when any of its tokens
 * is). Used where a logout names only the user.
 */
function onlineSessionsOf(realm: Pick<Realm, 'id'>, userId: string) {
  return {
    userId,
    user: { realmId: realm.id },
    refreshTokens: { none: { isOffline: true } },
  };
}
