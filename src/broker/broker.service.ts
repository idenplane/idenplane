import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import {
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Realm, IdentityProvider, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { isIdleExpired } from '../sessions/session-lifetime.js';
import { JwkService } from '../crypto/jwk.service.js';
import { IdentityProvidersService } from '../identity-providers/identity-providers.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { idpSecrets } from '../identity-providers/idp-secrets.js';
import { matchesRedirectUri } from '../common/redirect-uri.utils.js';
import { SamlBrokerService } from './saml/saml-broker.service.js';
import { EventsService } from '../events/events.service.js';
import {
  startUpstream,
  upstreamVerifier,
  verifyUpstreamIdToken,
  type UpstreamAuth,
} from './upstream-oidc.js';
import { LoginEventType } from '../events/event-types.js';
import { OrganizationHomeRealmService } from '../organizations/organization-home-realm.service.js';
import {
  BrokerMappersService,
  BrokeredProfileNotSavedException,
  type SyncedProfile,
} from './broker-mappers.service.js';
import {
  LdapWriteService,
  type CreatedLdapEntry,
} from '../user-federation/ldap-write.service.js';
import {
  LDAP_ENTRY_ALREADY_EXISTS,
  LdapOperationError,
} from '../user-federation/ldap.client.js';
import { serverText } from '../theme/server-messages.js';
import {
  ResponseTooLargeError,
  safeGet,
  safePost,
  SsrfBlockedError,
  type SafePostResult,
} from '../common/security/safe-http-client.js';

/** Largest token or userinfo answer read from an external provider. */
const MAX_PROVIDER_RESPONSE_BYTES = 1024 * 1024;
const BROKER_USERNAME_ATTEMPTS = 20;

function isOk(response: SafePostResult): boolean {
  return response.statusCode >= 200 && response.statusCode < 300;
}

/** A provider answer as JSON; one that is not JSON fails the login. */
function parseProviderJson(
  response: SafePostResult,
  what: 'token' | 'userinfo',
): unknown {
  try {
    return JSON.parse(response.body) as unknown;
  } catch {
    throw new UnauthorizedException(
      what === 'token'
        ? 'Failed to exchange code with external provider'
        : 'Failed to fetch user info from external provider',
    );
  }
}

/** The `error` of the login event recorded for a {@link FederatedLinkConflictException}. */
export const FEDERATED_LINK_CONFLICT = 'federated_identity_conflict';

/**
 * An external account whose trusted, verified email belongs to a local
 * user who is already linked to the same provider through another
 * external account (another `sub` / NameID). Never relinked: moving the
 * link would let whoever controls the second external account take over
 * the local one. The user sees `message`; admins see a LOGIN_ERROR event.
 */
export class FederatedLinkConflictException extends ConflictException {
  constructor(providerName: string) {
    super(
      `Your account is already linked to ${providerName} through a different ${providerName} account. ` +
        `Sign in with the ${providerName} account linked to it, or ask an administrator to remove the old link.`,
    );
    this.name = 'FederatedLinkConflictException';
  }
}

/**
 * A user's first sign-in through an identity provider, in a realm whose
 * WRITABLE LDAP provider syncs registrations, that LDAP refused to create
 * the entry for: no account is created. 409 when the directory already has
 * the username, else 502. The user sees `message`.
 */
export class BrokeredUserNotCreatedException extends HttpException {
  constructor(err: LdapOperationError) {
    const taken = err.code === LDAP_ENTRY_ALREADY_EXISTS;
    super(
      serverText(taken ? 'msgAccountExists' : 'msgDirectoryUpdateFailed'),
      taken ? HttpStatus.CONFLICT : HttpStatus.BAD_GATEWAY,
    );
    this.name = 'BrokeredUserNotCreatedException';
  }
}

/**
 * A sign-in at an external provider started by a `social` step of a login
 * transaction. The callback goes back into that transaction, and only in
 * the browser that holds it (see FlowRuntimeService).
 */
export interface BrokerFlowState {
  /** The login transaction's id (not its cookie value). */
  txn: string;
  /** The step that started the redirect. */
  step: string;
  /** Random, also kept in the transaction: one callback per redirect. */
  nonce: string;
}

/**
 * A link of an external account to a signed-in user, started from the
 * account console (Keycloak's account linking). The callback links the
 * account the provider vouches for to `userId` only when the browser still
 * holds the link cookie whose hash is `nonce`, and the SSO session whose
 * token hash is `session` is still that user's and still active.
 */
export interface BrokerLinkState {
  userId: string;
  /** SHA-256 of the SSO session token of the browser that started it. */
  session: string;
  /** SHA-256 of the random value of its {@link ACCOUNT_LINK_COOKIE}. */
  nonce: string;
}

/**
 * The cookie that binds an account link to the browser that started it.
 * `SameSite=Lax` (the provider sends the browser back with a cross-site
 * redirect, which the `Strict` SSO cookie does not survive), path-scoped
 * to the provider's broker endpoints, ten minutes.
 */
export const ACCOUNT_LINK_COOKIE = 'IDENPLANE_IDP_LINK';

/** Why an account link was refused. */
export type AccountLinkRefusal =
  /** Another browser, or the link cookie is gone. */
  | 'browser'
  /** The session that started it ended, or belongs to someone else. */
  | 'session'
  /** The external account is linked to another user. */
  | 'other_user'
  /** The user is linked to this provider through another external account. */
  | 'provider_linked';

export interface BrokerState {
  realmId: string;
  realmName: string;
  alias: string;
  /**
   * A built-in sign-in for no OAuth client (the login page opened on its
   * own: the account page, or a SAML request or device verification waiting
   * in this browser).
   */
  noClient?: true;
  /** SHA-256 of the browser's cookie for a built-in OIDC/OAuth sign-in. */
  browserHash?: string;
  /** The OAuth request of a built-in federated sign-in. */
  clientId?: string;
  redirectUri?: string;
  scope?: string;
  state?: string;
  nonce?: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  responseMode?: string;
  /** RFC 9449 §10: the DPoP key the code is to be bound to. */
  dpopJkt?: string;
  /** What the request asked of `acr` (with ENFORCE_ACR_ON_FRESH_LOGIN). */
  acrValues?: string;
  claims?: string;
  /** Set when a flow's social step started the sign-in. */
  flow?: BrokerFlowState;
  /** Set when the account console started an account link. */
  link?: BrokerLinkState;
  /** PKCE and nonce of the request to the provider (absent for SAML). */
  upstream?: UpstreamAuth;
}

/** The provider and the account it vouched for, after a callback. */
export interface ExternalIdentity {
  idp: IdentityProvider;
  external: ExternalUserInfo;
}

/** A single entry returned by GitHub's `GET /user/emails` endpoint. */
interface GithubEmail {
  email: string;
  primary: boolean;
  verified: boolean;
  visibility: string | null;
}

const GITHUB_API_HOST = 'api.github.com';
/** Sent on every userinfo request — required by GitHub's API, harmless elsewhere. */
const USER_AGENT = 'Idenplane';

/**
 * Coerce a userinfo claim to a non-empty string. Userinfo payloads are
 * untrusted JSON, so only primitive scalars are accepted — objects/arrays/null
 * (and empty strings) collapse to `undefined` rather than `'[object Object]'`.
 */
function toStr(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value.length > 0 ? value : undefined;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return undefined;
}

export interface ExternalUserInfo {
  sub: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  givenName?: string;
  familyName?: string;
  preferredUsername?: string;
  /**
   * Everything the provider said about the user, for its mappers: the
   * verified ID token's claims overlaid with the userinfo answer (OIDC), or
   * the assertion's attributes by Name (SAML).
   */
  claims?: Record<string, unknown>;
}

@Injectable()
export class BrokerService {
  private readonly logger = new Logger(BrokerService.name);

  constructor(
    private readonly lookups: CachedLookupsService,
    private readonly prisma: PrismaService,
    private readonly jwkService: JwkService,
    private readonly idpService: IdentityProvidersService,
    private readonly crypto: CryptoService,
    private readonly saml: SamlBrokerService,
    @Optional() private readonly events?: EventsService,
    @Optional() private readonly organizations?: OrganizationHomeRealmService,
    @Optional() private readonly mappers?: BrokerMappersService,
    @Optional() private readonly ldapWrite?: LdapWriteService,
  ) {}

  /** The SAML side of the broker, for a `saml` provider. */
  private samlBroker(): SamlBrokerService {
    return this.saml;
  }

  /**
   * Build the external provider's authorization URL and a signed broker state.
   */
  async initiateLogin(
    realm: Realm,
    alias: string,
    params: {
      client_id: string;
      redirect_uri: string;
      scope?: string;
      state?: string;
      nonce?: string;
      code_challenge?: string;
      code_challenge_method?: string;
      response_mode?: string;
      dpop_jkt?: string;
      acr_values?: string;
      claims?: string;
      /** The address the user typed or was hinted (home-realm discovery). */
      login_hint?: string;
    },
    browserCookie?: unknown,
  ): Promise<{ redirectUrl: string; browserCookie?: string }> {
    // Neither: the login page was opened without a client. Like a password
    // sign-in there, this one ends at the account page, or at a SAML request
    // or device verification waiting in this browser (PostAuthService).
    const noClient = !params.client_id && !params.redirect_uri;
    if (!noClient && !params.client_id) {
      throw new BadRequestException('client_id is required');
    }
    if (!noClient && !params.redirect_uri) {
      throw new BadRequestException('redirect_uri is required');
    }

    const idp = await this.idpService.findByAlias(realm, alias);
    if (!idp.enabled) {
      throw new BadRequestException(`Identity provider '${alias}' is disabled`);
    }
    if (noClient) {
      return this.startUpstream(
        realm,
        idp,
        { realmId: realm.id, realmName: realm.name, alias, noClient: true },
        params.login_hint,
        browserCookie,
      );
    }

    // Validate the Idenplane client
    const client = await this.prisma.client.findUnique({
      where: {
        realmId_clientId: { realmId: realm.id, clientId: params.client_id },
      },
    });
    if (!client || !client.enabled) {
      throw new BadRequestException('Invalid client_id');
    }
    if (
      !matchesRedirectUri(params.redirect_uri, client.redirectUris, {
        allowWildcard: client.allowInsecureWildcardRedirectUris,
      })
    ) {
      throw new BadRequestException('Invalid redirect_uri');
    }

    const brokerState: BrokerState = {
      realmId: realm.id,
      realmName: realm.name,
      alias,
      clientId: params.client_id,
      redirectUri: params.redirect_uri,
      scope: params.scope,
      state: params.state,
      nonce: params.nonce,
      codeChallenge: params.code_challenge,
      codeChallengeMethod: params.code_challenge_method,
      ...(params.response_mode ? { responseMode: params.response_mode } : {}),
      ...(params.dpop_jkt ? { dpopJkt: params.dpop_jkt } : {}),
      acrValues: params.acr_values,
      claims: params.claims,
    };
    return this.startUpstream(
      realm,
      idp,
      brokerState,
      params.login_hint,
      browserCookie,
    );
  }

  /**
   * The provider's sign-in URL for a built-in sign-in: a one-time start
   * link for SAML, otherwise the authorization URL with the signed state.
   */
  private async startUpstream(
    realm: Realm,
    idp: IdentityProvider,
    brokerState: BrokerState,
    loginHintParam: string | undefined,
    existingBrowserCookie?: unknown,
  ): Promise<{ redirectUrl: string; browserCookie?: string }> {
    // SAML: the state stays on the server, the browser gets a one-time
    // start link (see SamlBrokerService).
    if (idp.providerType === 'saml') {
      return {
        redirectUrl: await this.samlBroker().createStart(
          realm,
          idp,
          brokerState,
        ),
      };
    }

    // Build broker state as signed JWT
    const signingKey = await this.getActiveSigningKey(realm.id);
    const upstream = startUpstream(this.crypto, idp);
    brokerState.upstream = upstream.state;
    let browserCookie: string | undefined;
    if (!brokerState.link) {
      // Share the browser handle across sign-ins, each with its own upstream
      // PKCE verifier and authorization code.
      browserCookie =
        typeof existingBrowserCookie === 'string' &&
        existingBrowserCookie.length === 43 &&
        /^[\w-]+$/.test(existingBrowserCookie)
          ? existingBrowserCookie
          : randomBytes(32).toString('base64url');
      brokerState.browserHash = this.crypto.sha256(browserCookie);
    }
    const stateJwt = await this.jwkService.signJwt(
      { ...brokerState, typ: 'broker_state' },
      signingKey.privateKey,
      signingKey.kid,
      600, // 10 minutes
      undefined,
      signingKey.algorithm,
    );

    // The provider gets the address as its login_hint (OIDC Core 3.1.2.1),
    // so the user need not type it again. Only a hint, never trusted back.
    const loginHint = loginHintParam?.trim();
    const providerParams: Record<string, string> = { ...upstream.params };
    if (loginHint && loginHint.length <= 320) {
      providerParams['login_hint'] = loginHint;
    }
    return {
      redirectUrl: this.authorizationUrl(realm, idp, stateJwt, providerParams),
      browserCookie,
    };
  }

  assertLoginBrowser(state: BrokerState, cookie: unknown): void {
    const expected = Buffer.from(state.browserHash ?? '');
    const presented = Buffer.from(
      typeof cookie === 'string' && cookie ? this.crypto.sha256(cookie) : '',
    );
    if (
      !expected.length ||
      expected.length !== presented.length ||
      !timingSafeEqual(expected, presented)
    ) {
      throw new ForbiddenException(serverText('msgBrokerOtherBrowser'));
    }
  }

  /** The provider's authorization URL, with our callback and signed state. */
  private authorizationUrl(
    realm: Realm,
    idp: IdentityProvider,
    stateJwt: string,
    upstreamParams: Record<string, string>,
  ): string {
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    const callbackUrl = `${baseUrl}/realms/${realm.name}/broker/${idp.alias}/callback`;

    const authUrl = new URL(idp.authorizationUrl);
    authUrl.searchParams.set('client_id', idp.clientId);
    authUrl.searchParams.set('redirect_uri', callbackUrl);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', idp.defaultScopes);
    authUrl.searchParams.set('state', stateJwt);
    for (const [name, value] of Object.entries(upstreamParams)) {
      authUrl.searchParams.set(name, value);
    }

    return authUrl.toString();
  }

  /**
   * The external provider's authorization URL for a `social` step of a
   * login transaction. The signed state names the transaction, the step and
   * a nonce the transaction keeps, so the callback can only resume that
   * transaction, once. No OAuth request travels in it: the transaction
   * holds that.
   */
  async initiateFlowLogin(
    realm: Realm,
    alias: string,
    flow: BrokerFlowState,
  ): Promise<string> {
    const idp = await this.idpService.findByAlias(realm, alias);
    if (!idp.enabled) {
      throw new BadRequestException(`Identity provider '${alias}' is disabled`);
    }
    const brokerState: BrokerState = {
      realmId: realm.id,
      realmName: realm.name,
      alias,
      flow,
    };
    if (idp.providerType === 'saml') {
      return this.samlBroker().createStart(realm, idp, brokerState);
    }
    const upstream = startUpstream(this.crypto, idp);
    brokerState.upstream = upstream.state;
    const signingKey = await this.getActiveSigningKey(realm.id);
    const stateJwt = await this.jwkService.signJwt(
      { ...brokerState, typ: 'broker_state' },
      signingKey.privateKey,
      signingKey.kid,
      600, // 10 minutes, as the login transaction
      undefined,
      signingKey.algorithm,
    );
    return this.authorizationUrl(realm, idp, stateJwt, upstream.params);
  }

  /**
   * The provider's sign-in URL for linking an external account to a
   * signed-in user (see {@link BrokerLinkState}). The caller has checked the
   * user's session and set the link cookie.
   */
  async initiateAccountLink(
    realm: Realm,
    alias: string,
    link: BrokerLinkState,
  ): Promise<string> {
    const idp = await this.idpService.findByAlias(realm, alias);
    if (!idp.enabled) {
      throw new BadRequestException(`Identity provider '${alias}' is disabled`);
    }
    const { redirectUrl } = await this.startUpstream(
      realm,
      idp,
      { realmId: realm.id, realmName: realm.name, alias, link },
      undefined,
    );
    return redirectUrl;
  }

  /**
   * Links the external account a provider vouched for to the user who
   * started the link (`state.link`), after checking that this is the
   * browser that started it and that its session is still theirs. Never
   * moves a link from another user, and never replaces the user's link to
   * the same provider. `linkCookie` is the value of
   * {@link ACCOUNT_LINK_COOKIE} the callback request carried.
   */
  async completeAccountLink(
    realm: Realm,
    state: BrokerState,
    identity: ExternalIdentity,
    linkCookie: string | undefined,
    context: { ipAddress?: string } = {},
  ): Promise<
    | { ok: true; provider: string; alreadyLinked: boolean }
    | { ok: false; reason: AccountLinkRefusal; provider: string }
  > {
    const { idp, external } = identity;
    const provider = idp.displayName || idp.alias;
    const link = state.link;
    if (!link) return { ok: false, reason: 'browser', provider };

    // The browser that started it: the link cookie matches the state.
    const presented =
      typeof linkCookie === 'string' && linkCookie
        ? Buffer.from(this.crypto.sha256(linkCookie), 'utf8')
        : null;
    const expected = Buffer.from(link.nonce, 'utf8');
    if (
      !presented ||
      presented.length !== expected.length ||
      !timingSafeEqual(presented, expected)
    ) {
      return { ok: false, reason: 'browser', provider };
    }

    // Its SSO session is still the user's and still active.
    const now = new Date();
    const session = await this.prisma.loginSession.findUnique({
      where: { tokenHash: link.session },
      select: {
        realmId: true,
        userId: true,
        expiresAt: true,
        lastActivityAt: true,
        rememberMe: true,
        user: true,
      },
    });
    if (
      !session ||
      session.realmId !== realm.id ||
      session.userId !== link.userId ||
      session.expiresAt < now ||
      isIdleExpired(realm, session.lastActivityAt, now, session.rememberMe) ||
      !session.user.enabled
    ) {
      return { ok: false, reason: 'session', provider };
    }
    const user = session.user;

    const byExternal = await this.prisma.federatedIdentity.findUnique({
      where: {
        identityProviderId_externalUserId: {
          identityProviderId: idp.id,
          externalUserId: external.sub,
        },
      },
      select: { userId: true },
    });
    if (byExternal) {
      if (byExternal.userId !== user.id) {
        return { ok: false, reason: 'other_user', provider };
      }
      return { ok: true, provider, alreadyLinked: true };
    }
    const byUser = await this.prisma.federatedIdentity.findUnique({
      where: {
        userId_identityProviderId: {
          userId: user.id,
          identityProviderId: idp.id,
        },
      },
      select: { id: true },
    });
    if (byUser) return { ok: false, reason: 'provider_linked', provider };

    try {
      await this.prisma.federatedIdentity.create({
        data: {
          userId: user.id,
          identityProviderId: idp.id,
          externalUserId: external.sub,
          externalUsername: external.preferredUsername,
          externalEmail: external.email,
        },
      });
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err;
      // A concurrent link or sign-in got there first: say which.
      const now2 = await this.prisma.federatedIdentity.findUnique({
        where: {
          identityProviderId_externalUserId: {
            identityProviderId: idp.id,
            externalUserId: external.sub,
          },
        },
        select: { userId: true },
      });
      if (now2?.userId === user.id) {
        return { ok: true, provider, alreadyLinked: true };
      }
      return {
        ok: false,
        reason: now2 ? 'other_user' : 'provider_linked',
        provider,
      };
    }
    // As for a first federated sign-in that links an account; if LDAP
    // refuses the profile they change, the link is taken back.
    await this.applyMappers(idp, external, user, true, undefined, () =>
      this.removeLink(idp, external, user),
    );
    await this.events?.recordLoginEvent({
      realmId: realm.id,
      userId: user.id,
      type: LoginEventType.FEDERATED_IDENTITY_LINK,
      ipAddress: context.ipAddress,
      details: {
        via: 'account_console',
        identityProvider: idp.alias,
        providerType: idp.providerType,
        externalUserId: external.sub,
      },
    });
    return { ok: true, provider, alreadyLinked: false };
  }

  /** Verifies the signed broker state of a callback for `alias`. */
  async readState(
    realm: Realm,
    alias: string,
    stateJwt: string,
  ): Promise<BrokerState> {
    // A state signed just before a key rotation still names a published key.
    const signingKey = await this.lookups.verificationKey(realm.id, stateJwt);
    let brokerState: BrokerState;
    try {
      if (!signingKey) throw new Error('no published key for this state');
      // cert-binding: exempt: broker state JWT this server round-trips through the browser, not an access token
      const payload = await this.jwkService.verifyJwt(
        stateJwt,
        signingKey.publicKey,
        signingKey.algorithm,
      );
      brokerState = payload as unknown as BrokerState;
    } catch {
      throw new UnauthorizedException('Invalid or expired broker state');
    }
    if (brokerState.alias !== alias || brokerState.realmId !== realm.id) {
      throw new BadRequestException('Broker state mismatch');
    }
    return brokerState;
  }

  /**
   * Exchanges the callback's code at the provider and reads who signed in.
   * Creates and links nothing.
   */
  async fetchExternalIdentity(
    realm: Realm,
    alias: string,
    code: string,
    upstream?: UpstreamAuth,
  ): Promise<ExternalIdentity> {
    const idp = await this.idpService.findByAlias(realm, alias);
    if (!idp.enabled) {
      throw new BadRequestException(`Identity provider '${alias}' is disabled`);
    }
    // A SAML provider answers at its ACS, never with an OAuth code.
    if (idp.providerType === 'saml') {
      throw new BadRequestException(
        `Identity provider '${alias}' is a SAML identity provider`,
      );
    }
    const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
    const callbackUrl = `${baseUrl}/realms/${realm.name}/broker/${alias}/callback`;
    let verifier: string | undefined;
    try {
      verifier = upstreamVerifier(this.crypto, upstream);
    } catch {
      throw new UnauthorizedException('Invalid or expired broker state');
    }
    const tokenResponse = await this.exchangeCode(
      idp,
      code,
      callbackUrl,
      verifier,
    );
    const idTokenClaims = await this.checkIdToken(
      idp,
      tokenResponse.id_token,
      upstream?.n,
    );
    const idTokenSub = idTokenClaims?.sub;
    const external = await this.fetchExternalUserInfo(
      idp,
      tokenResponse.access_token,
      idTokenClaims,
    );
    if (!external.sub) {
      throw new UnauthorizedException(
        'The identity provider did not identify the user',
      );
    }
    // OIDC Core §5.3.2: the userinfo answer is about the ID token's user.
    if (idTokenSub !== undefined && external.sub !== idTokenSub) {
      this.logger.warn(
        `Identity provider '${idp.alias}': userinfo sub differs from the ID token's`,
      );
      throw new UnauthorizedException(
        'The identity provider did not identify the user',
      );
    }
    // The mappers read the ID token's claims (where groups and roles often
    // are) and the userinfo answer's, which wins for a claim in both.
    if (idTokenClaims) {
      external.claims = { ...idTokenClaims, ...external.claims };
    }
    return { idp, external };
  }

  /**
   * Verifies the provider's ID token when the provider is `oidc` and has a
   * `jwksUrl` and an `issuer`: the signature, issuer, audience, expiry and
   * this sign-in's nonce. Returns its claims, or undefined when the provider
   * is not set up for it (an `oauth2` provider, or one without keys).
   */
  private async checkIdToken(
    idp: IdentityProvider,
    idToken: string | undefined,
    nonce: string | undefined,
  ): Promise<Record<string, unknown> | undefined> {
    if (idp.providerType !== 'oidc' || !idp.jwksUrl || !idp.issuer) {
      return undefined;
    }
    if (!idToken) {
      if (idp.defaultScopes.split(/\s+/).includes('openid')) {
        this.logger.warn(
          `Identity provider '${idp.alias}' returned no ID token for an openid request`,
        );
        throw new UnauthorizedException(
          'The identity provider did not identify the user',
        );
      }
      return undefined;
    }
    try {
      return await verifyUpstreamIdToken(idToken, idp, nonce);
    } catch (err) {
      this.logger.warn(
        `ID token from identity provider '${idp.alias}' refused: ${(err as Error).message}`,
      );
      throw new UnauthorizedException(
        'The identity provider did not identify the user',
      );
    }
  }

  /**
   * The local account an external identity signs in as, linking or creating
   * it as the built-in federated sign-in does.
   */
  async resolveFederatedUser(
    realm: Realm,
    found: ExternalIdentity,
  ): Promise<User> {
    const identity = await this.withOrganizationTrust(realm.id, found);
    const user = await this.linkOrCreateUser(
      realm,
      identity.idp,
      identity.external,
    );
    await this.assignOrganizations(realm, identity, user);
    return user;
  }

  /**
   * An identity provider an organization made in its admin portal keeps
   * `trustEmail` off: the organization controls it, so it must not vouch for
   * any address of the realm. It is trusted for an address in one of the
   * organization's verified domains only (an OIDC provider must still say
   * it verified it; SAML has no such flag). Every other identity is
   * returned as it is.
   */
  private async withOrganizationTrust(
    realmId: string,
    identity: ExternalIdentity,
  ): Promise<ExternalIdentity> {
    const { idp, external } = identity;
    if (idp.trustEmail || !external.email || !this.organizations) {
      return identity;
    }
    const vouches = await this.organizations.managedProviderVouchesFor(
      realmId,
      idp.alias,
      external.email,
    );
    if (!vouches) return identity;
    return {
      idp: { ...idp, trustEmail: true },
      external: {
        ...external,
        emailVerified:
          idp.providerType === 'saml' ? true : external.emailVerified === true,
      },
    };
  }

  /**
   * The provider's mappers, for the user this sign-in resolved to (see
   * BrokerMappersService). `firstLogin`: the account was created or linked
   * by this sign-in. `synced`: the `syncUserProfile` values, saved with
   * the mappers' changes (and, for a user of a WRITABLE LDAP provider,
   * written to LDAP first: BrokeredProfileNotSavedException when the
   * directory refuses).
   *
   * `undo` takes back what this sign-in created (the link, or the new
   * account and its entry) when the directory refuses that write. The
   * mappers change nothing locally before it, so the sign-in then leaves
   * nothing behind, and the next one is again a first sign-in (IMPORT
   * mappers apply).
   */
  private async applyMappers(
    idp: IdentityProvider,
    external: ExternalUserInfo,
    user: User,
    firstLogin: boolean,
    synced?: SyncedProfile,
    undo?: () => Promise<void>,
  ): Promise<void> {
    if (this.mappers) {
      try {
        await this.mappers.apply(
          idp,
          external.claims,
          user.id,
          firstLogin,
          synced,
        );
      } catch (err) {
        if (undo && err instanceof BrokeredProfileNotSavedException) {
          await undo().catch((undoErr: Error) =>
            this.logger.error(
              `Sign-in of user ${user.id} through '${idp.alias}' failed, and what it created could not be taken back: ${undoErr.message}`,
            ),
          );
        }
        throw err;
      }
    } else if (synced) {
      await this.prisma.user.update({ where: { id: user.id }, data: synced });
    }
  }

  /**
   * After a federated sign-in: the organizations that auto-assign members
   * take the user in, by the domain of the address the provider vouched for
   * or because the provider is one of the organization's SSO connections.
   * Only an address the provider says it verified, from a provider trusted
   * for email (`trustEmail`), counts; the local account's own flag may come
   * from a registration nobody confirmed.
   */
  private async assignOrganizations(
    realm: Realm,
    identity: ExternalIdentity,
    user: User,
  ): Promise<void> {
    const { idp, external } = identity;
    await this.organizations?.autoAssignUserByEmailDomain(
      realm.id,
      {
        id: user.id,
        email: external.email ?? null,
        emailVerified: idp.trustEmail && external.emailVerified === true,
      },
      { viaIdentityProviderAlias: idp.alias },
    );
  }

  /**
   * Whether the external identity belongs to `user`, who is already
   * identified: an existing link to them, or (for a provider trusted for
   * email) a verified address equal to theirs, which is then linked. Never
   * creates an account, and never links an identity linked to someone else.
   */
  async belongsToUser(
    found: ExternalIdentity,
    user: User,
  ): Promise<'linked' | 'other_user' | 'not_linked'> {
    const { idp, external } = await this.withOrganizationTrust(
      user.realmId,
      found,
    );
    const existing = await this.prisma.federatedIdentity.findUnique({
      where: {
        identityProviderId_externalUserId: {
          identityProviderId: idp.id,
          externalUserId: external.sub,
        },
      },
      select: { userId: true },
    });
    if (existing) {
      if (existing.userId !== user.id) return 'other_user';
      await this.applyMappers(idp, external, user, false);
      return 'linked';
    }
    if (
      idp.trustEmail &&
      external.emailVerified === true &&
      !!external.email &&
      !!user.email &&
      external.email.toLowerCase() === user.email.toLowerCase()
    ) {
      const linked = await this.linkByEmail(idp, external, user);
      await this.applyMappers(
        idp,
        external,
        user,
        true,
        undefined,
        linked ? () => this.removeLink(idp, external, user) : undefined,
      );
      return 'linked';
    }
    return 'not_linked';
  }

  /**
   * Handle the callback from the external provider.
   * Exchange code, fetch user info, link/create user, issue Idenplane auth code.
   */
  async handleCallback(
    realm: Realm,
    alias: string,
    code: string,
    brokerState: BrokerState,
  ): Promise<{ user: User; oauthParams: Record<string, string> }> {
    const oauthParams = this.oauthParamsOf(brokerState);

    // Exchange the code, fetch user info, then link or create the user.
    const identity = await this.fetchExternalIdentity(
      realm,
      alias,
      code,
      brokerState.upstream,
    );
    const user = await this.resolveFederatedUser(realm, identity);

    // The external provider has authenticated the user; the rest of the
    // sign-in (account status, MFA policy, session, consent, code) is the
    // same as after a password and is done by the caller via LoginFlowService.
    // The original OAuth request travels with it.
    return { user, oauthParams };
  }

  /**
   * The original OAuth request of a built-in federated sign-in,
   * from its broker state, for LoginFlowService.
   */
  oauthParamsOf(brokerState: BrokerState): Record<string, string> {
    // A sign-in for no client continues without an OAuth request.
    if (brokerState.noClient) return {};
    if (!brokerState.clientId || !brokerState.redirectUri) {
      throw new BadRequestException('Broker state mismatch');
    }
    const oauthParams: Record<string, string> = {
      response_type: 'code',
      client_id: brokerState.clientId,
      redirect_uri: brokerState.redirectUri,
    };
    if (brokerState.scope) oauthParams['scope'] = brokerState.scope;
    if (brokerState.state) oauthParams['state'] = brokerState.state;
    if (brokerState.nonce) oauthParams['nonce'] = brokerState.nonce;
    // PKCE from the original client request, so the code→token exchange
    // still enforces it.
    if (brokerState.codeChallenge) {
      oauthParams['code_challenge'] = brokerState.codeChallenge;
    }
    if (brokerState.codeChallengeMethod) {
      oauthParams['code_challenge_method'] = brokerState.codeChallengeMethod;
    }
    if (brokerState.responseMode)
      oauthParams['response_mode'] = brokerState.responseMode;
    if (brokerState.dpopJkt) oauthParams['dpop_jkt'] = brokerState.dpopJkt;
    if (brokerState.acrValues)
      oauthParams['acr_values'] = brokerState.acrValues;
    if (brokerState.claims) oauthParams['claims'] = brokerState.claims;
    return oauthParams;
  }

  private async exchangeCode(
    idp: IdentityProvider,
    code: string,
    redirectUri: string,
    codeVerifier?: string,
  ): Promise<{ access_token: string; id_token?: string }> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: idp.clientId,
      client_secret: idpSecrets.clientSecret(this.crypto, idp),
    });
    if (codeVerifier) body.set('code_verifier', codeVerifier);

    // The token URL is set by a realm admin: send it through the SSRF-safe
    // client (no private or metadata addresses unless allowed, DNS pinned,
    // redirects re-validated), like every other admin-configured outbound call.
    const response = await this.callProvider(idp, 'token', () =>
      safePost(
        idp.tokenUrl,
        body.toString(),
        {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        { timeoutMs: 10_000 },
      ),
    );

    if (!isOk(response)) {
      throw new UnauthorizedException(
        'Failed to exchange code with external provider',
      );
    }

    return parseProviderJson(response, 'token') as {
      access_token: string;
      id_token?: string;
    };
  }

  /**
   * One outbound call to an external provider. A target refused by SSRF
   * policy fails the login like any other provider failure (the reason is
   * logged for the admin, not shown to the user).
   */
  private async callProvider(
    idp: IdentityProvider,
    what: 'token' | 'userinfo',
    call: () => Promise<SafePostResult>,
  ): Promise<SafePostResult> {
    try {
      return await call();
    } catch (err) {
      if (
        err instanceof SsrfBlockedError ||
        err instanceof ResponseTooLargeError
      ) {
        this.logger.warn(
          err instanceof SsrfBlockedError
            ? `Provider ${idp.alias}: the ${what} URL was refused (${err.message}). ` +
                'Point it at a public address, or set WEBHOOK_ALLOW_PRIVATE_TARGETS=true for a provider on your own network.'
            : `Provider ${idp.alias}: the ${what} answer was larger than ${MAX_PROVIDER_RESPONSE_BYTES} bytes.`,
        );
        throw new UnauthorizedException(
          what === 'token'
            ? 'Failed to exchange code with external provider'
            : 'Failed to fetch user info from external provider',
        );
      }
      throw err;
    }
  }

  private async fetchExternalUserInfo(
    idp: IdentityProvider,
    accessToken: string,
    idTokenClaims?: Record<string, unknown>,
  ): Promise<ExternalUserInfo> {
    const url = idp.userinfoUrl ?? idp.tokenUrl.replace('/token', '/userinfo');

    const response = await this.callProvider(idp, 'userinfo', () =>
      safeGet(
        url,
        {
          Authorization: `Bearer ${accessToken}`,
          // GitHub's REST API rejects requests without a User-Agent; harmless for
          // every other provider.
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
        { timeoutMs: 10_000, maxBytes: MAX_PROVIDER_RESPONSE_BYTES },
      ),
    );

    if (!isOk(response)) {
      throw new UnauthorizedException(
        'Failed to fetch user info from external provider',
      );
    }

    const data = parseProviderJson(response, 'userinfo') as Record<
      string,
      unknown
    >;

    const subject = toStr(data['sub'] ?? data['id']) ?? '';
    const name = toStr(data['name']) ?? toStr(idTokenClaims?.['name']);
    let givenName = toStr(data['given_name'] ?? data['first_name']);
    let familyName = toStr(data['family_name'] ?? data['last_name']);
    const preferredUsername =
      toStr(data['preferred_username'] ?? data['login']) ??
      toStr(idTokenClaims?.['preferred_username']);

    // Finding #17: providers like GitHub return a single full `name` (e.g.
    // "Islam Awad") rather than OIDC-style given/family names. Derive them by
    // splitting on the first whitespace so the user record gets a name.
    if (givenName === undefined && familyName === undefined && name) {
      const trimmed = name.trim();
      const firstSpace = trimmed.search(/\s/);
      if (firstSpace === -1) {
        givenName = trimmed || undefined;
      } else {
        givenName = trimmed.slice(0, firstSpace);
        familyName = trimmed.slice(firstSpace + 1).trim() || undefined;
      }
    }

    let email = toStr(data['email']);
    const tokenEmail = toStr(idTokenClaims?.['email']);
    let verified = data['email_verified'];
    // Verification is evidence for the address from the same source.
    if (!email || tokenEmail?.toLowerCase() === email.toLowerCase()) {
      verified = email
        ? (verified ?? idTokenClaims?.['email_verified'])
        : idTokenClaims?.['email_verified'];
      email ??= tokenEmail;
    }
    let emailVerified =
      verified === true || verified === 'true'
        ? true
        : verified === false || verified === 'false'
          ? false
          : undefined;

    // Finding #16: GitHub's /user endpoint returns email=null for users whose
    // email is private, even when the user:email scope is granted. Fall back to
    // the /user/emails endpoint to resolve their primary (or first verified)
    // address. Scoped to GitHub — the well-known non-OIDC provider.
    if (!email && this.isGithub(idp)) {
      const githubEmail = await this.fetchGithubPrimaryEmail(accessToken);
      if (githubEmail) {
        email = githubEmail.email;
        emailVerified = githubEmail.verified;
      }
    }

    return {
      sub: subject,
      email,
      emailVerified,
      name,
      givenName,
      familyName,
      preferredUsername,
      claims: data,
    };
  }

  /** Detect GitHub by its userinfo host so the email fallback stays targeted. */
  private isGithub(idp: IdentityProvider): boolean {
    if (!idp.userinfoUrl) {
      return false;
    }
    try {
      return new URL(idp.userinfoUrl).hostname === GITHUB_API_HOST;
    } catch {
      return false;
    }
  }

  /**
   * Resolve a GitHub user's email via `GET /user/emails`, picking the primary
   * address (falling back to the first verified one, else the first). Returns
   * `undefined` and logs a warning if the request fails — never throws, so a
   * private-email user can still log in (just without an email).
   */
  private async fetchGithubPrimaryEmail(
    accessToken: string,
  ): Promise<GithubEmail | undefined> {
    try {
      const response = await fetch('https://api.github.com/user/emails', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'User-Agent': USER_AGENT,
          Accept: 'application/vnd.github+json',
        },
      });

      if (!response.ok) {
        this.logger.warn(
          `GitHub /user/emails returned ${response.status}; federated user will have no email`,
        );
        return undefined;
      }

      const emails = (await response.json()) as GithubEmail[];
      if (!Array.isArray(emails) || emails.length === 0) {
        return undefined;
      }

      return (
        emails.find((e) => e.primary) ??
        emails.find((e) => e.verified) ??
        emails[0]
      );
    } catch (err) {
      this.logger.warn(
        `Failed to fetch GitHub /user/emails: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return undefined;
    }
  }

  /** The account the external identity signs in as, after its mappers. */
  private async linkOrCreateUser(
    realm: Realm,
    idp: IdentityProvider,
    external: ExternalUserInfo,
  ): Promise<User> {
    const { user, firstLogin, synced, undo } = await this.findLinkOrCreateUser(
      realm,
      idp,
      external,
    );
    await this.applyMappers(idp, external, user, firstLogin, synced, undo);
    return user;
  }

  private usersWithEmail(realmId: string, email: string): Promise<User[]> {
    return this.prisma.user.findMany({
      where: {
        realmId,
        // Prisma passes insensitive equality to PostgreSQL ILIKE without escaping.
        email: {
          equals: email.replace(/[\\%_]/g, '\\$&'),
          mode: 'insensitive',
        },
      },
      take: 2,
    });
  }

  /**
   * The account the external identity resolves to; `synced`: the profile
   * values `syncUserProfile` sets on an existing account (applyMappers
   * saves them); `undo`: takes back the link or account this sign-in made.
   */
  private async findLinkOrCreateUser(
    realm: Realm,
    idp: IdentityProvider,
    external: ExternalUserInfo,
  ): Promise<{
    user: User;
    firstLogin: boolean;
    synced?: SyncedProfile;
    undo?: () => Promise<void>;
  }> {
    // Case A: Existing federated identity
    const linkQuery = {
      where: {
        identityProviderId_externalUserId: {
          identityProviderId: idp.id,
          externalUserId: external.sub,
        },
      },
      include: { user: true as const },
    };
    const existingLink =
      await this.prisma.federatedIdentity.findUnique(linkQuery);

    if (existingLink) {
      // Optionally sync profile (saved with the mappers' changes, and
      // written to a WRITABLE LDAP provider first).
      const synced = idp.syncUserProfile
        ? {
            email: external.email ?? undefined,
            firstName: external.givenName ?? undefined,
            lastName: external.familyName ?? undefined,
          }
        : undefined;
      return { user: existingLink.user, firstLogin: false, synced };
    }

    // Case B: A trusted provider may claim a single verified or unclaimed account.
    const emailVerified = idp.trustEmail && external.emailVerified === true;
    if (external.email) {
      const matches = await this.usersWithEmail(realm.id, external.email);
      const existingUser = matches[0];

      if (existingUser) {
        if (matches.length > 1 || !emailVerified) {
          throw new UnauthorizedException(serverText('msgBrokerEmailExists'));
        }
        if (!existingUser.emailVerified) {
          const user = await this.linkUnclaimedAccount(
            idp,
            external,
            existingUser,
          );
          if (user) {
            return {
              user,
              firstLogin: true,
              undo: () => this.removeLink(idp, external, user),
            };
          }
          // Another callback may have claimed this account with the same subject.
          const linked =
            await this.prisma.federatedIdentity.findUnique(linkQuery);
          if (linked?.user.id === existingUser.id) {
            return { user: linked.user, firstLogin: false };
          }
          throw new UnauthorizedException(serverText('msgBrokerEmailExists'));
        }
        const linked = await this.linkByEmail(idp, external, existingUser);
        return {
          user: existingUser,
          firstLogin: true,
          undo: linked
            ? () => this.removeLink(idp, external, existingUser)
            : undefined,
        };
      }
    }

    // Case C: Create new user
    if (idp.linkOnly) {
      throw new UnauthorizedException(
        'No matching user found and identity provider is configured as link-only',
      );
    }

    const fallbackUsername = `${idp.alias}-${external.sub}`;
    const baseUsername =
      external.preferredUsername ??
      external.email?.split('@')[0] ??
      fallbackUsername;
    const usernames = new Set([
      baseUsername,
      ...Array.from(
        { length: BROKER_USERNAME_ATTEMPTS - 1 },
        (_, index) => `${baseUsername}-${index + 1}`,
      ),
      fallbackUsername,
    ]);

    for (const username of usernames) {
      const usernameQuery = {
        where: { realmId_username: { realmId: realm.id, username } },
        select: { id: true as const },
      };
      if (await this.prisma.user.findUnique(usernameQuery)) continue;

      const entry = await this.createLdapEntry(realm, idp, external, username);
      try {
        const user = await this.prisma.user.create({
          data: {
            realmId: realm.id,
            username,
            email: external.email,
            emailVerified,
            firstName: external.givenName,
            lastName: external.familyName,
            enabled: true,
            ...(entry
              ? {
                  federationLink: entry.federationId,
                  federationExternalId: entry.externalId,
                }
              : {}),
            federatedIdentities: {
              create: {
                identityProviderId: idp.id,
                externalUserId: external.sub,
                externalUsername: external.preferredUsername,
                externalEmail: external.email,
              },
            },
          },
        });
        // If LDAP then refuses the profile the mappers change, the account
        // (and its link, by cascade) and its entry go again.
        const undo = async () => {
          await this.prisma.user.delete({ where: { id: user.id } });
          await entry?.undo();
        };
        return { user, firstLogin: true, undo };
      } catch (err) {
        await entry?.undo();
        if ((err as { code?: string }).code !== 'P2002') throw err;
        // The nested create rolls back the user if another callback linked
        // this subject first. A concurrent registration may also win a name.
        const linked =
          await this.prisma.federatedIdentity.findUnique(linkQuery);
        if (linked) return { user: linked.user, firstLogin: false };
        if (
          external.email &&
          (await this.usersWithEmail(realm.id, external.email)).length
        ) {
          throw new UnauthorizedException(serverText('msgBrokerEmailExists'));
        }
        if (!(await this.prisma.user.findUnique(usernameQuery))) {
          throw new ConflictException(serverText('msgSignInNotCompleted'));
        }
      }
    }
    throw new ConflictException(serverText('msgSignInNotCompleted'));
  }

  // A realm whose WRITABLE LDAP provider syncs registrations creates the
  // entry first (with no password). If LDAP refuses, no account is created.
  private async createLdapEntry(
    realm: Realm,
    idp: IdentityProvider,
    external: ExternalUserInfo,
    username: string,
  ): Promise<CreatedLdapEntry | null> {
    if (!this.ldapWrite) return null;
    try {
      return await this.ldapWrite.createEntry(realm.id, {
        username,
        email: external.email,
        firstName: external.givenName,
        lastName: external.familyName,
      });
    } catch (err) {
      if (!(err instanceof LdapOperationError)) throw err;
      this.logger.warn(
        `First sign-in of '${username}' through '${idp.alias}' not written to LDAP: ${err.message}`,
      );
      throw new BrokeredUserNotCreatedException(err);
    }
  }

  /** Verifies the address and links it in one write, while it is unclaimed. */
  private async linkUnclaimedAccount(
    idp: IdentityProvider,
    external: ExternalUserInfo,
    user: User,
  ): Promise<User | null> {
    try {
      return await this.prisma.user.update({
        where: {
          id: user.id,
          email: user.email,
          emailVerified: false,
          passwordHash: null,
          federationLink: null,
          webAuthnCredentials: { none: {} },
          userCredentials: { none: { type: 'totp', verified: true } },
          federatedIdentities: { none: {} },
        },
        data: {
          emailVerified: true,
          federatedIdentities: {
            create: {
              identityProviderId: idp.id,
              externalUserId: external.sub,
              externalUsername: external.preferredUsername,
              externalEmail: external.email,
            },
          },
        },
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'P2025' || code === 'P2002') return null;
      throw err;
    }
  }

  /**
   * Links `external` to `user`, whose address it matched. A user has at
   * most one link per provider: when `user` is already linked to `idp`
   * through another external account, the sign-in is refused
   * (FederatedLinkConflictException) and recorded, never relinked. The
   * unique (user, provider) index catches a concurrent link the same way.
   * Returns false when a concurrent sign-in of the same external account
   * made the link (not this one).
   */
  private async linkByEmail(
    idp: IdentityProvider,
    external: ExternalUserInfo,
    user: User,
  ): Promise<boolean> {
    const existing = await this.prisma.federatedIdentity.findUnique({
      where: {
        userId_identityProviderId: {
          userId: user.id,
          identityProviderId: idp.id,
        },
      },
      select: { externalUserId: true },
    });
    if (existing) {
      await this.linkConflict(idp, external, user, existing.externalUserId);
    }
    try {
      await this.prisma.federatedIdentity.create({
        data: {
          userId: user.id,
          identityProviderId: idp.id,
          externalUserId: external.sub,
          externalUsername: external.preferredUsername,
          externalEmail: external.email,
        },
      });
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err;
      // A concurrent sign-in of the same external account linked it first.
      const now = await this.prisma.federatedIdentity.findUnique({
        where: {
          userId_identityProviderId: {
            userId: user.id,
            identityProviderId: idp.id,
          },
        },
        select: { externalUserId: true },
      });
      if (now?.externalUserId === external.sub) return false;
      await this.linkConflict(idp, external, user, now?.externalUserId ?? null);
    }
    return true;
  }

  /**
   * Takes back the link of `external` to `user` that this sign-in made,
   * when LDAP refused the profile the provider's mappers change.
   */
  private async removeLink(
    idp: IdentityProvider,
    external: ExternalUserInfo,
    user: User,
  ): Promise<void> {
    await this.prisma.federatedIdentity.deleteMany({
      where: {
        identityProviderId: idp.id,
        externalUserId: external.sub,
        userId: user.id,
      },
    });
  }

  private async linkConflict(
    idp: IdentityProvider,
    external: ExternalUserInfo,
    user: User,
    linkedExternalUserId: string | null,
  ): Promise<never> {
    this.logger.warn(
      `Federated sign-in refused: user ${user.id} is already linked to '${idp.alias}' ` +
        `as ${JSON.stringify(linkedExternalUserId)}, not ${JSON.stringify(external.sub)}`,
    );
    await this.events
      ?.recordLoginEvent({
        realmId: idp.realmId,
        userId: user.id,
        type: LoginEventType.LOGIN_ERROR,
        username: external.preferredUsername || external.email || external.sub,
        error: FEDERATED_LINK_CONFLICT,
        details: {
          identityProvider: idp.alias,
          providerType: idp.providerType,
          externalUserId: external.sub,
          linkedExternalUserId,
          reason:
            'The account is already linked to this identity provider with a different subject; it was not relinked.',
        },
      })
      .catch(() => undefined);
    throw new FederatedLinkConflictException(idp.displayName ?? idp.alias);
  }

  private async getActiveSigningKey(realmId: string) {
    const key = await this.lookups.activeSigningKey(realmId);
    if (!key) {
      throw new Error('No active signing key found for realm');
    }
    return key;
  }
}
