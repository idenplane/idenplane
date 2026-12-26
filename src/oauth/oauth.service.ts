import { AdminPrincipalService } from '../admin-rbac/admin-principal.service.js';
import { decideAdminMfa } from '../admin-rbac/admin-access-policy.js';
import { ACR_MFA, ACR_PASSWORD, satisfiesAcr } from '../authn-core/acr.js';
import {
  MCP_READ,
  MCP_SCOPES,
  mcpClientActive,
  mcpKind,
  remoteEnabled,
} from '../mcp/mcp-config.js';
import {
  Injectable,
  BadRequestException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { randomBytes } from 'crypto';
import type { Realm, User, Client, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ScopesService } from '../scopes/scopes.service.js';
import {
  InvalidScopeError,
  isBuiltInScope,
  splitScopes,
} from '../scopes/scope-names.js';
import { accessTokenAudiences } from '../scopes/protocol-mapper.executor.js';
import {
  API_SCOPE_REQUIRED,
  INVALID_TARGET,
  missingResourceScope,
  InvalidTargetError,
  resolveResources,
  resourceValues,
} from '../authn-core/resource-indicators.js';
import { matchesRedirectUri } from '../common/redirect-uri.utils.js';
import type { AuthContext } from '../authn-core/auth-context.js';
import type { AuthorizeParams } from '../authn-core/oauth-params.js';
import { ClientAccessPolicyService } from '../authorization/client-access-policy.service.js';
import {
  PushedAuthorizationService,
  requiresPushedAuthorizationRequests,
} from './par.service.js';
import {
  authorizationResponse,
  RESPONSE_MODES,
  type AuthorizationResponse,
} from './authorization-response.js';
import { serverText } from '../theme/server-messages.js';

export type { AuthorizeParams };

/** A JWK SHA-256 thumbprint: 32 bytes, base64url without padding. */
const DPOP_JKT_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The authentication context actually *satisfied* by the flow that produced an
 * authorization code (as opposed to the `acr_values` *requested* by the client).
 * Persisted on the code so the code→token exchange can mint tokens whose
 * `acr`/`amr` claims reflect the real authentication (RFC 8176 / RFC 9068).
 */
export type SatisfiedAuthContext = AuthContext & {
  approvedScopes?: string[];
  recordRefusal?: () => Promise<void>;
  recordConsent?: (
    db: Prisma.TransactionClient,
    oauthClientId: string,
  ) => Promise<void | (() => void)>;
};

/**
 * An authorization request the authorization endpoint refuses, with the
 * OAuth error code it stands for. The authorization endpoint can redirect
 * to a verified callback. PAR returns the code as JSON (RFC 9126 §2.3).
 */
export class AuthorizationRequestError extends BadRequestException {
  constructor(
    readonly oauthError: string,
    message: string,
    readonly useCallback?: 'query' | 'requested',
  ) {
    super(message);
  }
}

@Injectable()
export class OAuthService {
  private readonly logger = new Logger(OAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly scopesService: ScopesService,
    @Optional() private readonly clientAccess?: ClientAccessPolicyService,
    @Optional() private readonly par?: PushedAuthorizationService,
    @Optional() private readonly principals?: AdminPrincipalService,
  ) {}

  /** Check the same live roles and factor policy as the admin API. */
  async mcpAccess(userId: string, acr?: string) {
    if (!this.principals || !remoteEnabled()) return 'denied';
    const principal = await this.principals.load({ userId, roles: [] });
    if (principal.kind !== 'user' || !principal.roles.length) return 'denied';
    const { required } = await this.principals.adminMfaPolicy();
    const refusal = decideAdminMfa(
      {
        required,
        enrolled: !!principal.mfaEnrolled,
        tokenMfa: satisfiesAcr(acr ?? ACR_PASSWORD, ACR_MFA),
        now: Math.floor(Date.now() / 1000),
      },
      { mfaExempt: null, recentMfa: false },
    );
    return refusal ? 'mfa' : 'allowed';
  }

  /**
   * Validate the OAuth authorization request parameters and return the client.
   * Does NOT authenticate the user — that's the login page's job.
   */
  async validateAuthRequest(
    realm: Realm,
    params: AuthorizeParams,
  ): Promise<Client> {
    if (params.response_type !== 'code') {
      throw new AuthorizationRequestError(
        'unsupported_response_type',
        'Only response_type=code is supported',
      );
    }

    const client = await this.validateClientRedirect(
      realm,
      params.client_id,
      params.redirect_uri,
    );

    if (!client.grantTypes.includes('authorization_code')) {
      throw new AuthorizationRequestError(
        'unauthorized_client',
        'Client does not support authorization_code grant',
      );
    }

    if (
      params.response_mode !== undefined &&
      !RESPONSE_MODES.some((mode) => mode === params.response_mode)
    ) {
      throw new AuthorizationRequestError(
        'invalid_request',
        'Unsupported response_mode',
        'query',
      );
    }
    if (params.response_mode === 'form_post') {
      const url = URL.parse(params.redirect_uri);
      if (!url || !/^https?:\/\/[A-Za-z0-9.:[\]%-]+$/.test(url.origin)) {
        throw new AuthorizationRequestError(
          'invalid_request',
          'response_mode=form_post requires an HTTP or HTTPS redirect_uri',
          'query',
        );
      }
    }

    if (
      (params.code_challenge || params.code_challenge_method) &&
      params.code_challenge_method !== 'S256'
    ) {
      throw new AuthorizationRequestError(
        'invalid_request',
        'code_challenge_method=S256 is required',
        'requested',
      );
    }

    // RFC 9449 §10: dpop_jkt is a JWK SHA-256 thumbprint (RFC 7638),
    // base64url without padding. invalid_request, so the PAR endpoint
    // answers it as JSON (RFC 9126 §2.3); still a 400 everywhere else.
    if (
      params.dpop_jkt !== undefined &&
      params.dpop_jkt !== '' &&
      !DPOP_JKT_PATTERN.test(params.dpop_jkt)
    ) {
      throw new AuthorizationRequestError(
        'invalid_request',
        'dpop_jkt must be the base64url SHA-256 thumbprint of a JWK',
      );
    }

    const connector = mcpKind(client) === 'connector';
    if (
      (client.clientType === 'PUBLIC' || connector) &&
      !params.code_challenge
    ) {
      throw new AuthorizationRequestError(
        'invalid_request',
        'PKCE (code_challenge) is required for public clients and MCP connectors',
      );
    }

    if (connector) {
      // Repeat on hosted continuations. Every value came through the browser.
      const resources = resourceValues(params.resource);
      const resource = process.env['MCP_PUBLIC_URL'];
      if (!resource || resources.some((value) => value !== resource)) {
        throw new AuthorizationRequestError(
          'invalid_target',
          'Only the MCP server resource is allowed',
          'requested',
        );
      }
      params.resource = resource;
      // Connector grants already rotate refresh tokens. Accept offline_access
      // without extending the session. Only MCP permissions go to consent.
      const scopes = splitScopes(params.scope).filter((s) =>
        MCP_SCOPES.includes(s),
      );
      if (!scopes.length) scopes.push(MCP_READ);
      // A hosted form can be posted directly. Enforce the registration's
      // scope ceiling before even storing a consent request.
      const metadata = client.registrationMetadata as { scope?: string };
      const registered = splitScopes(metadata.scope);
      if (scopes.some((scope) => !registered.includes(scope))) {
        throw new AuthorizationRequestError(
          'invalid_scope',
          'Only the MCP scopes registered for this application are allowed',
          'requested',
        );
      }
      params.scope = scopes.join(' ');
    }
    return client;
  }

  /** Checks the client and callback independently of the request parameters. */
  async validateClientRedirect(
    realm: Realm,
    clientId: unknown,
    redirectUri: unknown,
  ): Promise<Client> {
    if (
      typeof clientId !== 'string' ||
      !clientId ||
      typeof redirectUri !== 'string' ||
      !redirectUri
    ) {
      throw new AuthorizationRequestError(
        'invalid_request',
        'client_id and redirect_uri are required',
      );
    }

    const client = await this.prisma.client.findUnique({
      where: { realmId_clientId: { realmId: realm.id, clientId } },
    });
    if (!client?.enabled || !mcpClientActive(realm, client)) {
      throw new NotFoundException('Client not found');
    }

    if (
      !matchesRedirectUri(redirectUri, client.redirectUris, {
        allowWildcard: client.allowInsecureWildcardRedirectUris,
      })
    ) {
      throw new AuthorizationRequestError(
        'invalid_request',
        'Invalid redirect_uri',
      );
    }
    return client;
  }

  /**
   * Checks what an authorization request asks for, once its client and
   * redirect_uri are known good: `scope` may name only the client's own
   * client scopes besides the built-in ones (`invalid_scope`), and each
   * `resource` must be a resource server of the realm (`invalid_target`,
   * RFC 8707 §2). Check API permissions against the grant that will be
   * stored on the code, including defaults and any consent ceiling.
   */
  async checkTargets(
    realm: Realm,
    client: Client,
    params: Pick<AuthorizeParams, 'scope' | 'resource'>,
    approvedScopes?: string[],
  ): Promise<
    | { resources: string[]; scope?: string; error?: undefined }
    | { error: string; description: string; resources?: undefined }
  > {
    try {
      const resolved = await this.scopesService.resolveClientScopes(
        client,
        params.scope,
        { strict: true },
      );
      const resources = await resolveResources(
        this.prisma,
        realm.id,
        params.resource,
      );
      const requested = splitScopes(params.scope);
      const effective = await this.scopesService.getClientEffectiveScopes(
        client.id,
        realm.id,
        requested,
      );
      // A later default-scope assignment must never widen MCP consent.
      const connector = mcpKind(client) === 'connector';
      const grant = effective.filter(
        (s) =>
          (!connector || requested.includes(s)) &&
          (!approvedScopes || approvedScopes.includes(s)),
      );
      // An omitted, unchanged scope stays null on the code so legacy clients
      // retain the default role claims on their first access token.
      const scope =
        connector || grant.length || params.scope !== undefined
          ? this.scopesService.toString(grant)
          : approvedScopes && effective.length
            ? approvedScopes.includes('openid')
              ? 'openid'
              : ''
            : undefined;

      // Match redemption: non-token assignments (e.g. web-origins) don't
      // count. Only an explicitly empty grant suppresses implicit openid.
      let scopes = grant.filter(
        (s) => isBuiltInScope(s) || resolved.includes(s),
      );
      // Legacy clients without built-in assignments may request any OIDC
      // scope, but redemption still requires assignment for offline access.
      if (scopes.includes('offline_access')) {
        const { defaults, optional } =
          await this.scopesService.clientScopeNames(client.id);
        if (![...defaults, ...optional].includes('offline_access')) {
          scopes = scopes.filter((s) => s !== 'offline_access');
        }
      }
      if (!connector && scope !== '' && !scopes.some(isBuiltInScope)) {
        scopes.push('openid');
      }
      const mappedAudiences = resources.length
        ? []
        : accessTokenAudiences(
            // Issuance also omits unavailable mappers. If they become
            // available again, their audiences are checked at redemption.
            await this.scopesService
              .getScopeMappers(scopes, realm.id)
              .catch(() => []),
          );
      if (
        await missingResourceScope(this.prisma, realm.id, scopes, {
          clientId: client.clientId,
          resources,
          mappedAudiences,
          authorization: true,
        })
      ) {
        return {
          error: approvedScopes
            ? resources.length
              ? INVALID_TARGET
              : 'access_denied'
            : 'invalid_scope',
          description: API_SCOPE_REQUIRED,
        };
      }
      return { resources, scope };
    } catch (err) {
      if (err instanceof InvalidScopeError) {
        return { error: 'invalid_scope', description: err.message };
      }
      if (err instanceof InvalidTargetError) {
        return { error: INVALID_TARGET, description: err.message };
      }
      throw err;
    }
  }

  /**
   * Generate an authorization code for an already-authenticated user.
   * Called after the login page validates credentials.
   */
  async authorizeWithUser(
    realm: Realm,
    user: User,
    params: AuthorizeParams,
    authContext: SatisfiedAuthContext = {},
  ): Promise<AuthorizationResponse> {
    const client = await this.validateAuthRequest(realm, params);
    // Checked by the authorization endpoint already; checked again here, as
    // the parameters came back through the browser.
    const targets = await this.checkTargets(
      realm,
      client,
      params,
      authContext.approvedScopes,
    );
    if (targets.error !== undefined) {
      if (authContext.approvedScopes) {
        await authContext.recordRefusal?.();
        return authorizationResponse(
          params.redirect_uri,
          params.response_mode,
          { error: targets.error, error_description: targets.description },
          params.state,
        );
      }
      throw new AuthorizationRequestError(targets.error, targets.description);
    }
    const { resources, scope } = targets;
    // RFC 9126 §5/§6: a client that must use PAR gets a code only for the
    // exact parameters of a request_uri the authorization endpoint used.
    // A client requiring JAR needs a grant from a verified signed request.
    // The parameters came back through the browser, so a
    // sign-in that never went through the authorization endpoint gets none.
    const pushed = requiresPushedAuthorizationRequests(realm, client);
    const signed = client.requireSignedRequestObject === true;
    if (
      (pushed || signed) &&
      !(await this.par?.redeemGrant(realm, { ...params }, { pushed, signed }))
    ) {
      throw new AuthorizationRequestError(
        'invalid_request',
        serverText('msgSignInRequestExpired'),
      );
    }

    // The client's authorization policy (opt-in): a user it refuses gets no
    // code, and the client gets the error at its redirect URI.
    const access = await this.clientAccess?.check(
      realm,
      client,
      user.id,
      'authorize',
    );
    if (access && !access.allowed) {
      return authorizationResponse(
        params.redirect_uri,
        params.response_mode,
        {
          error: 'access_denied',
          error_description:
            'The authorization policy does not allow this user to use this application',
        },
        params.state,
      );
    }

    const connector = mcpKind(client) === 'connector';
    const connectorAccess = connector
      ? await this.mcpAccess(user.id, authContext.acr)
      : undefined;
    const code = randomBytes(32).toString('hex');

    const issue = async (db: Prisma.TransactionClient) => {
      const afterCommit = await authContext.recordConsent?.(
        db,
        client.clientId,
      );
      if (connector) {
        const consent = await db.userConsent.findUnique({
          where: { userId_clientId: { userId: user.id, clientId: client.id } },
        });
        if (
          !consent ||
          !splitScopes(params.scope).every((s) => consent.scopes.includes(s)) ||
          connectorAccess !== 'allowed'
        ) {
          throw new AuthorizationRequestError(
            'access_denied',
            'An administrator must sign in and approve this connection',
          );
        }
      }

      await db.authorizationCode.create({
        data: {
          code,
          clientId: client.id,
          userId: user.id,
          redirectUri: params.redirect_uri,
          scope,
          codeChallenge: params.code_challenge,
          codeChallengeMethod: params.code_challenge_method,
          nonce: params.nonce,
          // `acrValues` is what the client *requested*; `satisfiedAcr`/`amr`
          // record what the authentication flow actually *delivered*.
          acrValues: params.acr_values ?? null,
          satisfiedAcr: authContext.acr ?? null,
          amr: authContext.amr ?? [],
          ...(resources.length > 0 ? { resource: resources } : {}),
          authTime: authContext.authTime ?? new Date(),
          // RFC 9449 §10: redeemed only with a proof of this key.
          ...(params.dpop_jkt ? { dpopJkt: params.dpop_jkt } : {}),
          expiresAt: new Date(Date.now() + 60 * 1000),
        },
      });
      return afterCommit;
    };
    if (authContext.recordConsent) {
      const afterCommit = await this.prisma.$transaction(issue);
      afterCommit?.();
    } else await issue(this.prisma);

    return authorizationResponse(
      params.redirect_uri,
      params.response_mode,
      { code },
      params.state,
    );
  }

  @Interval(300_000) // every 5 minutes
  async cleanupExpiredCodes(): Promise<void> {
    const { count } = await this.prisma.authorizationCode.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    if (count > 0) {
      this.logger.debug(`Cleaned up ${count} expired authorization code(s)`);
    }
  }
}
