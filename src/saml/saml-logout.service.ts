import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { Response } from 'express';
import type { Prisma, Realm, SamlServiceProvider } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';
import {
  MAX_XML_SIZE,
  SamlIdpService,
  decodeSamlRequest,
  signingAlgorithmName,
  type IssuedSamlResponse,
} from './saml-idp.service.js';
import {
  SamlRequestError,
  assertNoXmlSignature,
  parseStrictXml,
  q,
  spVerificationKey,
  verifyRedirectSignature,
  verifySignedRoot,
  type RedirectQuery,
  type SignatureMessages,
} from './saml-request-verifier.js';
import {
  STATUS_PARTIAL_LOGOUT,
  STATUS_REQUESTER,
  STATUS_SUCCESS,
  STATUS_UNKNOWN_PRINCIPAL,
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
} from './saml-messages.js';
import {
  SamlBrokerLogoutService,
  type UpstreamSamlSession,
} from '../broker/saml/saml-broker-logout.service.js';

/** `PendingAction.type` of a Single Logout in progress. */
export const SAML_LOGOUT_TYPE = 'saml_logout';
/** How long a Single Logout may take, all service providers included. */
const SAML_LOGOUT_TTL_MS = 10 * 60 * 1000;
/** Binds a Single Logout in progress to the browser it runs in. */
export const SAML_LOGOUT_COOKIE = 'IDENPLANE_SAML_LOGOUT';

const LOGOUT_REQUEST_SIGNATURE: SignatureMessages = {
  unsigned: 'LogoutRequest is not signed',
  failed: 'LogoutRequest signature validation failed',
};
const LOGOUT_RESPONSE_SIGNATURE: SignatureMessages = {
  unsigned: 'LogoutResponse is not signed',
  failed: 'LogoutResponse signature validation failed',
};

/** A SAML logout message as it arrived, per binding. */
export type SamlInboundLogout =
  | { binding: 'redirect'; query: RedirectQuery }
  | {
      binding: 'post';
      samlRequest?: string;
      samlResponse?: string;
      relayState?: string;
    };

/** A service provider the logout still has to reach. */
interface LogoutTarget {
  spId: string;
  nameId: string;
  nameIdFormat: string;
  sessionIndex: string;
}

/**
 * A Single Logout in progress (`pending_actions.data`). `step` counts the
 * transitions; each one is a conditional update on it, so a step runs once
 * even when two requests race.
 */
interface LogoutState {
  realmId: string;
  step: number;
  /** sha256 of the browser-binding cookie. */
  bindingHash: string;
  /** The SP whose LogoutRequest started it; null when the IdP did. */
  initiator: {
    spId: string;
    requestId: string;
    relayState: string | null;
    nameId: string;
    sessionIndexes: string[];
  } | null;
  /** Whether the browser's session was looked at (and ended) yet. */
  resolved: boolean;
  /** A status for the initiator other than Success (the session was kept). */
  refusal: { status: string; subStatus: string | null } | null;
  queue: LogoutTarget[];
  /** The LogoutRequest sent last, waiting for its LogoutResponse. */
  current: { spId: string; requestId: string } | null;
  /** Some service provider did not confirm its logout. */
  partial: boolean;
  /**
   * The SAML identity provider the ended session came from (Idenplane as
   * its SP), told last, before the initiator's LogoutResponse.
   */
  upstream?: UpstreamSamlSession | null;
}

/**
 * A Single Logout run: the token that names it (sent to participants as
 * RelayState) and, when this response just created it, the value of the
 * binding cookie it sets (the request does not carry that cookie yet).
 */
export interface LogoutRun {
  token: string;
  binding?: string;
}

/** Where the browser goes next. */
type Outbound =
  | { kind: 'redirect'; url: string }
  | { kind: 'post'; url: string; html: string; csp: string };

/**
 * SAML Single Logout (SAML profiles §4.4), Idenplane as the IdP, over the
 * front channel (HTTP-Redirect and HTTP-POST bindings).
 *
 * Every SAML sign-in records the service provider as a participant of the
 * browser's SSO session, with the NameID and SessionIndex it was sent
 * ({@link recordParticipant}). A logout starts at a service provider (its
 * LogoutRequest) or at Idenplane ({@link startIdpInitiated}); the browser
 * session ends, then the browser visits every other participant with a
 * LogoutRequest, one after the other, each coming back with its
 * LogoutResponse; last, the initiator gets its LogoutResponse (or the
 * browser lands on the signed-out page).
 *
 * The run is one `pending_actions` row reached by an opaque token (the
 * RelayState sent to the participants) and bound to the browser by a
 * cookie. Messages are checked like AuthnRequests: strict XML, the
 * service provider's signature when it has a certificate, IssueInstant,
 * Destination, a single use per request ID; a LogoutResponse must answer
 * the LogoutRequest this run sent last, from the provider it was sent to.
 */
@Injectable()
export class SamlLogoutService {
  private readonly logger = new Logger(SamlLogoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly lookups: CachedLookupsService,
    private readonly idp: SamlIdpService,
    @Optional() private readonly brokerLogout?: SamlBrokerLogoutService,
  ) {}

  // ─── SESSION PARTICIPANTS ──────────────────────────────

  /** The SessionIndex a session already gave the service provider. */
  async sessionIndexFor(
    loginSessionId: string,
    spId: string,
  ): Promise<string | undefined> {
    const row = await this.prisma.samlSessionParticipant.findUnique({
      where: { loginSessionId_spId: { loginSessionId, spId } },
      select: { sessionIndex: true },
    });
    return row?.sessionIndex;
  }

  /** Records that the session signed in to the SP with this response. */
  async recordParticipant(
    loginSessionId: string,
    sp: SamlServiceProvider,
    issued: IssuedSamlResponse,
  ): Promise<void> {
    const data = {
      nameId: issued.nameId,
      nameIdFormat: issued.nameIdFormat,
      sessionIndex: issued.sessionIndex,
    };
    try {
      await this.prisma.samlSessionParticipant.upsert({
        where: { loginSessionId_spId: { loginSessionId, spId: sp.id } },
        create: { loginSessionId, spId: sp.id, ...data },
        update: data,
      });
    } catch (err) {
      // The session ended meanwhile (foreign key), or two sign-ins raced
      // (unique index): neither stops the sign-in; Single Logout of this SP
      // is then only as good as its own session.
      this.logger.warn(
        `Could not record SAML session participant ${q(sp.entityId)}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Whether the browser session has a service provider to log out over
   * the front channel; then the account sign-out goes through
   * {@link startIdpInitiated}.
   */
  async hasFrontchannelParticipants(sessionToken: string): Promise<boolean> {
    const count = await this.prisma.samlSessionParticipant.count({
      where: {
        loginSession: { tokenHash: this.crypto.sha256(sessionToken) },
        sp: { enabled: true, frontchannelLogout: true, sloUrl: { not: null } },
      },
    });
    return count > 0;
  }

  // ─── ENDPOINTS ─────────────────────────────────────────

  /** The Destinations a logout message to this realm may name. */
  sloEndpoints(realm: Realm): string[] {
    const sso = this.idp.ssoEndpoint(realm);
    return [sso, `${sso}/logout`];
  }

  private cookieOptions(realm: Realm) {
    return {
      httpOnly: true,
      secure: true, // localhost is a secure context
      // Lax: service providers send the browser here from other sites.
      sameSite: 'lax' as const,
      path: `/realms/${realm.name}/protocol/saml`,
    };
  }

  // ─── INBOUND MESSAGES ──────────────────────────────────

  /** A refusal for any failure; the details are logged. */
  private refusal(err: unknown, what: string): Error {
    if (err instanceof BadRequestException) return err;
    if (err instanceof SamlRequestError) {
      this.logger.warn(`SAML ${what} refused: ${err.reason}`);
      return new BadRequestException(err.publicMessage);
    }
    return err as Error;
  }

  /** The decoded, strictly parsed root of a SAMLRequest or SAMLResponse. */
  private async parse(
    encoded: string,
  ): Promise<{ xml: string; root: Element }> {
    const xml = await decodeSamlRequest(encoded);
    if (xml.length > MAX_XML_SIZE) {
      throw new BadRequestException('The SAML message is too large');
    }
    const doc = parseStrictXml(xml);
    return { xml, root: doc.documentElement };
  }

  /**
   * Verifies the service provider's signature, when it has a certificate,
   * and returns the root element to read the fields from.
   */
  private verified(
    sp: SamlServiceProvider,
    inbound: SamlInboundLogout,
    parsed: { xml: string; root: Element },
    messages: SignatureMessages,
  ): Element {
    if (inbound.binding === 'redirect') {
      assertNoXmlSignature(parsed.root);
      if (sp.certificate) {
        verifyRedirectSignature(
          inbound.query,
          spVerificationKey(sp.certificate),
          messages,
        );
      }
      return parsed.root;
    }
    if (!sp.certificate) return parsed.root;
    return verifySignedRoot(
      parsed.xml,
      parsed.root,
      spVerificationKey(sp.certificate),
      messages,
    );
  }

  private checkDestination(realm: Realm, destination: string | null): void {
    if (destination === null) return;
    if (!this.sloEndpoints(realm).includes(destination)) {
      throw new SamlRequestError(
        `Destination ${q(destination)} is not this realm's logout endpoint`,
        'Logout message Destination does not match this endpoint',
      );
    }
  }

  /**
   * A LogoutRequest from a service provider: checked, then recorded as a
   * new Single Logout run bound to this browser.
   */
  async receiveLogoutRequest(
    realm: Realm,
    inbound: SamlInboundLogout,
    res: Response,
  ): Promise<LogoutRun> {
    const encoded =
      inbound.binding === 'redirect'
        ? inbound.query.samlRequest
        : inbound.samlRequest;
    const relayState =
      (inbound.binding === 'redirect'
        ? inbound.query.relayState
        : inbound.relayState) ?? null;
    if (!encoded) throw new BadRequestException('Missing SAMLRequest');
    let sp: SamlServiceProvider | null;
    let request: SamlLogoutRequest;
    try {
      const parsed = await this.parse(encoded);
      const unsigned = readLogoutRequest(parsed.root);
      sp = await this.idp.findSpByEntityId(realm.id, unsigned.issuer);
      if (!sp || !sp.enabled) {
        throw new BadRequestException(
          `Unknown or disabled SAML service provider: ${unsigned.issuer}`,
        );
      }
      request = readLogoutRequest(
        this.verified(sp, inbound, parsed, LOGOUT_REQUEST_SIGNATURE),
      );
      if (request.issuer !== sp.entityId || request.id !== unsigned.id) {
        throw new SamlRequestError(
          'the signed LogoutRequest is not the one presented',
          LOGOUT_REQUEST_SIGNATURE.failed,
        );
      }
      this.idp.checkIssueInstant(request, 'LogoutRequest');
      this.checkDestination(realm, request.destination);
      if (request.notOnOrAfter !== null) {
        const until = Date.parse(request.notOnOrAfter);
        if (
          Number.isNaN(until) ||
          until + this.idp.clockSkewSeconds() * 1000 <= Date.now()
        ) {
          throw new SamlRequestError(
            `NotOnOrAfter ${q(request.notOnOrAfter)} has passed`,
            'LogoutRequest has expired or is not yet valid',
          );
        }
      }
    } catch (err) {
      throw this.refusal(err, 'LogoutRequest');
    }
    // Last: a request is used up only once it has passed every other check.
    await this.idp.claimRequestId(sp, request, 'LogoutRequest');

    return this.createRun(
      realm,
      {
        spId: sp.id,
        requestId: request.id,
        relayState:
          typeof relayState === 'string' && relayState.length <= 1024
            ? relayState
            : null,
        nameId: request.nameId,
        sessionIndexes: request.sessionIndexes,
      },
      res,
    );
  }

  /**
   * A LogoutResponse from a participant: it must answer the LogoutRequest
   * the run (named by its RelayState) sent last, from that provider.
   */
  async receiveLogoutResponse(
    realm: Realm,
    inbound: SamlInboundLogout,
  ): Promise<LogoutRun> {
    const encoded =
      inbound.binding === 'redirect'
        ? inbound.query.samlResponse
        : inbound.samlResponse;
    const token =
      inbound.binding === 'redirect'
        ? inbound.query.relayState
        : inbound.relayState;
    if (!encoded) throw new BadRequestException('Missing SAMLResponse');
    const run =
      typeof token === 'string' ? await this.findRun(realm, token) : null;
    if (!run?.state.current) {
      throw new BadRequestException(
        'This logout has expired or was already completed',
      );
    }
    const { current } = run.state;
    const sp = await this.prisma.samlServiceProvider.findFirst({
      where: { id: current.spId, realmId: realm.id },
    });
    if (!sp) {
      throw new BadRequestException(
        'This logout has expired or was already completed',
      );
    }
    let response: SamlLogoutResponse;
    try {
      const parsed = await this.parse(encoded);
      const unsigned = readLogoutResponse(parsed.root);
      if (unsigned.issuer !== sp.entityId) {
        throw new SamlRequestError(
          `LogoutResponse Issuer ${q(unsigned.issuer)} is not ${q(sp.entityId)}, the service provider asked`,
          'Unexpected LogoutResponse issuer',
        );
      }
      response = readLogoutResponse(
        this.verified(sp, inbound, parsed, LOGOUT_RESPONSE_SIGNATURE),
      );
      if (response.issuer !== sp.entityId || response.id !== unsigned.id) {
        throw new SamlRequestError(
          'the signed LogoutResponse is not the one presented',
          LOGOUT_RESPONSE_SIGNATURE.failed,
        );
      }
      if (response.inResponseTo !== current.requestId) {
        throw new SamlRequestError(
          `InResponseTo ${q(response.inResponseTo)} is not ${q(current.requestId)}`,
          'LogoutResponse does not answer this logout',
        );
      }
      this.idp.checkIssueInstant(response, 'LogoutResponse');
      this.checkDestination(realm, response.destination);
    } catch (err) {
      throw this.refusal(err, 'LogoutResponse');
    }

    const success = response.statusCode === STATUS_SUCCESS;
    if (!success) {
      this.logger.warn(
        `SAML logout at ${q(sp.entityId)} answered ${q(response.statusCode)}`,
      );
    }
    // The conditional update on `step` is the single-use check of the
    // response (its InResponseTo can be answered once).
    const saved = await this.save(run, {
      ...run.state,
      current: null,
      partial: run.state.partial || !success,
    });
    if (!saved) {
      throw new BadRequestException(
        'This logout has expired or was already completed',
      );
    }
    return { token: token! };
  }

  /**
   * A logout started at Idenplane (the account sign-out, or a link to
   * `/protocol/saml/logout`). Null when the browser has no session.
   */
  async startIdpInitiated(
    realm: Realm,
    sessionToken: string | undefined,
    res: Response,
  ): Promise<LogoutRun | null> {
    if (!sessionToken) return null;
    return this.createRun(realm, null, res);
  }

  // ─── THE RUN ───────────────────────────────────────────

  private async createRun(
    realm: Realm,
    initiator: LogoutState['initiator'],
    res: Response,
  ): Promise<LogoutRun> {
    // Random handles, not credentials: the run's name and the browser
    // binding (only their hashes are stored).
    const token = randomBytes(32).toString('hex');
    const binding = randomBytes(32).toString('hex');
    const state: LogoutState = {
      realmId: realm.id,
      step: 0,
      bindingHash: this.crypto.sha256(binding),
      initiator,
      resolved: false,
      refusal: null,
      queue: [],
      current: null,
      partial: false,
    };
    await this.prisma.pendingAction.create({
      data: {
        tokenHash: this.crypto.sha256(token),
        type: SAML_LOGOUT_TYPE,
        data: state as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + SAML_LOGOUT_TTL_MS),
      },
    });
    res.cookie(SAML_LOGOUT_COOKIE, binding, {
      ...this.cookieOptions(realm),
      maxAge: SAML_LOGOUT_TTL_MS,
    });
    return { token, binding };
  }

  private async findRun(
    realm: Realm,
    token: string,
  ): Promise<{ id: string; state: LogoutState } | null> {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
      return null;
    }
    const row = await this.prisma.pendingAction.findUnique({
      where: { tokenHash: this.crypto.sha256(token) },
    });
    if (!row || row.type !== SAML_LOGOUT_TYPE) return null;
    const state = row.data as unknown as LogoutState;
    if (state.realmId !== realm.id || row.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    return { id: row.id, state };
  }

  /** Moves the run one step on; false when another request moved it first. */
  private async save(
    run: { id: string; state: LogoutState },
    next: LogoutState,
  ): Promise<boolean> {
    const { count } = await this.prisma.pendingAction.updateMany({
      where: {
        id: run.id,
        type: SAML_LOGOUT_TYPE,
        data: { path: ['step'], equals: run.state.step },
      },
      data: {
        data: {
          ...next,
          step: run.state.step + 1,
        } as unknown as Prisma.InputJsonValue,
      },
    });
    if (count === 1) run.state = { ...next, step: run.state.step + 1 };
    return count === 1;
  }

  /**
   * Moves the run on in this browser: ends the session (first time), sends
   * the next LogoutRequest, or, when every participant was visited, the
   * LogoutResponse to the initiator (or the signed-out page).
   */
  async advance(
    realm: Realm,
    token: unknown,
    cookies: Record<string, string | undefined> | undefined,
    res: Response,
    /** The binding cookie this same response just set, if it did. */
    freshBinding?: string,
  ): Promise<void> {
    const run =
      typeof token === 'string' ? await this.findRun(realm, token) : null;
    if (!run) {
      throw new BadRequestException(
        'This logout has expired or was already completed',
      );
    }
    const binding = freshBinding ?? cookies?.[SAML_LOGOUT_COOKIE];
    if (!binding || this.crypto.sha256(binding) !== run.state.bindingHash) {
      throw new ForbiddenException(
        'This logout can only be finished in the browser where it started',
      );
    }
    if (run.state.current) {
      // Waiting for a LogoutResponse; reloading the page changes nothing.
      throw new BadRequestException(
        'This logout is waiting for a service provider to answer',
      );
    }

    if (!run.state.resolved) {
      const next = await this.endSession(realm, run.state, cookies, res);
      if (!(await this.save(run, next))) {
        throw new BadRequestException(
          'This logout has expired or was already completed',
        );
      }
    }

    const [target, ...rest] = run.state.queue;
    if (target) {
      const sp = await this.prisma.samlServiceProvider.findFirst({
        where: { id: target.spId, realmId: realm.id },
      });
      if (!sp?.enabled || !sp.sloUrl) {
        // Gone or turned off meanwhile: not logged out by us, so partial.
        await this.save(run, { ...run.state, queue: rest, partial: true });
        return this.advance(realm, token, cookies, res, freshBinding);
      }
      const requestId = newMessageId();
      if (
        !(await this.save(run, {
          ...run.state,
          queue: rest,
          current: { spId: sp.id, requestId },
        }))
      ) {
        throw new BadRequestException(
          'This logout has expired or was already completed',
        );
      }
      const xml = buildLogoutRequest({
        id: requestId,
        issueInstant: new Date(),
        issuer: this.idp.issuer(realm),
        destination: sp.sloUrl,
        nameId: target.nameId,
        nameIdFormat: target.nameIdFormat,
        sessionIndex: target.sessionIndex,
      });
      return this.send(
        res,
        await this.outbound(
          realm,
          sp,
          'SAMLRequest',
          xml,
          requestId,
          token as string,
        ),
      );
    }

    // Every participant visited. The upstream identity provider the session
    // came from is next; its LogoutResponse brings the browser back here.
    const upstream = run.state.upstream;
    if (upstream && this.brokerLogout) {
      if (!(await this.save(run, { ...run.state, upstream: null }))) {
        throw new BadRequestException(
          'This logout has expired or was already completed',
        );
      }
      const back = `/realms/${realm.name}/protocol/saml/logout?state=${token as string}`;
      if (await this.brokerLogout.startLogout(realm, upstream, back, res)) {
        return;
      }
    }

    // The run is over.
    await this.prisma.pendingAction.deleteMany({ where: { id: run.id } });
    res.clearCookie(SAML_LOGOUT_COOKIE, this.cookieOptions(realm));
    const signedOut = `/realms/${realm.name}/login?signedOut=1`;
    const initiator = run.state.initiator;
    if (!initiator) return this.send(res, { kind: 'redirect', url: signedOut });
    const sp = await this.prisma.samlServiceProvider.findFirst({
      where: { id: initiator.spId, realmId: realm.id },
    });
    if (!sp?.sloUrl)
      return this.send(res, { kind: 'redirect', url: signedOut });

    const status = run.state.refusal ?? {
      status: STATUS_SUCCESS,
      subStatus: run.state.partial ? STATUS_PARTIAL_LOGOUT : null,
    };
    const responseId = newMessageId();
    const xml = buildLogoutResponse({
      id: responseId,
      issueInstant: new Date(),
      issuer: this.idp.issuer(realm),
      destination: sp.sloUrl,
      inResponseTo: initiator.requestId,
      statusCode: status.status,
      subStatusCode: status.subStatus,
    });
    return this.send(
      res,
      await this.outbound(
        realm,
        sp,
        'SAMLResponse',
        xml,
        responseId,
        initiator.relayState,
      ),
    );
  }

  /**
   * The first step in the browser: the session its cookie names ends, unless
   * an initiating SP's LogoutRequest names someone else. Collects the other
   * participants to visit before the session (and its participant rows) go.
   */
  private async endSession(
    realm: Realm,
    state: LogoutState,
    cookies: Record<string, string | undefined> | undefined,
    res: Response,
  ): Promise<LogoutState> {
    const sessionToken = cookies?.[SESSION_COOKIE];
    const session = sessionToken
      ? await this.prisma.loginSession.findUnique({
          where: { tokenHash: this.crypto.sha256(sessionToken) },
          include: { samlParticipants: { include: { sp: true } } },
        })
      : null;
    const next: LogoutState = { ...state, resolved: true };
    if (!session || session.realmId !== realm.id) {
      // Nothing to end: this browser is signed out already.
      return next;
    }
    const initiator = state.initiator;
    if (initiator) {
      const participant = session.samlParticipants.find(
        (p) => p.spId === initiator.spId,
      );
      const matches =
        !!participant &&
        participant.nameId === initiator.nameId &&
        (initiator.sessionIndexes.length === 0 ||
          initiator.sessionIndexes.includes(participant.sessionIndex));
      if (!matches) {
        this.logger.warn(
          `SAML LogoutRequest ${q(initiator.requestId)} names a subject this browser's session did not sign in to that service provider; the session is kept`,
        );
        return {
          ...next,
          refusal: {
            status: STATUS_REQUESTER,
            subStatus: STATUS_UNKNOWN_PRINCIPAL,
          },
        };
      }
    }
    next.queue = session.samlParticipants
      .filter(
        (p) =>
          p.spId !== initiator?.spId &&
          p.sp.enabled &&
          p.sp.frontchannelLogout &&
          !!p.sp.sloUrl,
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((p) => ({
        spId: p.spId,
        nameId: p.nameId,
        nameIdFormat: p.nameIdFormat,
        sessionIndex: p.sessionIndex,
      }));
    next.upstream =
      (await this.brokerLogout?.upstreamOf(realm, sessionToken)) ?? null;
    await this.prisma.loginSession.deleteMany({ where: { id: session.id } });
    res.clearCookie(SESSION_COOKIE, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: `/realms/${realm.name}`,
    });
    this.logger.log(
      `SAML Single Logout ended a session in realm ${q(realm.name)}; ${next.queue.length} other service provider(s) to log out`,
    );
    return next;
  }

  /** A signed message to a service provider's SLO URL, in its binding. */
  private async outbound(
    realm: Realm,
    sp: SamlServiceProvider,
    parameter: SamlParameter,
    xml: string,
    id: string,
    relayState: string | null,
  ): Promise<Outbound> {
    const key = await this.lookups.activeSigningKey(realm.id);
    if (!key) throw new BadRequestException('Realm has no active signing key');
    const algorithm = signingAlgorithmName(sp.signatureAlgorithm);
    const url = sp.sloUrl!;
    if (sp.sloBinding === 'post') {
      const nonce = this.crypto.generateSecret(16);
      return {
        kind: 'post',
        url,
        csp: postBindingCsp(url, nonce),
        html: postBindingPage({
          url,
          parameter,
          xml: signEnveloped(xml, id, key.privateKey, algorithm),
          relayState,
          nonce,
          title: 'Signing out…',
          noscript: 'Continue to sign out.',
        }),
      };
    }
    return {
      kind: 'redirect',
      url: redirectBindingUrl({
        url,
        parameter,
        xml,
        relayState,
        privateKeyPem: key.privateKey,
        algorithm,
      }),
    };
  }

  private send(res: Response, out: Outbound): void {
    res.setHeader('Cache-Control', 'no-store');
    if (out.kind === 'redirect') {
      res.redirect(302, out.url);
      return;
    }
    res.setHeader('Content-Security-Policy', out.csp);
    res.type('html').send(out.html);
  }
}
