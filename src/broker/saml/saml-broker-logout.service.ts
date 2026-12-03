import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { randomBytes, type KeyObject } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import type { Request, Response } from 'express';
import type { IdentityProvider, Prisma, Realm } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CryptoService } from '../../crypto/crypto.service.js';
import { CachedLookupsService } from '../../cache/cached-lookups.service.js';
import { LeaderService } from '../../cache/leader.service.js';
import { SESSION_COOKIE } from '../../authn-core/cookies.js';
import {
  storedSamlConfig,
  type SamlIdpConfig,
} from '../../identity-providers/saml-config.js';
import {
  SamlRequestError,
  assertNoXmlSignature,
  parseStrictXml,
  q,
  verifyRedirectSignature,
  verifySignedRoot,
  type SignatureMessages,
} from '../../saml/saml-request-verifier.js';
import {
  STATUS_SUCCESS,
  buildLogoutRequest,
  buildLogoutResponse,
  newMessageId,
  postBindingCsp,
  postBindingPage,
  readLogoutRequest,
  readLogoutResponse,
  redirectBindingUrl,
  signEnveloped,
  type SamlLogoutRequest,
  type SamlLogoutResponse,
  type SamlParameter,
} from '../../saml/saml-messages.js';
import type { SamlInboundLogout } from '../../saml/saml-logout.service.js';
import { spEndpoints } from './saml-sp-messages.js';
import { UnsupportedSpKeyError, assertRsaKey } from './saml-sp-credentials.js';
import { verificationKeys } from './saml-response-verifier.js';
import {
  claimSamlMessageId,
  type UpstreamSamlSignIn,
} from './saml-broker.service.js';

/** Binds a finished SAML sign-in to the browser until its session exists. */
export const SAML_BROKER_SESSION_COOKIE = 'IDENPLANE_SAML_BROKER_SESSION';
/** `PendingAction.type` of a logout sent to an upstream IdP. */
export const SAML_BROKER_LOGOUT_TYPE = 'saml_broker_logout';
/** How long a finished sign-in may wait for its SSO session (MFA, consent). */
const PENDING_SIGN_IN_TTL_MS = 30 * 60 * 1000;
/** How long the IdP may take to answer a LogoutRequest. */
const LOGOUT_TTL_MS = 10 * 60 * 1000;
/** How old a LogoutRequest from the IdP may be when it arrives. */
const LOGOUT_REQUEST_MAX_AGE_MS = 5 * 60 * 1000;
/** Largest logout message accepted, decoded (and inflated). */
const MAX_XML_SIZE = 256 * 1024;
/** The binding cookie this response just set (the request lacks it). */
const RES_LOCALS_BINDING = 'samlBrokerSessionBinding';

const XS_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;

const LOGOUT_REQUEST_SIGNATURE: SignatureMessages = {
  unsigned: 'The identity provider’s LogoutRequest is not signed',
  failed: 'The identity provider’s LogoutRequest signature is not valid',
};
const LOGOUT_RESPONSE_SIGNATURE: SignatureMessages = {
  unsigned: 'The identity provider’s LogoutResponse is not signed',
  failed: 'The identity provider’s LogoutResponse signature is not valid',
};
const LOGOUT_GONE =
  'This sign-out has expired or was already completed. You are signed out of this site.';

/**
 * A SAMLRequest or SAMLResponse as XML: base64, and raw-DEFLATEd in the
 * HTTP-Redirect binding (bindings §3.4.4.1). Inflation stops past
 * MAX_XML_SIZE, so a small message cannot expand into a huge buffer.
 */
export function decodeLogoutMessage(
  encoded: string,
  binding: 'redirect' | 'post',
): string {
  const compact = encoded.replace(/[\r\n\t ]+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 !== 0) {
    throw new SamlRequestError('the message is not base64');
  }
  const bytes = Buffer.from(compact, 'base64');
  let xml: Buffer = bytes;
  if (binding === 'redirect') {
    try {
      xml = inflateRawSync(bytes, { maxOutputLength: MAX_XML_SIZE + 1 });
    } catch {
      throw new SamlRequestError(
        'the message does not inflate or is too large',
      );
    }
  }
  if (xml.length > MAX_XML_SIZE) {
    throw new SamlRequestError('the message is too large');
  }
  return xml.toString('utf-8');
}

/**
 * The IdP session an SSO session came from, read before the session ends,
 * with what a LogoutRequest to that IdP needs.
 */
export interface UpstreamSamlSession extends UpstreamSamlSignIn {
  identityProviderId: string;
  alias: string;
}

/** A logout sent to an upstream IdP (`pending_actions.data`). */
interface BrokerLogoutState {
  realmId: string;
  identityProviderId: string;
  requestId: string;
  /** Where the browser goes when the IdP answers (a path or a checked URL). */
  continueUrl: string;
}

/**
 * Single Logout with a `saml` identity provider (Idenplane as the SP),
 * over the front channel (HTTP-Redirect and HTTP-POST bindings), for a
 * provider with a Single Logout URL (`samlConfig.sloUrl`):
 *
 * - Sign-in: the NameID and SessionIndex of the assertion are kept
 *   ({@link recordSignIn}), bound to the browser by a cookie until the SSO
 *   session exists, then attached to it ({@link attachToSession}, called by
 *   SessionIssuer) and deleted with it.
 * - Signing out of Idenplane (the account sign-out, OIDC RP-initiated
 *   logout, SAML Single Logout as IdP): the caller reads the upstream
 *   session ({@link upstreamOf}) before it ends the SSO session, then hands
 *   the browser to {@link startLogout}: a LogoutRequest signed with the
 *   realm's key goes to the IdP, and its LogoutResponse at
 *   `/broker/{alias}/saml/slo` sends the browser on to where the sign-out
 *   was going.
 * - The IdP signs the user out ({@link receiveLogoutRequest}): a signed
 *   LogoutRequest from the configured IdP, for this SP, fresh and used once,
 *   ends every SSO session of that NameID (and SessionIndex) and is
 *   answered with a signed LogoutResponse.
 */
@Injectable()
export class SamlBrokerLogoutService {
  private readonly logger = new Logger(SamlBrokerLogoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly lookups: CachedLookupsService,
    private readonly leader: LeaderService,
  ) {}

  private baseUrl(): string {
    return process.env['BASE_URL'] ?? 'http://localhost:3000';
  }

  private sessionCookieOptions(realm: Realm) {
    return {
      httpOnly: true,
      secure: true, // localhost is a secure context
      // Lax: the SSO session may be created on a top-level GET that comes
      // back from elsewhere.
      sameSite: 'lax' as const,
      path: `/realms/${realm.name}`,
    };
  }

  // ─── SIGN-IN ───────────────────────────────────────────

  /**
   * Keeps the IdP session of a SAML sign-in just finished in this browser,
   * until the SSO session it leads to exists. Never throws: without it, the
   * sign-in still works, only Single Logout of this session does not.
   */
  async recordSignIn(
    realm: Realm,
    idp: Pick<IdentityProvider, 'id' | 'alias'>,
    externalUserId: string,
    upstream: UpstreamSamlSignIn,
    res: Response,
  ): Promise<void> {
    try {
      // A random browser-binding value, kept only as its hash here.
      const binding = randomBytes(32).toString('base64url');
      await this.prisma.samlBrokerSession.create({
        data: {
          identityProviderId: idp.id,
          bindingHash: this.crypto.sha256(binding),
          externalUserId,
          nameId: upstream.nameId,
          nameIdFormat: upstream.nameIdFormat,
          nameQualifier: upstream.nameQualifier,
          spNameQualifier: upstream.spNameQualifier,
          sessionIndex: upstream.sessionIndex,
          expiresAt: new Date(Date.now() + PENDING_SIGN_IN_TTL_MS),
        },
      });
      res.cookie(SAML_BROKER_SESSION_COOKIE, binding, {
        ...this.sessionCookieOptions(realm),
        maxAge: PENDING_SIGN_IN_TTL_MS,
      });
      // The SSO session may be created by this same response.
      (res.locals as Record<string, unknown>)[RES_LOCALS_BINDING] = binding;
    } catch (err) {
      this.logger.warn(
        `Could not record the SAML session of a sign-in at '${idp.alias}': ${(err as Error).message}`,
      );
    }
  }

  /**
   * Attaches the SAML sign-in this browser just finished to the SSO session
   * just created for `userId`, when that user is the one the IdP vouched
   * for (linked to its identity). Called by SessionIssuer; never throws.
   */
  async attachToSession(
    realm: Realm,
    userId: string,
    sessionToken: string,
    req: Request,
    res: Response,
  ): Promise<void> {
    const binding =
      ((res.locals as Record<string, unknown> | undefined)?.[
        RES_LOCALS_BINDING
      ] as string | undefined) ??
      ((req.cookies as Record<string, unknown> | undefined)?.[
        SAML_BROKER_SESSION_COOKIE
      ] as string | undefined);
    if (typeof binding !== 'string' || !binding) return;
    try {
      res.clearCookie(
        SAML_BROKER_SESSION_COOKIE,
        this.sessionCookieOptions(realm),
      );
      const bindingHash = this.crypto.sha256(binding);
      const row = await this.prisma.samlBrokerSession.findUnique({
        where: { bindingHash },
        include: { identityProvider: { select: { realmId: true } } },
      });
      if (
        !row ||
        row.loginSessionId ||
        row.expiresAt <= new Date() ||
        row.identityProvider.realmId !== realm.id
      ) {
        return;
      }
      const linked = await this.prisma.federatedIdentity.findFirst({
        where: {
          userId,
          identityProviderId: row.identityProviderId,
          externalUserId: row.externalUserId,
        },
        select: { id: true },
      });
      const session = linked
        ? await this.prisma.loginSession.findUnique({
            where: { tokenHash: this.crypto.sha256(sessionToken) },
            select: { id: true, expiresAt: true, userId: true },
          })
        : null;
      if (!session || session.userId !== userId) {
        // Another user's session (the browser signed in otherwise after
        // the SAML sign-in): this IdP session is not its to log out.
        await this.prisma.samlBrokerSession.deleteMany({
          where: { id: row.id, loginSessionId: null },
        });
        return;
      }
      await this.prisma.samlBrokerSession.updateMany({
        where: { id: row.id, loginSessionId: null, bindingHash },
        data: {
          loginSessionId: session.id,
          bindingHash: null,
          expiresAt: session.expiresAt,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Could not attach a SAML sign-in to its session: ${(err as Error).message}`,
      );
    }
  }

  // ─── LOGOUT STARTED AT IDENPLANE ───────────────────────

  /**
   * The IdP session to log out of when the SSO session `sessionToken` ends:
   * a `saml` provider, enabled, with a Single Logout URL. Read it before the
   * session is deleted (its rows go with it). Null when there is none.
   */
  async upstreamOf(
    realm: Realm,
    sessionToken: string | undefined,
  ): Promise<UpstreamSamlSession | null> {
    if (!sessionToken) return null;
    try {
      const rows = await this.prisma.samlBrokerSession.findMany({
        where: {
          loginSession: {
            tokenHash: this.crypto.sha256(sessionToken),
            realmId: realm.id,
          },
        },
        include: { identityProvider: true },
        orderBy: { createdAt: 'desc' },
      });
      for (const row of rows) {
        const idp = row.identityProvider;
        if (!idp.enabled || idp.providerType !== 'saml') continue;
        if (!storedSamlConfig(idp.samlConfig)?.sloUrl) continue;
        return {
          identityProviderId: idp.id,
          alias: idp.alias,
          nameId: row.nameId,
          nameIdFormat: row.nameIdFormat,
          nameQualifier: row.nameQualifier,
          spNameQualifier: row.spNameQualifier,
          sessionIndex: row.sessionIndex,
        };
      }
    } catch (err) {
      this.logger.warn(
        `Could not read the SAML session to log out of: ${(err as Error).message}`,
      );
    }
    return null;
  }

  /**
   * Sends the browser to the IdP with a signed LogoutRequest for
   * `upstream`; its LogoutResponse then sends it on to `continueUrl` (a
   * path on this server, or a URL the caller has already checked). The SSO
   * session has already ended. False when nothing was sent (the provider
   * changed meanwhile, or the realm has no RSA signing key): the caller
   * goes on as without Single Logout.
   */
  async startLogout(
    realm: Realm,
    upstream: UpstreamSamlSession,
    continueUrl: string,
    res: Response,
  ): Promise<boolean> {
    try {
      const idp = await this.prisma.identityProvider.findFirst({
        where: { id: upstream.identityProviderId, realmId: realm.id },
      });
      const config =
        idp?.enabled && idp.providerType === 'saml'
          ? storedSamlConfig(idp.samlConfig)
          : null;
      if (!idp || !config?.sloUrl) return false;
      const key = await this.signingKey(realm);
      if (!key) return false;

      const token = this.crypto.generateSecret(32);
      const requestId = newMessageId();
      const state: BrokerLogoutState = {
        realmId: realm.id,
        identityProviderId: idp.id,
        requestId,
        continueUrl,
      };
      await this.prisma.pendingAction.create({
        data: {
          tokenHash: this.crypto.sha256(token),
          type: SAML_BROKER_LOGOUT_TYPE,
          data: state as unknown as Prisma.InputJsonValue,
          expiresAt: new Date(Date.now() + LOGOUT_TTL_MS),
        },
      });
      const sp = spEndpoints(this.baseUrl(), realm.name, idp.alias);
      const xml = buildLogoutRequest({
        id: requestId,
        issueInstant: new Date(),
        issuer: sp.entityId,
        destination: config.sloUrl,
        nameId: upstream.nameId,
        nameIdFormat: upstream.nameIdFormat,
        nameQualifier: upstream.nameQualifier,
        spNameQualifier: upstream.spNameQualifier,
        sessionIndex: upstream.sessionIndex,
      });
      this.logger.log(
        `Sending a SAML LogoutRequest to '${idp.alias}' in realm ${q(realm.name)}`,
      );
      this.send(
        res,
        config,
        'SAMLRequest',
        xml,
        requestId,
        token,
        key.privateKey,
      );
      return true;
    } catch (err) {
      this.logger.warn(
        `Could not send a SAML LogoutRequest to '${upstream.alias}': ${(err as Error).message}`,
      );
      return false;
    }
  }

  // ─── THE SLO ENDPOINT ──────────────────────────────────

  /** `/broker/{alias}/saml/slo`: a LogoutResponse or a LogoutRequest. */
  async handle(
    realm: Realm,
    alias: string,
    inbound: SamlInboundLogout,
    req: Request,
    res: Response,
  ): Promise<void> {
    const isResponse =
      inbound.binding === 'redirect'
        ? inbound.query.samlResponse !== undefined
        : inbound.samlResponse !== undefined;
    const isRequest =
      inbound.binding === 'redirect'
        ? inbound.query.samlRequest !== undefined
        : inbound.samlRequest !== undefined;
    if (isResponse === isRequest) {
      throw new BadRequestException(
        'Expected exactly one of SAMLRequest and SAMLResponse',
      );
    }
    if (isResponse) {
      return this.receiveLogoutResponse(realm, alias, inbound, res);
    }
    return this.receiveLogoutRequest(realm, alias, inbound, req, res);
  }

  /**
   * The IdP's answer to our LogoutRequest. The SSO session ended before the
   * request was sent, so whatever the answer, the browser goes on to where
   * the sign-out was going; an answer that is not a valid, signed Success
   * from the IdP for this request is logged as an unconfirmed logout.
   */
  async receiveLogoutResponse(
    realm: Realm,
    alias: string,
    inbound: SamlInboundLogout,
    res: Response,
  ): Promise<void> {
    const encoded =
      inbound.binding === 'redirect'
        ? inbound.query.samlResponse
        : inbound.samlResponse;
    const token =
      inbound.binding === 'redirect'
        ? inbound.query.relayState
        : inbound.relayState;
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
      throw new BadRequestException(LOGOUT_GONE);
    }
    const row = await this.prisma.pendingAction.findUnique({
      where: { tokenHash: this.crypto.sha256(token) },
    });
    const state = row?.data as unknown as BrokerLogoutState | undefined;
    if (
      !row ||
      !state ||
      row.type !== SAML_BROKER_LOGOUT_TYPE ||
      state.realmId !== realm.id ||
      row.expiresAt.getTime() <= Date.now()
    ) {
      throw new BadRequestException(LOGOUT_GONE);
    }
    const idp = await this.prisma.identityProvider.findFirst({
      where: { id: state.identityProviderId, realmId: realm.id, alias },
    });
    if (!idp) throw new BadRequestException(LOGOUT_GONE);
    // The delete is the claim: one answer per request.
    const { count } = await this.prisma.pendingAction.deleteMany({
      where: { id: row.id },
    });
    if (count !== 1) throw new BadRequestException(LOGOUT_GONE);

    let response: SamlLogoutResponse | null;
    try {
      const config = storedSamlConfig(idp.samlConfig);
      if (!config) throw new SamlRequestError('the provider has no config');
      const verified = this.readVerified(
        realm,
        idp,
        config,
        inbound,
        encoded,
        readLogoutResponse,
        LOGOUT_RESPONSE_SIGNATURE,
      );
      if (verified.inResponseTo !== state.requestId) {
        throw new SamlRequestError(
          `InResponseTo ${q(verified.inResponseTo)} is not ${q(state.requestId)}`,
        );
      }
      this.checkIssueInstant(verified.issueInstant, config);
      response = verified;
    } catch (err) {
      this.logger.warn(
        `SAML LogoutResponse from '${alias}' not accepted (${err instanceof SamlRequestError ? err.reason : (err as Error).message}); the sign-out goes on`,
      );
      response = null;
    }
    if (response && response.statusCode !== STATUS_SUCCESS) {
      this.logger.warn(
        `SAML logout at '${alias}' answered ${q(response.statusCode)}${response.subStatusCode ? ` / ${q(response.subStatusCode)}` : ''}`,
      );
    }
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(303, state.continueUrl);
  }

  /**
   * A LogoutRequest from the IdP: it must be signed by the IdP, name this
   * SP as Destination, be fresh and used once. Every SSO session that
   * signed in through this IdP with its NameID (and, when it names any, one
   * of its SessionIndexes) ends; the IdP gets a signed LogoutResponse.
   */
  async receiveLogoutRequest(
    realm: Realm,
    alias: string,
    inbound: SamlInboundLogout,
    req: Request,
    res: Response,
  ): Promise<void> {
    const idp = await this.prisma.identityProvider.findUnique({
      where: { realmId_alias: { realmId: realm.id, alias } },
    });
    const config =
      idp?.providerType === 'saml' ? storedSamlConfig(idp.samlConfig) : null;
    if (!idp || !config) {
      throw new NotFoundException(
        `SAML identity provider '${alias}' not found`,
      );
    }
    if (!idp.enabled || !config.sloUrl) {
      throw new BadRequestException(
        'Single Logout is not set up for this identity provider',
      );
    }
    const encoded =
      inbound.binding === 'redirect'
        ? inbound.query.samlRequest
        : inbound.samlRequest;
    const relayState =
      inbound.binding === 'redirect'
        ? inbound.query.relayState
        : inbound.relayState;
    let request: SamlLogoutRequest;
    let issued: number;
    try {
      request = this.readVerified(
        realm,
        idp,
        config,
        inbound,
        encoded,
        readLogoutRequest,
        LOGOUT_REQUEST_SIGNATURE,
      );
      issued = this.checkIssueInstant(request.issueInstant, config);
      if (request.notOnOrAfter !== null) {
        const until = this.timeOf(request.notOnOrAfter, 'NotOnOrAfter');
        if (until + config.clockSkewSeconds * 1000 <= Date.now()) {
          throw new SamlRequestError(
            `NotOnOrAfter ${q(request.notOnOrAfter)} has passed`,
            'The LogoutRequest has expired',
          );
        }
      }
    } catch (err) {
      if (err instanceof SamlRequestError) {
        this.logger.warn(
          `SAML LogoutRequest from '${alias}' in realm ${q(realm.name)} refused: ${err.reason}`,
        );
        throw new BadRequestException(err.publicMessage);
      }
      throw err;
    }
    // Last: a request is used up only once it has passed every other check.
    const until = new Date(
      issued + LOGOUT_REQUEST_MAX_AGE_MS + 2 * config.clockSkewSeconds * 1000,
    );
    if (!(await claimSamlMessageId(this.prisma, idp.id, request.id, until))) {
      this.logger.warn(
        `SAML LogoutRequest ${q(request.id)} from '${alias}' was replayed`,
      );
      throw new BadRequestException('This LogoutRequest was already used');
    }

    const ended = await this.endSessions(realm, idp, request, req, res);
    this.logger.log(
      `SAML LogoutRequest from '${alias}' ended ${ended} session(s) in realm ${q(realm.name)}`,
    );

    const key = await this.signingKey(realm);
    if (!key) {
      throw new BadRequestException('Realm has no RSA signing key');
    }
    const sp = spEndpoints(this.baseUrl(), realm.name, idp.alias);
    const responseId = newMessageId();
    const xml = buildLogoutResponse({
      id: responseId,
      issueInstant: new Date(),
      issuer: sp.entityId,
      destination: config.sloUrl,
      inResponseTo: request.id,
      statusCode: STATUS_SUCCESS,
    });
    this.send(
      res,
      config,
      'SAMLResponse',
      xml,
      responseId,
      typeof relayState === 'string' && relayState.length <= 1024
        ? relayState
        : null,
      key.privateKey,
    );
  }

  /**
   * Ends the SSO sessions that signed in through `idp` as the request's
   * NameID (and SessionIndex). Clears this browser's session cookie when
   * its session is one of them. Returns how many ended.
   */
  private async endSessions(
    realm: Realm,
    idp: IdentityProvider,
    request: SamlLogoutRequest,
    req: Request,
    res: Response,
  ): Promise<number> {
    const rows = await this.prisma.samlBrokerSession.findMany({
      where: {
        identityProviderId: idp.id,
        nameId: request.nameId,
        loginSessionId: { not: null },
      },
      include: { loginSession: { select: { tokenHash: true } } },
    });
    const matching = rows.filter(
      (row) =>
        (request.nameIdFormat === null ||
          row.nameIdFormat === null ||
          request.nameIdFormat === row.nameIdFormat) &&
        (request.sessionIndexes.length === 0 ||
          (row.sessionIndex !== null &&
            request.sessionIndexes.includes(row.sessionIndex))),
    );
    if (!matching.length) return 0;
    const { count } = await this.prisma.loginSession.deleteMany({
      where: {
        realmId: realm.id,
        id: { in: matching.map((row) => row.loginSessionId!) },
      },
    });
    const own = (req.cookies as Record<string, unknown> | undefined)?.[
      SESSION_COOKIE
    ];
    if (
      typeof own === 'string' &&
      matching.some(
        (row) => row.loginSession?.tokenHash === this.crypto.sha256(own),
      )
    ) {
      res.clearCookie(SESSION_COOKIE, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: `/realms/${realm.name}`,
      });
    }
    return count;
  }

  // ─── HELPERS ───────────────────────────────────────────

  /** The realm's signing key, when it is RSA (what SP messages sign with). */
  private async signingKey(realm: Realm) {
    const key = await this.lookups.activeSigningKey(realm.id);
    if (!key) return null;
    try {
      assertRsaKey(key);
    } catch (err) {
      if (err instanceof UnsupportedSpKeyError) return null;
      throw err;
    }
    return key;
  }

  /**
   * Decodes and strictly parses a logout message from the IdP, checks its
   * signature (required) with the IdP's certificates and returns the
   * message read from what the signature covers. Issuer must be the IdP;
   * Destination, required for a signed message (bindings §3.4.5.2,
   * §3.5.5.2), must be this SP's SLO endpoint.
   */
  private readVerified<
    T extends { id: string; issuer: string; destination: string | null },
  >(
    realm: Realm,
    idp: IdentityProvider,
    config: SamlIdpConfig,
    inbound: SamlInboundLogout,
    encoded: unknown,
    read: (root: Element) => T,
    messages: SignatureMessages,
  ): T {
    if (
      typeof encoded !== 'string' ||
      !encoded ||
      encoded.length > MAX_XML_SIZE * 2
    ) {
      throw new SamlRequestError('the message is missing or too large');
    }
    const xml = decodeLogoutMessage(encoded, inbound.binding);
    const root = parseStrictXml(xml).documentElement;
    const unsigned = read(root);
    if (unsigned.issuer !== config.entityId) {
      throw new SamlRequestError(
        `Issuer ${q(unsigned.issuer)} is not the identity provider ${q(config.entityId)}`,
        'The logout message is not from this identity provider',
      );
    }
    let keys: KeyObject[];
    try {
      keys = verificationKeys(config.signingCertificates);
    } catch {
      throw new SamlRequestError(
        'no usable signing certificate',
        messages.failed,
      );
    }
    let signedRoot: Element | null = null;
    let lastError: SamlRequestError | null = null;
    for (const key of keys) {
      try {
        if (inbound.binding === 'redirect') {
          assertNoXmlSignature(root);
          verifyRedirectSignature(inbound.query, key, messages);
          signedRoot = root;
        } else {
          signedRoot = verifySignedRoot(xml, root, key, messages);
        }
        break;
      } catch (err) {
        if (!(err instanceof SamlRequestError)) throw err;
        lastError = err;
        // An unsigned message fails the same way with every key.
        if (err.publicMessage === messages.unsigned) break;
      }
    }
    if (!signedRoot) throw lastError!;
    const message = read(signedRoot);
    if (message.id !== unsigned.id || message.issuer !== unsigned.issuer) {
      throw new SamlRequestError(
        'the signed message is not the one presented',
        messages.failed,
      );
    }
    const sloUrl = spEndpoints(this.baseUrl(), realm.name, idp.alias).sloUrl;
    if (message.destination !== sloUrl) {
      throw new SamlRequestError(
        `Destination ${q(message.destination)} is not ${q(sloUrl)}`,
        'The logout message is not for this service provider',
      );
    }
    return message;
  }

  private timeOf(value: string | null, what: string): number {
    const time =
      value && XS_DATE_TIME.test(value)
        ? Date.parse(/(Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}Z`)
        : NaN;
    if (Number.isNaN(time)) {
      throw new SamlRequestError(
        `${what} ${q(value)} is not an xs:dateTime`,
        'Invalid logout message',
      );
    }
    return time;
  }

  /** IssueInstant within the provider's clock skew and not too old. */
  private checkIssueInstant(
    value: string | null,
    config: SamlIdpConfig,
  ): number {
    const issued = this.timeOf(value, 'IssueInstant');
    const skew = config.clockSkewSeconds * 1000;
    const now = Date.now();
    if (
      issued > now + skew ||
      issued < now - LOGOUT_REQUEST_MAX_AGE_MS - skew
    ) {
      throw new SamlRequestError(
        `IssueInstant ${q(value)} is outside the accepted window`,
        'The logout message has expired or is not yet valid',
      );
    }
    return issued;
  }

  /** A signed message to the IdP's SLO URL, in its SLO binding. */
  private send(
    res: Response,
    config: SamlIdpConfig,
    parameter: SamlParameter,
    xml: string,
    id: string,
    relayState: string | null,
    privateKeyPem: string,
  ): void {
    const url = config.sloUrl!;
    res.setHeader('Cache-Control', 'no-store');
    if (config.sloBinding === 'post') {
      const nonce = this.crypto.generateSecret(16);
      res.setHeader('Content-Security-Policy', postBindingCsp(url, nonce));
      res.type('html').send(
        postBindingPage({
          url,
          parameter,
          xml: signEnveloped(xml, id, privateKeyPem),
          relayState,
          nonce,
          title: 'Signing out…',
          noscript: 'Continue to sign out.',
        }),
      );
      return;
    }
    res.redirect(
      302,
      redirectBindingUrl({
        url,
        parameter,
        xml,
        relayState,
        privateKeyPem,
      }),
    );
  }

  /** Deletes logouts the IdP never answered. */
  @Interval(300_000) // every 5 minutes
  async cleanupExpired(): Promise<void> {
    if (!this.leader.isLeader()) return;
    await this.prisma.pendingAction.deleteMany({
      where: { type: SAML_BROKER_LOGOUT_TYPE, expiresAt: { lt: new Date() } },
    });
  }
}
