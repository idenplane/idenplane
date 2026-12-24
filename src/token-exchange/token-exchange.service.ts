import {
  MCP_SCOPES,
  mcpAudience,
  mcpClientActive,
  mcpLifetime,
  mcpRealm,
  mcpServerActive,
  remoteEnabled,
  MCP_REGISTRATIONS,
} from '../mcp/mcp-config.js';
import { HttpStatus, Injectable } from '@nestjs/common';
import type { Client, Realm } from '@prisma/client';
import type { JWTPayload } from 'jose';
import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { JwkService } from '../crypto/jwk.service.js';
import { ScopesService } from '../scopes/scopes.service.js';
import { InvalidScopeError, scopeClaim } from '../scopes/scope-names.js';
import { resolveUserClaims } from '../scopes/claims.resolver.js';
import { TokenBlacklistService } from '../tokens/token-blacklist.service.js';
import { isAccessTokenPayload } from '../tokens/access-token-type.js';
import { EventsService } from '../events/events.service.js';
import { LoginEventType } from '../events/event-types.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { CustomAttributesService } from '../custom-attributes/custom-attributes.service.js';
import { loadUserGrants } from '../auth/user-grants.js';
import { OAuthTokenError } from '../auth/oauth-token-error.js';
import type { TokenResponse } from '../auth/auth.service.js';
import { ACR_PASSWORD } from '../authn-core/acr.js';
import {
  API_SCOPE_REQUIRED,
  missingResourceScope,
} from '../authn-core/resource-indicators.js';
import {
  ACCESS_TOKEN_TYPE,
  actClaim,
  exchangedLifetime,
  exchangedScopes,
  hasRoleClaims,
  intersectRoles,
  rolesOfToken,
  tokenIsForClient,
} from './token-exchange.js';

import { DPOP_TOKEN_TYPE, boundDpopThumbprint } from '../dpop/dpop-proof.js';

/** Claims of the subject token that are carried over as they are. */
const CARRIED_CLAIMS = ['acr', 'amr', 'auth_time'] as const;

/**
 * Token exchange (RFC 8693), internal to a realm: a confidential client
 * exchanges an access token the realm issued, to it or for it, for an access
 * token for another client of the realm, one of its
 * `tokenExchangeAudiences`.
 *
 * The new token is for the same user and session (`sub`, `sid`), with the
 * subject token's scopes or fewer (downscoping only) and the roles the
 * subject token carried that the user still has: never more than the
 * subject token. Its `aud` is the target client, its `azp` the exchanging
 * client, and it never outlives the subject token. With an `actor_token`
 * (delegation) it carries an `act` claim naming the actor (RFC 8693 §4.1).
 * No refresh token and no ID token are issued: the client exchanges again.
 */
@Injectable()
export class TokenExchangeService {
  constructor(
    private readonly lookups: CachedLookupsService,
    private readonly prisma: PrismaService,
    private readonly jwkService: JwkService,
    private readonly scopes: ScopesService,
    private readonly blacklist: TokenBlacklistService,
    private readonly events: EventsService,
    private readonly metrics: MetricsService,
    private readonly customAttributes: CustomAttributesService,
  ) {}

  /**
   * Exchanges the request's `subject_token`. `client` is the authenticated
   * client, already checked for the grant; `cnf` is the binding claims its
   * tokens get (empty when unbound): the certificate it presented and the
   * key of the request's DPoP proof, never the subject token's binding.
   */
  async exchange(
    realm: Realm,
    client: Client,
    cnf: JWTPayload,
    body: Record<string, string>,
    ip?: string,
  ): Promise<TokenResponse> {
    try {
      return await this.issue(realm, client, cnf, body, ip);
    } catch (err) {
      if (err instanceof OAuthTokenError) {
        void this.events.recordLoginEvent({
          realmId: realm.id,
          type: LoginEventType.TOKEN_EXCHANGE_ERROR,
          clientId: client.clientId,
          ipAddress: ip,
          error: err.code,
          details: {
            ...(err.description ? { reason: err.description } : {}),
            ...(typeof body['audience'] === 'string'
              ? { audience: body['audience'] }
              : {}),
          },
        });
      }
      throw err;
    }
  }

  private async issue(
    realm: Realm,
    client: Client,
    cnf: JWTPayload,
    body: Record<string, string>,
    ip?: string,
  ): Promise<TokenResponse> {
    if (client.clientType !== 'CONFIDENTIAL') {
      throw new OAuthTokenError(
        'unauthorized_client',
        'Token exchange needs a confidential client',
      );
    }
    const permitted = client.tokenExchangeAudiences ?? [];
    if (permitted.length === 0) {
      throw new OAuthTokenError(
        'unauthorized_client',
        'The client may not exchange tokens: no audiences are allowed for it',
      );
    }

    const subjectToken = body['subject_token'];
    const subjectTokenType = body['subject_token_type'];
    if (!subjectToken || !subjectTokenType) {
      throw new OAuthTokenError(
        'invalid_request',
        'subject_token and subject_token_type are required',
      );
    }
    if (subjectTokenType !== ACCESS_TOKEN_TYPE) {
      throw new OAuthTokenError(
        'invalid_request',
        `Only access tokens are exchanged: subject_token_type must be ${ACCESS_TOKEN_TYPE}`,
      );
    }
    const requestedType = body['requested_token_type'];
    if (requestedType !== undefined && requestedType !== ACCESS_TOKEN_TYPE) {
      throw new OAuthTokenError(
        'invalid_request',
        `Only access tokens are issued: requested_token_type must be ${ACCESS_TOKEN_TYPE}`,
      );
    }
    if (body['resource'] !== undefined) {
      throw new OAuthTokenError(
        'invalid_target',
        'Name the client the token is for with audience, not resource',
      );
    }
    const actorToken = body['actor_token'];
    const actorTokenType = body['actor_token_type'];
    if ((actorToken === undefined) !== (actorTokenType === undefined)) {
      throw new OAuthTokenError(
        'invalid_request',
        'actor_token and actor_token_type go together',
      );
    }
    if (actorTokenType !== undefined && actorTokenType !== ACCESS_TOKEN_TYPE) {
      throw new OAuthTokenError(
        'invalid_request',
        `actor_token_type must be ${ACCESS_TOKEN_TYPE}`,
      );
    }

    const audience = body['audience'];
    if (!audience) {
      throw new OAuthTokenError(
        'invalid_request',
        'audience is required: the client_id of the client the token is for',
      );
    }
    if (!permitted.includes(audience)) {
      throw new OAuthTokenError(
        'invalid_target',
        `The client may not exchange tokens for '${audience}'`,
      );
    }
    const admin = realm.name === 'master' && audience === mcpAudience();
    if (admin && (!mcpRealm(realm) || !mcpServerActive(client))) {
      throw new OAuthTokenError(
        'invalid_target',
        'Only the enabled MCP server may exchange for the admin API',
      );
    }
    const target = await this.lookups.client(realm.id, audience);
    if (!target || !target.enabled || !mcpClientActive(realm, target)) {
      throw new OAuthTokenError(
        'invalid_target',
        `'${audience}' is not an enabled client of the realm`,
      );
    }

    const subject = await this.verifyRealmAccessToken(
      realm,
      subjectToken,
      'subject_token',
    );
    // A client exchanges only the tokens it was given: issued to it, or for
    // it as their audience. Anything else would let any client of the realm
    // turn a token it intercepted into one for another API.
    if (
      !tokenIsForClient(
        subject,
        client.clientId,
        remoteEnabled() ? client.resourceIdentifier : null,
      )
    ) {
      throw new OAuthTokenError(
        'invalid_request',
        'The subject_token was not issued to or for this client',
      );
    }
    const actor = actorToken
      ? await this.verifyRealmAccessToken(realm, actorToken, 'actor_token')
      : null;

    const user =
      typeof subject.sub === 'string'
        ? await this.lookups.userProfile(subject.sub)
        : null;
    if (!user || !user.enabled || user.realmId !== realm.id) {
      throw new OAuthTokenError(
        'invalid_request',
        'The subject_token is not for an active user of the realm',
      );
    }

    let granted: string[];
    try {
      granted = exchangedScopes(subject['scope'], body['scope']);
    } catch (err) {
      if (err instanceof InvalidScopeError) {
        throw new OAuthTokenError(
          'invalid_scope',
          `The subject_token does not have the scope: ${err.scopes.join(' ')}`,
        );
      }
      throw err;
    }
    if (admin) {
      // A resource indicator alone isn't consent. Require a session token
      // from a registered connector, still approved by this user.
      const azp = subject['azp'];
      const audiences = Array.isArray(subject.aud)
        ? subject.aud
        : [subject.aud];
      if (
        typeof azp !== 'string' ||
        !azp ||
        typeof subject.exp !== 'number' ||
        typeof subject['sid'] !== 'string' ||
        !audiences.includes(client.resourceIdentifier!)
      ) {
        throw new OAuthTokenError(
          'invalid_request',
          'Expected an MCP access token',
        );
      }
      granted = granted.filter((s) => MCP_SCOPES.includes(s));
      const consent = await this.prisma.userConsent.findFirst({
        where: {
          userId: user.id,
          client: {
            realmId: realm.id,
            clientId: azp,
            enabled: true,
            ...MCP_REGISTRATIONS,
          },
        },
        select: { scopes: true },
      });
      if (
        !granted.length ||
        !consent ||
        !granted.every((s) => consent.scopes.includes(s))
      ) {
        throw new OAuthTokenError(
          'invalid_scope',
          'No matching admin consent for this MCP scope',
        );
      }
    }
    if (await missingResourceScope(this.prisma, realm.id, granted, target)) {
      throw new OAuthTokenError(
        'invalid_scope',
        granted.length
          ? API_SCOPE_REQUIRED
          : 'Exchange for a resource server requires a subject token with at least one granted scope.',
      );
    }
    const allowedClaims = this.scopes.getClaimsForScopes(granted);
    const grants = await this.lookups.userGrants(user.id, () =>
      loadUserGrants(this.prisma, this.customAttributes, user.id),
    );
    // Roles only where the subject token had them, and only those the user
    // still has; an explicit narrower scope without `roles` drops them.
    const withRoles =
      !admin &&
      hasRoleClaims(subject) &&
      (body['scope'] === undefined || allowedClaims.has('realm_access'));
    const roles = withRoles
      ? intersectRoles(rolesOfToken(subject), {
          realmRoles: grants.realmRoles,
          resourceAccess: grants.resourceAccess,
        })
      : null;

    const now = Math.floor(Date.now() / 1000);
    const lifetime = exchangedLifetime(
      admin ? mcpLifetime() : realm.accessTokenLifespan,
      subject.exp,
      now,
    );
    if (lifetime <= 0) {
      throw new OAuthTokenError('invalid_request', 'The subject_token expired');
    }

    const act = actClaim(subject, actor);
    const carried: JWTPayload = {};
    for (const claim of CARRIED_CLAIMS) {
      if (subject[claim] !== undefined) carried[claim] = subject[claim];
    }
    const sid = typeof subject['sid'] === 'string' ? subject['sid'] : null;
    const scope = scopeClaim(this.scopes.toString(granted));
    // A mapped user attribute cannot supply a scope the subject lacked.
    const userClaims = admin
      ? {}
      : resolveUserClaims(user, allowedClaims, grants.attributeClaims);
    delete userClaims['scope'];
    const payload: JWTPayload = {
      ...userClaims,
      ...(roles
        ? {
            realm_access: { roles: roles.realmRoles },
            resource_access: roles.resourceAccess,
          }
        : {}),
      acr: ACR_PASSWORD,
      ...carried,
      iss: this.issuer(realm),
      sub: user.id,
      aud: audience,
      azp: client.clientId,
      ...(admin && { mcp_client_id: subject['azp'] }),
      ...scope,
      typ: 'Bearer',
      ...(sid ? { sid } : {}),
      ...(act ? { act } : {}),
      ...cnf,
    };

    // The algorithm the requesting client chose for its access tokens, or
    // the realm's default.
    const key = await this.lookups.tokenSigningKey(
      realm,
      client.accessTokenSignedResponseAlg,
      client.clientId,
    );
    if (!key) throw new Error('No active signing key found for realm');
    const accessToken = await this.jwkService.signJwt(
      payload,
      key.privateKey,
      key.kid,
      lifetime,
      undefined,
      key.algorithm,
      // Key lookup can cross a second boundary. Pin the actual deadline.
      admin ? { expiresAt: now + lifetime } : undefined,
    );

    void this.events.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.TOKEN_EXCHANGE,
      userId: user.id,
      ...(sid ? { sessionId: sid } : {}),
      clientId: client.clientId,
      ipAddress: ip,
      details: {
        audience,
        ...scope,
        ...(act ? { actor: act.sub } : {}),
      },
    });
    this.metrics.authTokenIssuedTotal.inc({
      realm: realm.name,
      grant_type: 'token_exchange',
    });

    return {
      access_token: accessToken,
      issued_token_type: ACCESS_TOKEN_TYPE,
      // DPoP-bound when the exchange request carried a proof (RFC 9449 §5).
      token_type:
        boundDpopThumbprint(cnf) !== null ? DPOP_TOKEN_TYPE : 'Bearer',
      expires_in: lifetime,
      ...scope,
    };
  }

  /**
   * An access token the realm issued and that is still good: signed with a
   * key the realm publishes, its issuer, unexpired, not revoked, and its
   * session (if any) not ended. Anything else is `invalid_request`
   * (RFC 8693 §2.2.2).
   */
  private async verifyRealmAccessToken(
    realm: Realm,
    token: string,
    name: 'subject_token' | 'actor_token',
  ): Promise<JWTPayload> {
    const invalid = (why: string) =>
      new OAuthTokenError(
        'invalid_request',
        `The ${name} ${why}`,
        HttpStatus.BAD_REQUEST,
      );
    const key = await this.lookups.verificationKey(realm.id, token);
    if (!key) throw invalid('is not an access token of this realm');
    let payload: JWTPayload;
    try {
      // cert-binding: exempt: the token is input to an exchange, not the caller's credential; the caller authenticated as a client and its new token is bound to its own certificate
      payload = await this.jwkService.verifyJwt(
        token,
        key.publicKey,
        key.algorithm,
      );
    } catch {
      throw invalid('is invalid or expired');
    }
    if (!isAccessTokenPayload(payload) || payload.iss !== this.issuer(realm)) {
      throw invalid('is not an access token of this realm');
    }
    const jti = payload.jti;
    if (jti && (await this.blacklist.isBlacklisted(jti))) {
      throw invalid('has been revoked');
    }
    const sid = payload['sid'];
    if (typeof sid === 'string' && !(await this.lookups.sessionExists(sid))) {
      throw invalid('belongs to a session that has ended');
    }
    return payload;
  }

  private issuer(realm: Realm): string {
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    return `${baseUrl}/realms/${realm.name}`;
  }
}
