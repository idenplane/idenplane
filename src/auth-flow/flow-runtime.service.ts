import { mcpKind } from '../mcp/mcp-config.js';
import { randomBytes } from 'node:crypto';
import {
  HttpException,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuthenticationFlow, Client, Realm, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { loadEffectiveRoles } from '../roles/effective-roles.js';
import { LoginService } from '../login/login.service.js';
import {
  rememberMfaRestart,
  validatedMfaRequest,
} from '../login/hosted-oauth.js';
import { SessionIssuer } from '../login/session-issuer.service.js';
import {
  PostAuthService,
  authorizationError,
} from '../login/post-auth.service.js';
import { PrimaryAuthGatesService } from '../login/primary-auth-gates.service.js';
import { SecondFactorVerifier } from '../login/second-factor-verifier.service.js';
import type { AuthorizationFormPost } from '../oauth/authorization-response.js';
import { OAuthService } from '../oauth/oauth.service.js';
import { StepUpService } from '../step-up/step-up.service.js';
import { WebAuthnService } from '../webauthn/webauthn.service.js';
import {
  MfaService,
  MFA_ENROLLMENT_TTL_SECONDS,
  type MfaEnrollmentData,
  webAuthnCountsAsSecondFactor,
} from '../mfa/mfa.service.js';
import { SmsOtpError, SmsOtpService } from '../sms/sms-otp.service.js';
import { EventsService } from '../events/events.service.js';
import { LoginEventType } from '../events/event-types.js';
import { loginEventDetails } from '../events/login-event-details.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import { CsrfService } from '../common/csrf/csrf.service.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { ACR_MFA, riskStepUpAcr, satisfiesAcr } from '../authn-core/acr.js';
import {
  UNMET_AUTHENTICATION_REQUIREMENTS,
  isEnforceAcrOnFreshLoginEnabled,
  loginFormParamKeys,
} from '../authn-core/acr-enforcement.js';
import {
  AUTHN_TXN_COOKIE,
  MFA_ENROLLMENT_COOKIE,
  WEBAUTHN_LOGIN_COOKIE,
} from '../authn-core/cookies.js';
import {
  OAUTH_FORM_PARAM_KEYS,
  pickOAuthParams,
  type AuthorizeParams,
} from '../authn-core/oauth-params.js';
import {
  STEP_ENDPOINT,
  type LoginEndpoint,
  type StepOutcome,
} from '../authn-core/flow-contracts.js';
import {
  acrFromClaimsParam,
  acrFromReceipts,
  amrFromReceipts,
  computeTargetAcr,
  essentialAcrFromClaimsParam,
  meetsAcr,
} from '../authn-core/flow-assurance.js';
import { isAuthFlowRuntimeEnabled } from './auth-flow-runtime.js';
import {
  FlowBindingResolver,
  type FlowBindingResolution,
} from './flow-binding.resolver.js';
import {
  FlowGraph,
  evaluateFlowCondition,
  runtimeSteps,
  type ConditionContext,
  type RuntimeStep,
} from './flow-graph.js';
import {
  AUTHN_TXN_TTL_MS,
  AuthnTransactionStore,
  type AuthnTxn,
  type AuthnTxnState,
  type SyntheticStep,
} from './authn-transaction.store.js';
import {
  FlowStepHandlers,
  type EmailOtpStepInput,
  type MagicLinkStepInput,
  type PasswordStepInput,
  type PluginStepInput,
  type SocialStepInput,
  type TotpStepInput,
  type WebAuthnStepInput,
} from './flow-step-handlers.service.js';
import { EmailOtpError, EmailOtpService } from './email-otp.service.js';
import {
  FlowMagicLinkError,
  MagicLinkService,
} from '../magic-link/magic-link.service.js';
import { BrokerService } from '../broker/broker.service.js';
import { MAX_EMAIL_STEP_EXPIRY_SECONDS } from './flow-validator.js';
import {
  LoginCaptchaService,
  LoginCaptchaUnavailableException,
  captchaTokenFrom,
  hostedPageHostname,
} from '../captcha/login-captcha.service.js';
import {
  captchaCspSources,
  captchaProviderWidget,
  type CaptchaWidget,
} from '../captcha/captcha-config.js';
import { serverText } from '../theme/server-messages.js';
import { amrOfSecondFactor } from '../authn-core/auth-context.js';
import {
  PluginManagerService,
  authProviderFields,
} from '../plugins/plugin-manager.service.js';

/** A submission to one of the existing login endpoints. */
export type FlowSubmission =
  | ({
      endpoint: 'password';
      rememberMe: boolean;
      deviceFingerprint: string | null;
      /** The form's client_id: only used when no transaction exists yet. */
      clientId?: string;
      /** The form's OAuth fields: only used to restart the login. */
      form: Record<string, string | undefined>;
    } & PasswordStepInput)
  | ({ endpoint: 'totp' } & TotpStepInput)
  | ({ endpoint: 'webauthn'; clientId?: string } & WebAuthnStepInput)
  | ({ endpoint: 'email_otp' } & EmailOtpStepInput)
  | ({ endpoint: 'magic_link' } & MagicLinkStepInput)
  | ({ endpoint: 'social' } & SocialStepInput)
  | ({ endpoint: 'plugin' } & PluginStepInput);

/**
 * Endpoints that exist only for a flow step and are bound to the browser's
 * transaction: without one they never fall back to the built-in login.
 */
const FLOW_ONLY_ENDPOINTS: ReadonlySet<LoginEndpoint> = new Set([
  'email_otp',
  'magic_link',
  'social',
  'plugin',
]);

/** Sign-in links one transaction may send, and the wait between two. */
export const MAX_MAGIC_LINK_SENDS = 3;
export const MAGIC_LINK_RESEND_COOLDOWN_SECONDS = 30;

/** What the browser gets back; rendered per endpoint (redirect or JSON). */
type Reply =
  | {
      kind: 'redirect';
      url: string;
      /** Shown on the login page the redirect leads to (see LOGIN_NOTICES). */
      notice?: LoginNotice;
    }
  | { kind: 'formPost'; formPost: AuthorizationFormPost }
  | { kind: 'error'; status: number; title: string; message: string };

interface ActiveTxn {
  txn: AuthnTxn;
  flow: AuthenticationFlow;
  graph: FlowGraph;
}

type Loaded =
  | { kind: 'none' }
  | { kind: 'active'; active: ActiveTxn }
  | { kind: 'reply'; reply: Reply };

/** Failed answers a transaction tolerates before the login starts over. */
export const MAX_FLOW_FAILURES = 5;

/** Ids of the steps the runtime adds after the flow. */
const ASSURANCE_STEP_PREFIX = '__assurance_';
const ASSURANCE_ENROL = `${ASSURANCE_STEP_PREFIX}enrol`;

const MISCONFIGURED_MESSAGE = serverText('msgFlowMisconfigured');
const UNEXPECTED_STEP_MESSAGE = serverText('msgFlowUnexpectedStep');
const CONCURRENT_MESSAGE = serverText('msgFlowConcurrent');
/**
 * A password posted on a step the login page renders without a password
 * form (`passwordFormHidden`): a theme that ignores the flag showed one.
 */
const NO_PASSWORD_STEP_MESSAGES: Readonly<Partial<Record<string, string>>> = {
  webauthn: serverText('msgFlowPasskeyStep'),
  social: serverText('msgFlowSocialStep'),
};
const OTHER_BROWSER_MESSAGE = serverText('msgFlowOtherBrowser');
const LINK_SENT_MESSAGE = serverText('msgFlowLinkSent');

/**
 * Why a login started again, shown on the login page. The browser carries
 * only the code (cookie IDENPLANE_LOGIN_NOTICE), never the text, because a
 * restart goes through `/auth`, which relays nothing but OAuth parameters.
 */
export const LOGIN_NOTICES = {
  expired: serverText('msgSignInExpiredAgain'),
  invalid: serverText('noticeInvalid'),
  flow_changed: serverText('noticeFlowChanged'),
  failed: serverText('noticeFailed'),
  locked: serverText('noticeLocked'),
  too_many_failures: serverText('noticeTooManyFailures'),
  user_mismatch: serverText('noticeUserMismatch'),
  not_set_up: serverText('noticeNotSetUp'),
} as const;
export type LoginNotice = keyof typeof LOGIN_NOTICES;
const LOGIN_NOTICE_COOKIE = 'IDENPLANE_LOGIN_NOTICE';

/**
 * The custom authentication-flow runtime. Behind the existing login
 * endpoints (themes hard-code their form actions), it drives a login
 * through the flow the binding resolver selects:
 *
 * - **Transaction.** A login transaction is server-side state (see
 *   AuthnTransactionStore) pointed to by the `IDENPLANE_AUTHN_TXN` cookie.
 *   The flow id and version are pinned at start; the OAuth request is taken
 *   from it and never again from a form.
 * - **Dispatch.** Every login POST is first offered to {@link dispatch}. The
 *   endpoint must match the current step, or the transaction fails closed.
 *   Outcomes: `passed` → gates (once, after identification) → advance;
 *   `failed` → the step's fallback, else an error on the same step;
 *   `locked`, a thrown error or another user → the transaction ends.
 * - **Finalisation.** ACR/AMR come only from the receipts. The sign-in must
 *   reach the target ACR (never weaker than the built-in login): assurance
 *   steps or the MFA-enrolment detour are added when it does not. Then the
 *   single-use claim, the session (SessionIssuer), consent and the code.
 *
 * With AUTH_FLOW_RUNTIME_ENABLED off, or for a login the resolver calls
 * `legacy`, every entry point returns false / `{ active: false }` before
 * doing anything, and the built-in login runs unchanged.
 */
@Injectable()
export class FlowRuntimeService {
  private readonly logger = new Logger(FlowRuntimeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly resolver: FlowBindingResolver,
    private readonly store: AuthnTransactionStore,
    private readonly handlers: FlowStepHandlers,
    private readonly gates: PrimaryAuthGatesService,
    private readonly secondFactorVerifier: SecondFactorVerifier,
    private readonly sessionIssuer: SessionIssuer,
    private readonly postAuth: PostAuthService,
    private readonly oauthService: OAuthService,
    private readonly loginService: LoginService,
    private readonly stepUpService: StepUpService,
    private readonly webAuthnService: WebAuthnService,
    private readonly mfaService: MfaService,
    private readonly smsOtp: SmsOtpService,
    private readonly eventsService: EventsService,
    private readonly themeRender: ThemeRenderService,
    private readonly csrfService: CsrfService,
    private readonly emailOtp: EmailOtpService,
    private readonly magicLinks: MagicLinkService,
    private readonly broker: BrokerService,
    @Optional() private readonly loginCaptcha?: LoginCaptchaService,
    @Optional() private readonly plugins?: PluginManagerService,
  ) {}

  // ─── Entry: the authorization endpoint ─────────────────────

  /** Which flow (if any) a login of `client` in `realm` runs. */
  resolveBinding(
    realm: Realm,
    client: Pick<Client, 'authFlowId'> | null,
  ): Promise<FlowBindingResolution> {
    return this.resolver.resolve(realm, client);
  }

  /** The message of the 503 page for a misconfigured binding. */
  static readonly misconfiguredMessage = MISCONFIGURED_MESSAGE;

  /**
   * The ACR the bound flow requires of `user`, for `/auth` to decide whether
   * that user's SSO session may serve a client bound to it. The flow's
   * conditions are evaluated for this user with the same context as at
   * login; `risk.level` is only known during a login, so a step that depends
   * on it counts as required (the user signs in again rather than skip it).
   */
  async ssoRequiredAcr(
    realm: Realm,
    flow: AuthenticationFlow,
    user: User,
    clientId: string,
  ): Promise<string> {
    const graph = graphOf(flow);
    const context = await this.conditionContext(realm, user, {
      oauthParams: { client_id: clientId },
      riskLevel: null,
    });
    // Whether the user has what each step checks, once per kind of check
    // (a social step's depends on its provider).
    const able = new Map<string, boolean>();
    for (const step of graph.steps) {
      const key = attemptKey(step);
      if (!able.has(key)) {
        able.set(key, await this.canAttempt(realm, step, user));
      }
    }
    return graph.requiredAcrFor({
      context,
      unknownFields: SSO_UNKNOWN_CONDITION_FIELDS,
      canAttempt: (step) => able.get(attemptKey(step)) ?? true,
    });
  }

  /**
   * Starts a login transaction for an authorization request that `/auth`
   * has validated, and sends the browser to its first step.
   */
  async beginFromAuthorize(
    realm: Realm,
    flow: AuthenticationFlow,
    query: Record<string, string>,
    req: Request,
    res: Response,
  ): Promise<void> {
    await this.startTransaction(realm, flow, query, req, res);
    res.redirect(302, `/realms/${realm.name}/login`);
  }

  // ─── Entry: the login page ─────────────────────────────────

  /**
   * `GET /login`. Returns false (render the built-in page) when the login
   * is not bound to a flow. Otherwise renders the transaction's current
   * step, starting a transaction when the page carries an OAuth request
   * (validated here exactly as `/auth` does) or when none is active.
   */
  async showLoginPage(
    realm: Realm,
    query: Record<string, string>,
    req: Request,
    res: Response,
  ): Promise<boolean> {
    if (!isAuthFlowRuntimeEnabled()) return false;
    // A realm without custom flows has nothing to resolve, unless this
    // browser still holds a transaction from when it had.
    if (!realm.authFlowsEnabled && !this.txnCookie(req)) return false;
    const messages: PageMessages = {
      error: query['error'] || this.takeNotice(realm, req, res),
      info: query['info'] ?? '',
      // Which form a step with an alternative shows: the password form of
      // a link step's password fallback, or the link form of a password
      // step's link fallback. Display only; the POST decides.
      view: query['password'] ? 'password' : query['link'] ? 'link' : undefined,
      // Show the CAPTCHA widget (captchaOnLogin): the last password attempt
      // left this IP or its account needing one. Display only; every
      // password POST decides again.
      captcha: query['captcha'] === '1',
    };

    if (query['client_id']) {
      const client = await this.findClient(realm, query['client_id']);
      const binding = await this.resolver.resolve(realm, client);
      if (binding.kind === 'legacy') return false;
      if (binding.kind === 'misconfigured') {
        this.renderMisconfigured(realm, binding, req, res);
        return true;
      }
      try {
        await this.oauthService.validateAuthRequest(
          realm,
          query as unknown as AuthorizeParams,
        );
      } catch (err) {
        this.renderError(
          realm,
          {
            kind: 'error',
            status: err instanceof HttpException ? err.getStatus() : 400,
            title: serverText('errorTitleCannotComplete'),
            message: describeError(err),
          },
          req,
          res,
        );
        return true;
      }
      const txn = await this.startTransaction(
        realm,
        binding.flow,
        query,
        req,
        res,
      );
      await this.renderStep(
        realm,
        { txn, flow: binding.flow, graph: graphOf(binding.flow) },
        messages,
        req,
        res,
      );
      return true;
    }

    const loaded = await this.load(realm, req, res);
    if (loaded.kind === 'reply') {
      this.send('page', realm, loaded.reply, req, res);
      return true;
    }
    if (loaded.kind === 'active') {
      await this.renderStep(realm, loaded.active, messages, req, res);
      return true;
    }

    // No transaction: a sign-in to the account console (no client).
    const binding = await this.resolver.resolve(realm, null);
    if (binding.kind === 'legacy') return false;
    if (binding.kind === 'misconfigured') {
      this.renderMisconfigured(realm, binding, req, res);
      return true;
    }
    const txn = await this.startTransaction(realm, binding.flow, {}, req, res);
    await this.renderStep(
      realm,
      { txn, flow: binding.flow, graph: graphOf(binding.flow) },
      messages,
      req,
      res,
    );
    return true;
  }

  /** `GET /totp` while a transaction is active; false otherwise. */
  async showTotpPage(
    realm: Realm,
    query: { error?: string; info?: string; method?: string },
    req: Request,
    res: Response,
  ): Promise<boolean> {
    if (!isAuthFlowRuntimeEnabled() || !this.txnCookie(req)) return false;
    const loaded = await this.load(realm, req, res);
    if (loaded.kind === 'none') return false;
    if (loaded.kind === 'reply') {
      this.send('page', realm, loaded.reply, req, res);
      return true;
    }
    const { active } = loaded;
    const step = this.currentStep(active);
    if (!step || step.type !== 'totp' || active.txn.state.enrolling) {
      res.redirect(302, this.pageOf(realm, active, {}));
      return true;
    }
    const userId = active.txn.state.userId as string;
    const factors = await this.mfaService.getEnrolledFactors(userId);
    const hasTotp = factors.includes('totp');
    let hasSms = false;
    let maskedPhone = '';
    if (factors.includes('sms') && SmsOtpService.canDeliver(realm)) {
      const phone = await this.smsOtp.getEnrolledPhone(userId);
      if (phone) {
        hasSms = true;
        maskedPhone = SmsOtpService.maskPhone(phone);
      }
    }
    const csrfToken = this.csrfService.formToken(realm.name, req, res);
    this.themeRender.render(
      res,
      realm,
      'login',
      'totp',
      {
        pageTitle: serverText('pageTitleTwoFactor'),
        error: query.error ?? '',
        info: query.info ?? '',
        csrfToken,
        hasTotp,
        hasSms,
        smsMode: hasSms && (query.method === 'sms' || !hasTotp),
        recoveryOnly: !hasTotp && !hasSms,
        maskedPhone,
      },
      req,
    );
    return true;
  }

  /**
   * `POST /totp/sms` while a transaction is active: texts a code to the
   * identified user, bound to this transaction. False otherwise.
   */
  async sendSmsCode(
    realm: Realm,
    req: Request,
    res: Response,
  ): Promise<boolean> {
    if (!isAuthFlowRuntimeEnabled() || !this.txnCookie(req)) return false;
    const loaded = await this.load(realm, req, res);
    if (loaded.kind === 'none') return false;
    if (loaded.kind === 'reply') {
      this.send('page', realm, loaded.reply, req, res);
      return true;
    }
    const { active } = loaded;
    const step = this.currentStep(active);
    if (!step || step.type !== 'totp' || active.txn.state.enrolling) {
      await this.end(active.txn.id, realm, res);
      this.send('page', realm, this.unexpectedStep(), req, res);
      return true;
    }
    const userId = active.txn.state.userId as string;
    try {
      const sent = await this.smsOtp.sendCode({
        realm,
        userId,
        purpose: 'login',
        binding: active.txn.id,
        ip: resolveClientIp(req),
      });
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.MFA_CHALLENGE,
        userId,
        ipAddress: resolveClientIp(req),
      });
      res.redirect(
        `/realms/${realm.name}/totp?method=sms&info=${encodeURIComponent(serverText('msgCodeSentTo', sent.maskedPhone))}`,
      );
    } catch (err) {
      if (!(err instanceof SmsOtpError)) throw err;
      res.redirect(
        `/realms/${realm.name}/totp?method=sms&error=${encodeURIComponent(err.message)}`,
      );
    }
    return true;
  }

  /**
   * `POST /webauthn/authenticate/options`: inside a transaction, the
   * challenge is for the identified user (whatever the body says).
   */
  async passkeyChallengeUser(
    realm: Realm,
    req: Request,
  ): Promise<{ active: false } | { active: true; userId?: string }> {
    if (!isAuthFlowRuntimeEnabled()) return { active: false };
    const token = this.txnCookie(req);
    if (!token) return { active: false };
    const found = await this.store.find(token);
    if (found.status !== 'active' || found.txn.state.realmId !== realm.id) {
      return { active: false };
    }
    return { active: true, userId: found.txn.state.userId ?? undefined };
  }

  // ─── Email and link steps, social redirects ────────────────

  /**
   * `POST /login/email-otp/send` while a transaction's current step is an
   * `email_otp` step: emails a code to the identified user, bound to this
   * transaction. False when no transaction is active.
   */
  async sendEmailOtp(
    realm: Realm,
    req: Request,
    res: Response,
  ): Promise<boolean> {
    if (!isAuthFlowRuntimeEnabled() || !this.txnCookie(req)) return false;
    const loaded = await this.load(realm, req, res);
    if (loaded.kind === 'none') return false;
    if (loaded.kind === 'reply') {
      this.send('page', realm, loaded.reply, req, res);
      return true;
    }
    const { active } = loaded;
    const step = this.currentStep(active);
    if (
      !step ||
      step.type !== 'email_otp' ||
      active.txn.state.enrolling ||
      !active.txn.state.userId
    ) {
      await this.end(active.txn.id, realm, res);
      this.send('page', realm, this.unexpectedStep(), req, res);
      return true;
    }
    const user = await this.loginService.findUserById(active.txn.state.userId);
    if (!user || !user.enabled) {
      await this.end(active.txn.id, realm, res);
      this.send(
        'page',
        realm,
        this.restartReply(realm, active.txn.state, 'failed'),
        req,
        res,
      );
      return true;
    }
    const otpLength = step.config?.['otpLength'];
    const expiry = step.config?.['expirySeconds'];
    try {
      const sent = await this.emailOtp.send({
        realm,
        user,
        binding: active.txn.id,
        length: typeof otpLength === 'number' ? otpLength : undefined,
        expirySeconds: this.linkExpiry(
          active,
          typeof expiry === 'number' ? expiry : 300,
        ),
      });
      void this.eventsService.recordLoginEvent({
        realmId: realm.id,
        type: LoginEventType.MFA_CHALLENGE,
        userId: user.id,
        ipAddress: resolveClientIp(req),
      });
      res.redirect(
        302,
        this.pageOf(realm, active, {
          info: serverText('msgCodeSentTo', sent.maskedEmail),
        }),
      );
    } catch (err) {
      if (!(err instanceof EmailOtpError)) throw err;
      if (err.code === 'locked') {
        await this.end(active.txn.id, realm, res);
        this.send(
          'page',
          realm,
          this.restartReply(realm, active.txn.state, 'locked'),
          req,
          res,
        );
        return true;
      }
      res.redirect(302, this.pageOf(realm, active, { error: err.message }));
    }
    return true;
  }

  /**
   * `POST /login/magic-link/send`: emails a sign-in link for this
   * transaction, on a `magic_link` step (or, declining the current step, on
   * its direct `magic_link` fallback). Before identification the page says
   * the same whether or not an account has that address. False when no
   * transaction is active.
   */
  async sendMagicLink(
    realm: Realm,
    body: { email?: string },
    req: Request,
    res: Response,
  ): Promise<boolean> {
    if (!isAuthFlowRuntimeEnabled() || !this.txnCookie(req)) return false;
    const loaded = await this.load(realm, req, res);
    if (loaded.kind === 'none') return false;
    if (loaded.kind === 'reply') {
      this.send('page', realm, loaded.reply, req, res);
      return true;
    }
    const reply = await this.sendMagicLinkActive(
      realm,
      loaded.active,
      body,
      req,
      res,
    );
    this.send('page', realm, reply, req, res);
    return true;
  }

  private async sendMagicLinkActive(
    realm: Realm,
    active: ActiveTxn,
    body: { email?: string },
    req: Request,
    res: Response,
  ): Promise<Reply> {
    const state: AuthnTxnState = structuredClone(active.txn.state);
    const step = this.stepOrDeclineTo(
      active,
      state,
      (s) => s.type === 'magic_link',
    );
    if (step === 'too_many_failures') {
      await this.end(active.txn.id, realm, res);
      return this.restartReply(realm, state, 'too_many_failures');
    }
    if (!step) {
      await this.end(active.txn.id, realm, res);
      return this.unexpectedStep();
    }
    const txn = await this.store.begin(active.txn);
    if (!txn) return this.concurrent();
    const current = { ...active, txn };

    const keep = async (messages: { error?: string; info?: string }) => {
      const committed = await this.store.commit(txn, state);
      if (!committed) return this.concurrent();
      return {
        kind: 'redirect' as const,
        url: this.pageOf(realm, { ...current, txn: committed.txn }, messages),
      };
    };

    const sends = state.magicLinkSends ?? 0;
    if (sends >= MAX_MAGIC_LINK_SENDS) {
      return keep({
        error: serverText('msgTooManyLinks'),
      });
    }
    const lastSent = state.magicLinkSentAt
      ? new Date(state.magicLinkSentAt).getTime()
      : 0;
    if (lastSent + MAGIC_LINK_RESEND_COOLDOWN_SECONDS * 1000 > Date.now()) {
      return keep({
        error: serverText(
          'msgWaitBeforeLink',
          MAGIC_LINK_RESEND_COOLDOWN_SECONDS,
        ),
      });
    }

    const pinned = state.userId
      ? await this.loginService.findUserById(state.userId)
      : null;
    const email = (body.email ?? '').trim();
    if (!pinned && !email) {
      return keep({ error: serverText('msgEnterEmail') });
    }
    const configured = step.config?.['expirySeconds'];
    const expirySeconds = this.linkExpiry(
      current,
      typeof configured === 'number'
        ? configured
        : (realm.magicLinkExpirySeconds ?? MAX_EMAIL_STEP_EXPIRY_SECONDS),
    );

    let link;
    try {
      link = await this.magicLinks.sendFlowLink({
        realm,
        target: pinned ? { user: pinned } : { email },
        expirySeconds,
        ipAddress: resolveClientIp(req),
        userAgent: req.headers['user-agent'],
      });
    } catch (err) {
      if (!(err instanceof FlowMagicLinkError)) throw err;
      return keep({ error: err.message });
    }
    // A new link replaces the last one.
    if (state.magicLink) {
      await this.magicLinks.cancelFlowLink(state.magicLink.requestId);
    }
    state.magicLink = link;
    if (!pinned) state.username = email;
    state.magicLinkSends = sends + 1;
    state.magicLinkSentAt = new Date().toISOString();
    if (pinned && !link) {
      return keep({
        error: serverText('msgLinkCannotBeSent'),
      });
    }
    return keep({
      info: pinned?.email
        ? serverText('msgLinkSentTo', EmailOtpService.maskEmail(pinned.email))
        : LINK_SENT_MESSAGE,
    });
  }

  /**
   * `GET /login/magic-link?token=…`, the link in the email. It completes the
   * step only in the browser holding the transaction that sent it: anything
   * else (another browser, a mail scanner fetching the link, an expired or
   * replaced link) gets an error page and changes nothing, so the link
   * still works where it belongs.
   */
  async openMagicLink(
    realm: Realm,
    token: string | undefined,
    req: Request,
    res: Response,
  ): Promise<void> {
    const otherBrowser = (): void =>
      this.renderError(
        realm,
        {
          kind: 'error',
          status: 400,
          title: serverText('errorTitleLinkNotHere'),
          message: OTHER_BROWSER_MESSAGE,
        },
        req,
        res,
      );
    const cookie = this.txnCookie(req);
    if (!isAuthFlowRuntimeEnabled() || !cookie || !token) {
      return otherBrowser();
    }
    const found = await this.store.find(cookie);
    if (
      found.status !== 'active' ||
      found.txn.state.realmId !== realm.id ||
      !this.magicLinks.matchesFlowLink(token, found.txn.state.magicLink)
    ) {
      return otherBrowser();
    }
    await this.dispatch(realm, { endpoint: 'magic_link', token }, req, res);
  }

  /**
   * `GET /broker/{alias}/login` while a transaction is active: the redirect
   * of a `social` step (or, declining the current step, of its direct
   * `social` fallback) to that provider. False when no transaction is
   * active, so the built-in federated sign-in handles it.
   */
  async startSocial(
    realm: Realm,
    alias: string,
    req: Request,
    res: Response,
  ): Promise<boolean> {
    if (!isAuthFlowRuntimeEnabled() || !this.txnCookie(req)) return false;
    const loaded = await this.load(realm, req, res);
    if (loaded.kind === 'none') return false;
    if (loaded.kind === 'reply') {
      this.send('page', realm, loaded.reply, req, res);
      return true;
    }
    const { active } = loaded;
    const state: AuthnTxnState = structuredClone(active.txn.state);
    const step = this.stepOrDeclineTo(
      active,
      state,
      (s) => s.type === 'social' && s.config?.['providerAlias'] === alias,
    );
    if (step === 'too_many_failures') {
      await this.end(active.txn.id, realm, res);
      this.send(
        'page',
        realm,
        this.restartReply(realm, state, 'too_many_failures'),
        req,
        res,
      );
      return true;
    }
    if (!step) {
      await this.end(active.txn.id, realm, res);
      this.send('page', realm, this.unexpectedStep(), req, res);
      return true;
    }
    const txn = await this.store.begin(active.txn);
    if (!txn) {
      this.send('page', realm, this.concurrent(), req, res);
      return true;
    }
    const nonce = randomBytes(24).toString('base64url');
    state.social = { nonce, stepId: step.id, alias };
    const committed = await this.store.commit(txn, state);
    if (!committed) {
      this.send('page', realm, this.concurrent(), req, res);
      return true;
    }
    const url = await this.broker.initiateFlowLogin(realm, alias, {
      txn: txn.id,
      step: step.id,
      nonce,
    });
    res.redirect(302, url);
    return true;
  }

  /**
   * The current step if `matches` it; else its direct fallback if that
   * matches, which declines the current step (a failure, as a wrong answer
   * would be: `state` is updated); else null. Assurance steps and the
   * enrolment detour have no alternative.
   */
  private stepOrDeclineTo(
    active: ActiveTxn,
    state: AuthnTxnState,
    matches: (step: RuntimeStep) => boolean,
  ): RuntimeStep | null | 'too_many_failures' {
    const step = this.currentStep(active);
    if (!step || state.enrolling) return null;
    if (matches(step)) return step;
    const fallback = state.synthetic
      ? undefined
      : active.graph.fallbackOf(step);
    if (!fallback || !matches(fallback)) return null;
    state.failures += 1;
    if (state.failures >= MAX_FLOW_FAILURES) return 'too_many_failures';
    state.currentStepId = fallback.id;
    return fallback;
  }

  /** A code's or link's lifetime: as configured, within the transaction. */
  private linkExpiry(active: ActiveTxn, configured: number): number {
    const remaining = Math.floor(
      (active.txn.expiresAt.getTime() - Date.now()) / 1000,
    );
    return Math.max(
      1,
      Math.min(configured, MAX_EMAIL_STEP_EXPIRY_SECONDS, remaining),
    );
  }

  // ─── Dispatch ──────────────────────────────────────────────

  /**
   * Runs first in every login POST endpoint. Returns false only when the
   * built-in login should handle the request: the runtime is off, or no
   * transaction is active and the resolver says `legacy`. Otherwise it has
   * answered the request (and the endpoint must return).
   */
  async dispatch(
    realm: Realm,
    submission: FlowSubmission,
    req: Request,
    res: Response,
  ): Promise<boolean> {
    if (!isAuthFlowRuntimeEnabled()) return false;
    const endpoint = submission.endpoint;

    if (!this.txnCookie(req)) {
      // The second-factor page only exists after a first factor, which a
      // bound login can only pass inside a transaction (SessionIssuer
      // refuses any session that bypasses one).
      if (
        endpoint === 'totp' ||
        FLOW_ONLY_ENDPOINTS.has(endpoint) ||
        !realm.authFlowsEnabled
      ) {
        return false;
      }
      const clientId =
        'clientId' in submission ? submission.clientId : undefined;
      const client = clientId ? await this.findClient(realm, clientId) : null;
      const binding = await this.resolver.resolve(realm, client);
      if (binding.kind === 'legacy') return false;
      if (binding.kind === 'misconfigured') {
        this.send(endpoint, realm, this.misconfiguredReply(), req, res);
        return true;
      }
      // Bound, but the browser has no transaction (a stale page, a forged
      // post): never the built-in login. Start again at the login page.
      const form = endpoint === 'password' ? submission.form : {};
      this.send(
        endpoint,
        realm,
        this.restartReply(
          realm,
          { oauthParams: pickOAuthParams(form, TXN_OAUTH_KEYS) },
          'invalid',
        ),
        req,
        res,
      );
      return true;
    }

    const loaded = await this.load(realm, req, res);
    if (loaded.kind === 'reply') {
      this.send(endpoint, realm, loaded.reply, req, res);
      return true;
    }
    if (loaded.kind === 'none') {
      // A cookie but no usable transaction: never the built-in login.
      this.send(
        endpoint,
        realm,
        this.restartReply(realm, {}, 'invalid'),
        req,
        res,
      );
      return true;
    }

    const reply = await this.dispatchActive(
      realm,
      loaded.active,
      submission,
      req,
      res,
    );
    this.send(endpoint, realm, reply, req, res);
    return true;
  }

  private async dispatchActive(
    realm: Realm,
    active: ActiveTxn,
    submission: FlowSubmission,
    req: Request,
    res: Response,
  ): Promise<Reply> {
    const { graph } = active;
    const state: AuthnTxnState = structuredClone(active.txn.state);
    let step = this.currentStep(active);

    // The endpoint must be the current step's. One exception: posting to the
    // endpoint of the current step's own fallback declines the current step
    // (a cancelled passkey prompt never reaches the server, so the login
    // page's password form is how a user takes the password fallback). That
    // is a `failed` outcome the user could produce anyway with a wrong
    // answer, so it opens nothing a fallback would not.
    if (!step || state.enrolling) {
      await this.end(active.txn.id, realm, res);
      return this.unexpectedStep();
    }
    if (STEP_ENDPOINT[step.type] !== submission.endpoint) {
      const fallback = state.synthetic ? undefined : graph.fallbackOf(step);
      if (!fallback || STEP_ENDPOINT[fallback.type] !== submission.endpoint) {
        // A password posted where the login page has no password form (a
        // passkey or social step without a password fallback): a custom
        // theme that ignores passkeyOnly / passwordFormHidden showed one.
        // Nothing is verified, counted or changed (no handler, no lock, no
        // commit), so the step cannot be skipped or probed; the same step
        // is shown again with a message instead of a dead end.
        const message =
          submission.endpoint === 'password'
            ? NO_PASSWORD_STEP_MESSAGES[step.type]
            : undefined;
        if (message) {
          return {
            kind: 'redirect',
            url: this.pageOf(realm, active, { error: message }),
          };
        }
        await this.end(active.txn.id, realm, res);
        return this.unexpectedStep();
      }
      step = fallback;
      state.currentStepId = fallback.id;
    }

    // A provider's callback resumes only the redirect this transaction
    // started, once: same transaction, step, provider and nonce (the signed
    // broker state carries them; the cookie proves the browser).
    if (submission.endpoint === 'social') {
      const pending = state.social;
      if (
        !pending ||
        submission.flow.txn !== active.txn.id ||
        submission.flow.step !== step.id ||
        pending.stepId !== step.id ||
        pending.alias !== submission.alias ||
        pending.nonce !== submission.flow.nonce
      ) {
        this.logger.warn(
          `A provider callback did not match transaction ${active.txn.id}; it ends`,
        );
        await this.end(active.txn.id, realm, res);
        return this.unexpectedStep();
      }
      state.social = null;
    }

    // After failed sign-ins (captchaOnLogin), a password step asks for the
    // CAPTCHA before the password is checked, as the built-in login page
    // does. A missing or wrong one is answered like a wrong password and
    // counts nowhere: no handler runs, nothing is committed.
    if (submission.endpoint === 'password') {
      // Only the sign-in name and the CAPTCHA answer: never the password.
      const refused = await this.stepCaptchaRefusal(
        realm,
        active,
        state,
        step,
        (submission.username ?? '').trim(),
        captchaTokenFrom(realm, submission.form),
        req,
      );
      if (refused) return refused;
    }

    // Optimistic lock: of two concurrent submissions only one runs.
    const txn = await this.store.begin(active.txn);
    if (!txn) return this.concurrent();

    const pinned = state.userId
      ? await this.loginService.findUserById(state.userId)
      : null;
    if (state.userId && (!pinned || !pinned.enabled)) {
      await this.end(txn.id, realm, res);
      return this.restartReply(realm, state, 'failed');
    }

    const ip = resolveClientIp(req);
    const username =
      submission.endpoint === 'password'
        ? (submission.username ?? '').trim()
        : undefined;
    let outcome: StepOutcome & { user?: User };
    try {
      outcome = await this.runHandler(realm, step, submission, txn, pinned, ip);
    } catch (err) {
      this.logger.error(
        `Flow step '${step.id}' (${step.type}) threw; the login transaction ends`,
        err instanceof Error ? err.stack : String(err),
      );
      await this.end(txn.id, realm, res);
      return this.restartReply(realm, state, 'failed');
    }

    switch (outcome.kind) {
      case 'user_mismatch':
        this.logger.warn(
          `Flow step '${step.id}' answered for another user; transaction ${txn.id} ends`,
        );
        await this.end(txn.id, realm, res);
        return this.restartReply(realm, state, 'user_mismatch');

      case 'locked':
        this.recordStepError(realm, state, step, ip, outcome.message, username);
        await this.end(txn.id, realm, res);
        return this.restartReply(realm, state, 'locked');

      case 'failed': {
        this.recordStepError(realm, state, step, ip, outcome.message, username);
        const reply = await this.onFailed(
          realm,
          { ...active, txn },
          state,
          step,
          outcome,
          res,
        );
        // The next password attempt needs a CAPTCHA: have the page show it.
        return submission.endpoint === 'password'
          ? this.withCaptchaHint(realm, reply, ip, submission.username)
          : reply;
      }

      case 'passed':
        return this.onPassed(
          realm,
          { ...active, txn },
          state,
          step,
          outcome,
          submission,
          req,
          res,
        );
    }
  }

  private async runHandler(
    realm: Realm,
    step: RuntimeStep,
    submission: FlowSubmission,
    txn: AuthnTxn,
    pinned: User | null,
    ip: string,
  ): Promise<StepOutcome & { user?: User }> {
    switch (submission.endpoint) {
      case 'password':
        return this.handlers.password(realm, step, submission, pinned, ip);
      case 'totp':
        if (!pinned) throw new Error('A totp step needs an identified user');
        // A texted code is bound to the transaction id, which survives the
        // cookie rotation.
        return this.handlers.totp(
          realm,
          pinned.id,
          submission,
          txn.id,
          ip,
          txn.state.oauthParams['client_id'],
        );
      case 'webauthn':
        return this.handlers.webauthn(
          realm,
          submission,
          pinned?.id ?? null,
          ip,
        );
      case 'email_otp':
        if (!pinned) {
          throw new Error('An email_otp step needs an identified user');
        }
        // The code is bound to the transaction id (stable across rotation).
        return this.handlers.emailOtp(realm, pinned.id, submission, txn.id);
      case 'magic_link':
        return this.handlers.magicLink(submission, txn.state.magicLink, pinned);
      case 'social':
        return this.handlers.social(realm, step, submission, pinned);
      case 'plugin':
        return this.handlers.plugin(realm, step, submission, pinned, ip);
    }
  }

  private async onFailed(
    realm: Realm,
    active: ActiveTxn,
    state: AuthnTxnState,
    step: RuntimeStep,
    outcome: { message: string },
    res: Response,
  ): Promise<Reply> {
    state.failures += 1;
    if (state.failures >= MAX_FLOW_FAILURES) {
      await this.end(active.txn.id, realm, res);
      return this.restartReply(realm, state, 'too_many_failures');
    }
    const fallback = state.synthetic
      ? undefined
      : active.graph.fallbackOf(step);
    if (fallback) state.currentStepId = fallback.id;
    const committed = await this.store.commit(active.txn, state);
    if (!committed) return this.concurrent();
    return {
      kind: 'redirect',
      url: this.pageOf(
        realm,
        { ...active, txn: committed.txn },
        { error: outcome.message },
      ),
    };
  }

  private async onPassed(
    realm: Realm,
    active: ActiveTxn,
    state: AuthnTxnState,
    step: RuntimeStep,
    outcome: Extract<StepOutcome, { kind: 'passed' }> & { user?: User },
    submission: FlowSubmission,
    req: Request,
    res: Response,
  ): Promise<Reply> {
    const identifying = state.userId === null;
    const user =
      outcome.user ?? (await this.loginService.findUserById(outcome.userId));
    if (!user) {
      await this.end(active.txn.id, realm, res);
      return this.restartReply(realm, state, 'failed');
    }

    const usedPassword = PASSWORD_STEP_TYPES.has(step.type);
    if (submission.endpoint === 'password') {
      state.username = (submission.username ?? '').trim();
    }
    if (identifying || (usedPassword && user.passwordChangeRequired)) {
      state.userId = user.id;
      if (submission.endpoint === 'password') {
        state.rememberMe = submission.rememberMe;
      }
      // Apply the account gates after identification. A later password step
      // still has to enforce a pending password change.
      const gate = await this.gates.evaluate(realm, user, {
        ipAddress: resolveClientIp(req),
        userAgent: req.headers['user-agent'] ?? null,
        deviceFingerprint:
          submission.endpoint === 'password'
            ? submission.deviceFingerprint
            : null,
        form: state.oauthParams,
        username: state.username,
        // No password was used: a passkey, a federated sign-in or a link.
        skipPasswordExpiry: !usedPassword,
        // After a forced password change the login starts again through
        // /auth with this request (the built-in path may not finish it).
        resume: {
          oauthParams: state.oauthParams,
          rememberMe: state.rememberMe,
        },
      });
      if (gate.kind === 'block') {
        await this.end(active.txn.id, realm, res);
        return { kind: 'redirect', url: gate.redirectUrl };
      }
      state.riskStepUp = gate.riskStepUp;
      state.riskScore = gate.riskScore ?? null;
      state.riskLevel = gate.riskLevel ?? null;
    }

    state.receipts.push({
      stepId: step.id,
      kind: step.type,
      amr: outcome.amr,
      at: new Date().toISOString(),
    });
    state.failures = 0;
    if (step.type === 'magic_link') state.magicLink = null;
    if (outcome.factor) {
      await this.secondFactorVerifier.recordSuccess(
        realm,
        user.id,
        outcome.factor,
        resolveClientIp(req),
        state.oauthParams['client_id'],
      );
    }

    if (state.synthetic) {
      state.syntheticDone.push(state.synthetic);
      state.synthetic = null;
      return this.finalise(realm, active, state, user, identifying, req, res);
    }
    return this.advance(realm, active, state, user, identifying, req, res);
  }

  /**
   * Moves to the next main-path step that applies, the MFA-enrolment detour,
   * or finalisation.
   */
  private async advance(
    realm: Realm,
    active: ActiveTxn,
    state: AuthnTxnState,
    user: User,
    rotate: boolean,
    req: Request,
    res: Response,
  ): Promise<Reply> {
    let context: ConditionContext | null = null;
    for (const step of active.graph.mainStepsAfter(state.mainStepId)) {
      if (step.condition) {
        context ??= await this.conditionContext(realm, user, state);
        // A condition decides whether the step applies at all.
        if (!evaluateFlowCondition(step.condition, context)) continue;
      }
      if (await this.canAttempt(realm, step, user)) {
        state.mainStepId = step.id;
        state.currentStepId = step.id;
        return this.commitAndShow(realm, active, state, rotate, res);
      }
      // The user has no credential for this step. Optional: skip it.
      if (!step.required) continue;
      state.mainStepId = step.id;
      // Required second factor not set up: enrol one, as the realm's
      // required-MFA policy does.
      if (step.type === 'totp') {
        state.currentStepId = step.id;
        return this.startEnrolment(realm, active, state, rotate, res);
      }
      // Otherwise its first fallback the user can do, if any.
      const usable = await this.firstUsable(
        realm,
        active.graph.chain(step).slice(1),
        user,
      );
      if (usable) {
        state.currentStepId = usable.id;
        return this.commitAndShow(realm, active, state, rotate, res);
      }
      await this.end(active.txn.id, realm, res);
      return this.restartReply(realm, state, 'not_set_up');
    }
    return this.finalise(realm, active, state, user, rotate, req, res);
  }

  private async firstUsable(
    realm: Realm,
    steps: RuntimeStep[],
    user: User,
  ): Promise<RuntimeStep | undefined> {
    for (const s of steps) {
      if (await this.canAttempt(realm, s, user)) return s;
    }
    return undefined;
  }

  /** Whether the identified user has what `step` checks. */
  private async canAttempt(
    realm: Realm,
    step: RuntimeStep,
    user: User,
  ): Promise<boolean> {
    switch (step.type) {
      case 'totp':
        return this.mfaService.hasFlowCodeFactor(user.id);
      case 'webauthn':
        return (
          realm.webAuthnEnabled &&
          (await this.webAuthnService.hasCredentials(user.id, realm.id))
        );
      case 'ldap':
        return !!user.federationLink;
      case 'password':
        return !!user.passwordHash || !!user.federationLink;
      case 'email_otp':
      case 'magic_link':
        return this.emailOtp.canDeliver(realm, user);
      case 'social':
        return this.hasProviderLink(realm, step, user);
      case 'plugin':
        // What the plugin checks is its own business: the step is offered,
        // and the plugin answers (an optional step is never skipped).
        return true;
    }
  }

  /** Whether `user` has an account at the step's (enabled) provider. */
  private async hasProviderLink(
    realm: Realm,
    step: RuntimeStep,
    user: User,
  ): Promise<boolean> {
    const alias = step.config?.['providerAlias'];
    if (typeof alias !== 'string') return false;
    const link = await this.prisma.federatedIdentity.findFirst({
      where: {
        userId: user.id,
        identityProvider: { realmId: realm.id, alias, enabled: true },
      },
      select: { id: true },
    });
    return !!link;
  }

  // ─── Finalisation ──────────────────────────────────────────

  private async finalise(
    realm: Realm,
    active: ActiveTxn,
    state: AuthnTxnState,
    user: User,
    rotate: boolean,
    req: Request,
    res: Response,
  ): Promise<Reply> {
    if (!user.enabled) {
      await this.end(active.txn.id, realm, res);
      return this.restartReply(realm, state, 'failed');
    }

    let client: Client | null = null;
    if (state.oauthParams['client_id']) {
      try {
        client = await this.oauthService.validateAuthRequest(
          realm,
          state.oauthParams as unknown as AuthorizeParams,
        );
      } catch (err) {
        await this.end(active.txn.id, realm, res);
        return {
          kind: 'error',
          status: err instanceof HttpException ? err.getStatus() : 400,
          title: serverText('errorTitleCannotComplete'),
          message: describeError(err),
        };
      }
    }

    // ACR and AMR from the receipts, and nothing else.
    const acr = acrFromReceipts(state.receipts);
    const amr = amrFromReceipts(state.receipts);
    if (user.passwordChangeRequired && amr.includes('pwd')) {
      await this.end(active.txn.id, realm, res);
      return this.restartReply(realm, state, 'failed');
    }

    // The legacy MFA rule, exactly as continueAfterPrimaryAuth applies it.
    const clientRequiresMfa =
      !!client?.requiredAcr && satisfiesAcr(client.requiredAcr, ACR_MFA);
    const mfaRequired =
      clientRequiresMfa ||
      (client &&
        mcpKind(client) === 'connector' &&
        (await this.oauthService.mcpAccess(user.id)) === 'mfa') ||
      (await this.mfaService.isMfaRequired(realm, user.id));
    // An essential `acr` in the claims parameter is mandatory with
    // ENFORCE_ACR_ON_FRESH_LOGIN, as on the built-in sign-in.
    const essential =
      client && isEnforceAcrOnFreshLoginEnabled()
        ? essentialAcrFromClaimsParam(state.claims)
        : null;
    if (essential?.kind === 'unsupported') {
      await this.end(active.txn.id, realm, res);
      return this.authorizationReply(
        authorizationError(
          state.oauthParams,
          UNMET_AUTHENTICATION_REQUIREMENTS,
          'The requested authentication level is not supported',
        ),
      );
    }
    const { target, mandatory } = computeTargetAcr({
      requested: state.requestedAcr,
      clientRequiredAcr: client?.requiredAcr,
      riskFloor: await this.stepUpService.getRiskRequiredAcr(realm.id, user.id),
      riskAcr: state.riskStepUp ? riskStepUpAcr(state.riskScore ?? 0) : null,
      mfaRequired,
      essentialAcr: essential?.acr ?? null,
    });

    if (target && !meetsAcr(acr, target)) {
      const next = await this.assuranceFor(
        realm,
        user,
        acr,
        target,
        mandatory,
        state,
      );
      if (next === 'totp' || next === 'webauthn') {
        state.synthetic = next;
        state.currentStepId = `${ASSURANCE_STEP_PREFIX}${next}`;
        return this.commitAndShow(realm, active, state, rotate, res);
      }
      if (next === 'enrol') {
        state.currentStepId = ASSURANCE_ENROL;
        return this.startEnrolment(realm, active, state, rotate, res);
      }
      if (next === 'deny') {
        await this.end(active.txn.id, realm, res);
        return this.unmetAssurance(client ? state.oauthParams : null);
      }
      // 'proceed': only optional requirements are unmet and the user has
      // no means to meet them, exactly as the built-in login proceeds.
    }

    // Single use: exactly one request finalises this transaction.
    const proof = await this.store.claim(active.txn, state);
    this.clearTxnCookie(realm, res);
    if (!proof) return this.concurrent();

    // One auth_time for the session and the code issued now, so silent SSO
    // later reports the same value (OIDC Core 2, prompt=none).
    const authContext = { acr: acr ?? undefined, amr, authTime: new Date() };
    await this.sessionIssuer.issue(realm, user, authContext, req, res, {
      rememberMe: state.rememberMe,
      client,
      proof,
    });
    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.LOGIN,
      userId: user.id,
      clientId: state.oauthParams['client_id'],
      ipAddress: resolveClientIp(req),
      details: loginEventDetails(authContext),
    });

    // Consent is not a flow step: the same decisions as every sign-in.
    const url = await this.postAuth.continueAuthorization(
      realm,
      user,
      client,
      state.oauthParams,
      authContext,
      req,
    );
    return this.authorizationReply(url);
  }

  private authorizationReply(result: string | AuthorizationFormPost): Reply {
    return typeof result === 'string'
      ? { kind: 'redirect', url: result }
      : { kind: 'formPost', formPost: result };
  }

  /**
   * How to close the gap between what the receipts prove and the target:
   * an assurance step the user can do, the enrolment detour, a refusal, or
   * nothing (only optional requirements unmet and no means to meet them).
   */
  private async assuranceFor(
    realm: Realm,
    user: User,
    acr: string | null,
    target: string,
    mandatory: string | null,
    state: AuthnTxnState,
  ): Promise<SyntheticStep | 'enrol' | 'deny' | 'proceed'> {
    const aboveMfa = !satisfiesAcr(ACR_MFA, target);
    const mandatoryAboveMfa = !!mandatory && !satisfiesAcr(ACR_MFA, mandatory);
    const canPasskey =
      !state.syntheticDone.includes('webauthn') &&
      realm.webAuthnEnabled &&
      (await this.webAuthnService.hasCredentials(user.id, realm.id));

    if (aboveMfa && canPasskey) return 'webauthn';
    // A passkey is mandatory and the user has none: nothing else will do.
    if (mandatoryAboveMfa && !meetsAcr(acr, mandatory)) return 'deny';

    if (!meetsAcr(acr, ACR_MFA)) {
      const canSecondFactor =
        !state.syntheticDone.includes('totp') &&
        (await this.mfaService.hasFlowCodeFactor(user.id));
      if (canSecondFactor) return 'totp';
      // A passkey or security key is a second factor where the realm counts
      // it as one: better than sending its owner to enrol something else.
      if (canPasskey && webAuthnCountsAsSecondFactor(realm)) return 'webauthn';
      if (mandatory && !meetsAcr(acr, mandatory)) {
        // No second factor at all: enrol one (once), as required MFA does.
        return state.receipts.some((r) => r.kind === 'enrolment')
          ? 'deny'
          : 'enrol';
      }
    }
    if (mandatory && !meetsAcr(acr, mandatory)) return 'deny';
    return 'proceed';
  }

  // ─── MFA-enrolment detour ──────────────────────────────────

  private unmetAssurance(params: Record<string, string> | null): Reply {
    if (params) {
      return this.authorizationReply(
        authorizationError(
          params,
          UNMET_AUTHENTICATION_REQUIREMENTS,
          'The requested authentication level could not be met',
        ),
      );
    }
    return {
      kind: 'error',
      status: 403,
      title: serverText('pageTitleSignInFailed'),
      message: serverText('msgStrongerSignInRequired'),
    };
  }

  private async startEnrolment(
    realm: Realm,
    active: ActiveTxn,
    state: AuthnTxnState,
    rotate: boolean,
    res: Response,
  ): Promise<Reply> {
    state.enrolling = true;
    const committed = await this.store.commit(active.txn, state, { rotate });
    if (!committed) return this.concurrent();
    if (committed.token) this.setTxnCookie(realm, res, committed.token);

    let enrollmentToken: string;
    try {
      enrollmentToken = await this.mfaService.createMfaEnrollment({
        userId: state.userId as string,
        realmId: realm.id,
        oauthParams: state.oauthParams,
        rememberMe: state.rememberMe,
        primaryAmr: amrFromReceipts(state.receipts),
        authnTxnId: active.txn.id,
      });
    } catch {
      await this.end(active.txn.id, realm, res);
      // A required TOTP step can precede finalisation's client validation.
      return this.unmetAssurance(
        await validatedMfaRequest(realm, this.oauthService, state.oauthParams),
      );
    }
    res.cookie(MFA_ENROLLMENT_COOKIE, enrollmentToken, {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      maxAge: MFA_ENROLLMENT_TTL_SECONDS * 1000,
      path: `/realms/${realm.name}`,
    });
    return {
      kind: 'redirect',
      url: `/realms/${realm.name}/account/totp-setup?info=${encodeURIComponent(serverText('msgMfaSetupRequired'))}`,
    };
  }

  /** End the transaction linked to the consumed enrolment, never a newer login. */
  async cancelEnrolment(
    realm: Realm,
    enrollment: MfaEnrollmentData,
    req: Request,
    res: Response,
  ): Promise<boolean> {
    const token = this.txnCookie(req);
    if (!enrollment.authnTxnId) return false;
    const found = token ? await this.store.find(token) : null;
    await this.store.destroy(enrollment.authnTxnId);
    if (
      !found ||
      found.status === 'missing' ||
      found.txn.id !== enrollment.authnTxnId
    ) {
      return false;
    }
    this.clearTxnCookie(realm, res);
    return (
      found.status === 'active' &&
      found.txn.state.realmId === realm.id &&
      found.txn.state.userId === enrollment.userId &&
      found.txn.state.enrolling
    );
  }

  /**
   * `POST /mfa-enrollment/continue` for an enrolment that is a detour of a
   * transaction: the new factor is the step's receipt, then the login goes
   * on. The enrolment row is already consumed by the caller.
   */
  async resumeAfterEnrolment(
    realm: Realm,
    enrollment: MfaEnrollmentData,
    req: Request,
    res: Response,
  ): Promise<void> {
    const loaded = isAuthFlowRuntimeEnabled()
      ? await this.load(realm, req, res)
      : ({ kind: 'none' } as Loaded);
    if (loaded.kind === 'reply') {
      return this.send('page', realm, loaded.reply, req, res);
    }
    if (
      loaded.kind === 'none' ||
      loaded.active.txn.id !== enrollment.authnTxnId ||
      loaded.active.txn.state.userId !== enrollment.userId ||
      !loaded.active.txn.state.enrolling
    ) {
      if (loaded.kind === 'active') {
        await this.end(loaded.active.txn.id, realm, res);
      } else {
        this.clearTxnCookie(realm, res);
      }
      return this.send(
        'page',
        realm,
        this.restartReply(realm, {}, 'invalid'),
        req,
        res,
      );
    }

    const { active } = loaded;
    const txn = await this.store.begin(active.txn);
    if (!txn) return this.send('page', realm, this.concurrent(), req, res);
    const state: AuthnTxnState = structuredClone(active.txn.state);
    const user = await this.loginService.findUserById(enrollment.userId);
    if (
      !user ||
      !user.enabled ||
      !(await this.mfaService.isMfaEnabled(user.id))
    ) {
      await this.end(txn.id, realm, res);
      return this.send(
        'page',
        realm,
        this.unmetAssurance(
          await validatedMfaRequest(
            realm,
            this.oauthService,
            state.oauthParams,
          ),
        ),
        req,
        res,
      );
    }

    state.enrolling = false;
    state.receipts.push({
      stepId: state.currentStepId,
      kind: 'enrolment',
      amr: [amrOfSecondFactor(enrollment.factor)],
      at: new Date().toISOString(),
    });
    const next = { ...active, txn };
    const reply =
      state.currentStepId === ASSURANCE_ENROL
        ? await this.finalise(realm, next, state, user, false, req, res)
        : await this.advance(realm, next, state, user, false, req, res);
    return this.send('page', realm, reply, req, res);
  }

  // ─── Transactions ──────────────────────────────────────────

  private async startTransaction(
    realm: Realm,
    flow: AuthenticationFlow,
    query: Record<string, string | undefined>,
    req: Request,
    res: Response,
  ): Promise<AuthnTxn> {
    // A new login replaces whatever this browser had in progress.
    const previous = this.txnCookie(req);
    if (previous) {
      const found = await this.store.find(previous);
      if (found.status !== 'missing' && found.txn.state.realmId === realm.id) {
        await this.store.destroy(found.txn.id);
      }
    }

    const graph = graphOf(flow);
    const requestedAcr = [
      query['acr_values']?.split(' ').filter(Boolean)[0],
      acrFromClaimsParam(query['claims']),
    ].filter((v): v is string => !!v);
    const { txn, token } = await this.store.create({
      realmId: realm.id,
      flowId: flow.id,
      flowVersion: flow.version,
      oauthParams: pickOAuthParams(query, TXN_OAUTH_KEYS),
      requestedAcr,
      loginHint: query['login_hint'] || null,
      claims: query['claims'] || null,
      userId: null,
      mainStepId: graph.first.id,
      currentStepId: graph.first.id,
      synthetic: null,
      syntheticDone: [],
      enrolling: false,
      receipts: [],
      rememberMe: false,
      riskStepUp: false,
      riskScore: null,
      riskLevel: null,
      failures: 0,
    });
    this.setTxnCookie(realm, res, token);
    return txn;
  }

  /**
   * The browser's active transaction. Anything else that came with a
   * cookie (expired, another realm, a binding or flow version that changed)
   * ends here and becomes a restart reply: never the built-in login.
   */
  private async load(
    realm: Realm,
    req: Request,
    res: Response,
  ): Promise<Loaded> {
    const token = this.txnCookie(req);
    if (!token) return { kind: 'none' };
    const found = await this.store.find(token);
    if (found.status === 'missing') {
      this.clearTxnCookie(realm, res);
      return { kind: 'none' };
    }
    const { txn } = found;
    if (txn.state.realmId !== realm.id) {
      this.clearTxnCookie(realm, res);
      return { kind: 'none' };
    }
    if (found.status === 'expired') {
      await this.end(txn.id, realm, res);
      return {
        kind: 'reply',
        reply: this.restartReply(realm, txn.state, 'expired'),
      };
    }

    // The flow is pinned: same binding, same flow, same version.
    const clientId = txn.state.oauthParams['client_id'];
    const client = clientId ? await this.findClient(realm, clientId) : null;
    const binding = await this.resolver.resolve(realm, client);
    if (
      binding.kind !== 'bound' ||
      binding.flow.id !== txn.state.flowId ||
      binding.flow.version !== txn.state.flowVersion
    ) {
      await this.end(txn.id, realm, res);
      return {
        kind: 'reply',
        reply: this.restartReply(realm, txn.state, 'flow_changed'),
      };
    }
    return {
      kind: 'active',
      active: { txn, flow: binding.flow, graph: graphOf(binding.flow) },
    };
  }

  /** Ends a transaction and drops the browser's handle to it. */
  private async end(txnId: string, realm: Realm, res: Response) {
    await this.store.destroy(txnId);
    this.clearTxnCookie(realm, res);
  }

  private async commitAndShow(
    realm: Realm,
    active: ActiveTxn,
    state: AuthnTxnState,
    rotate: boolean,
    res: Response,
  ): Promise<Reply> {
    const committed = await this.store.commit(active.txn, state, { rotate });
    if (!committed) return this.concurrent();
    if (committed.token) this.setTxnCookie(realm, res, committed.token);
    const next = { ...active, txn: committed.txn };
    if (this.currentStep(next)?.type === 'totp' && !state.enrolling) {
      rememberMfaRestart(realm.name, state.oauthParams, res);
    }
    return {
      kind: 'redirect',
      url: this.pageOf(realm, next, {}),
    };
  }

  private currentStep(active: ActiveTxn): RuntimeStep | undefined {
    const { state } = active.txn;
    if (state.synthetic) {
      return {
        id: `${ASSURANCE_STEP_PREFIX}${state.synthetic}`,
        type: state.synthetic,
        required: true,
        order: Number.MAX_SAFE_INTEGER,
      };
    }
    return active.graph.step(state.currentStepId);
  }

  /**
   * The CAPTCHA check of a password step (captchaOnLogin), before the
   * password: null when none is required or it verifies; otherwise the
   * answer, back on the same step with the widget shown.
   */
  private async stepCaptchaRefusal(
    realm: Realm,
    active: ActiveTxn,
    state: AuthnTxnState,
    step: RuntimeStep,
    loginName: string,
    token: unknown,
    req: Request,
  ): Promise<Reply | null> {
    if (!realm.captchaOnLogin || !this.loginCaptcha) return null;
    const ip = resolveClientIp(req);
    try {
      if (state.userId) {
        await this.loginCaptcha.enforce(
          realm,
          ip,
          state.userId,
          token,
          hostedPageHostname(),
        );
      } else {
        await this.loginCaptcha.enforceFor(
          realm,
          ip,
          loginName,
          token,
          hostedPageHostname(),
        );
      }
      return null;
    } catch (err) {
      const message =
        err instanceof UnauthorizedException ||
        err instanceof LoginCaptchaUnavailableException
          ? err.message
          : null;
      if (message === null) throw err;
      this.recordStepError(realm, state, step, ip, message, loginName);
      const qs = new URLSearchParams({ error: message, captcha: '1' });
      // A password fallback of the current step keeps its password form.
      if (step.id !== this.currentStep(active)?.id) qs.set('password', '1');
      return {
        kind: 'redirect',
        url: `/realms/${realm.name}/login?${qs.toString()}`,
      };
    }
  }

  /**
   * Adds `captcha=1` to a redirect back to the login page when the next
   * sign-in from `ip` (or for the account `loginName` names) must solve a
   * CAPTCHA. Only decides what the page shows.
   */
  private async withCaptchaHint(
    realm: Realm,
    reply: Reply,
    ip: string,
    loginName: string | undefined,
  ): Promise<Reply> {
    if (
      reply.kind !== 'redirect' ||
      !realm.captchaOnLogin ||
      !this.loginCaptcha ||
      !reply.url.startsWith(`/realms/${realm.name}/login`)
    ) {
      return reply;
    }
    try {
      if (
        !(await this.loginCaptcha.isRequiredFor(
          realm,
          ip,
          (loginName ?? '').trim(),
        ))
      ) {
        return reply;
      }
    } catch (err) {
      this.logger.warn(
        `Could not tell whether sign-in needs a CAPTCHA in realm "${realm.name}": ${(err as Error).message}`,
      );
      return reply;
    }
    const sep = reply.url.includes('?') ? '&' : '?';
    return { ...reply, url: `${reply.url}${sep}captcha=1` };
  }

  /**
   * The CAPTCHA widget a password form shows (captchaOnLogin), or null while
   * none is required: asked for by the last attempt (`captcha=1`), or this
   * IP or the identified user has had enough failures.
   */
  private async formCaptchaWidget(
    realm: Realm,
    requested: boolean,
    req: Request,
    userId: string | null,
  ): Promise<CaptchaWidget | null> {
    if (!realm.captchaOnLogin || !this.loginCaptcha) return null;
    const widget = captchaProviderWidget(realm);
    if (!widget) return null;
    if (requested) return widget;
    return (await this.loginCaptcha.isRequired(
      realm,
      resolveClientIp(req),
      userId,
    ))
      ? widget
      : null;
  }

  /** The page of the transaction's current step. */
  private pageOf(
    realm: Realm,
    active: ActiveTxn,
    messages: { error?: string; info?: string },
  ): string {
    const qs = new URLSearchParams();
    if (messages.error) qs.set('error', messages.error);
    if (messages.info) qs.set('info', messages.info);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const step = this.currentStep(active);
    if (active.txn.state.enrolling) {
      return `/realms/${realm.name}/account/totp-setup${suffix}`;
    }
    return step?.type === 'totp'
      ? `/realms/${realm.name}/totp${suffix}`
      : `/realms/${realm.name}/login${suffix}`;
  }

  /** Renders the current step with the existing login templates. */
  private async renderStep(
    realm: Realm,
    active: ActiveTxn,
    messages: PageMessages,
    req: Request,
    res: Response,
  ): Promise<void> {
    const step = this.currentStep(active);
    if (!step || step.type === 'totp' || active.txn.state.enrolling) {
      res.redirect(302, this.pageOf(realm, active, messages));
      return;
    }
    const { state } = active.txn;
    const pinned = state.userId
      ? await this.loginService.findUserById(state.userId)
      : null;
    const fallback = state.synthetic
      ? undefined
      : active.graph.fallbackOf(step);
    const csrfToken = this.csrfService.formToken(realm.name, req, res);

    if (step.type === 'email_otp') {
      this.themeRender.render(
        res,
        realm,
        'login',
        'email-otp',
        {
          pageTitle: serverText('pageTitleCheckEmail'),
          error: messages.error,
          info: messages.info,
          csrfToken,
          maskedEmail: pinned?.email
            ? EmailOtpService.maskEmail(pinned.email)
            : '',
        },
        req,
      );
      return;
    }

    if (step.type === 'plugin') {
      const name = step.config?.['plugin'];
      const plugin =
        typeof name === 'string'
          ? (this.plugins?.getAuthProvider(name) ?? null)
          : null;
      if (!plugin) {
        // Not enabled (on this instance): no page to show, and a POST would
        // end the sign-in. Fail closed with the misconfiguration page.
        this.logger.error(
          `Flow step '${step.id}' names auth-provider plugin '${String(name)}', which is not enabled here`,
        );
        this.renderError(realm, this.misconfiguredReply(), req, res);
        return;
      }
      const heading =
        typeof plugin.displayName === 'string' && plugin.displayName.trim()
          ? plugin.displayName.slice(0, 100)
          : plugin.name;
      this.themeRender.render(
        res,
        realm,
        'login',
        'plugin-step',
        {
          pageTitle: serverText('pageTitleSignIn'),
          error: messages.error,
          info: messages.info,
          csrfToken,
          // The plugin's own text, escaped by the template like any value.
          stepTitle: heading,
          fields: authProviderFields(plugin),
          username: pinned?.username ?? '',
        },
        req,
      );
      return;
    }

    const passwordFallback =
      !!fallback && PASSWORD_STEP_TYPES.has(fallback.type);
    const showLinkForm =
      (step.type === 'magic_link' &&
        !(messages.view === 'password' && passwordFallback)) ||
      (messages.view === 'link' && fallback?.type === 'magic_link');
    if (showLinkForm) {
      this.themeRender.render(
        res,
        realm,
        'login',
        'magic-link',
        {
          pageTitle: serverText('pageTitleSignInWithLink'),
          error: messages.error,
          info: messages.info,
          csrfToken,
          maskedEmail: pinned?.email
            ? EmailOtpService.maskEmail(pinned.email)
            : '',
          login_hint: state.loginHint ?? '',
          // The way back to a password form, if this step has one.
          passwordFallback:
            step.type === 'magic_link'
              ? passwordFallback
              : PASSWORD_STEP_TYPES.has(step.type),
        },
        req,
      );
      return;
    }

    const passkey =
      !!realm.webAuthnEnabled &&
      (step.type === 'webauthn' || fallback?.type === 'webauthn');
    const passwordStep =
      PASSWORD_STEP_TYPES.has(step.type) ||
      (step.type === 'magic_link' && passwordFallback) ||
      passwordFallback;
    const identityProviders = await this.providerButtons(
      realm,
      [step, fallback].filter((s): s is RuntimeStep => s?.type === 'social'),
    );

    const registerQs = new URLSearchParams(
      pickOAuthParams(state.oauthParams, OAUTH_FORM_PARAM_KEYS),
    ).toString();
    const forgotPasswordQs = new URLSearchParams(
      pickOAuthParams(state.oauthParams, loginFormParamKeys()),
    ).toString();
    // The password form's CAPTCHA (captchaOnLogin), as on the built-in page.
    const captcha = passwordStep
      ? await this.formCaptchaWidget(
          realm,
          !!messages.captcha,
          req,
          pinned?.id ?? null,
        )
      : null;
    this.themeRender.render(
      res,
      realm,
      'login',
      'login',
      {
        pageTitle: serverText('pageTitleSignIn'),
        captcha,
        registrationAllowed: realm.registrationAllowed && !pinned,
        webAuthnEnabled: passkey,
        // A passkey step with no password fallback: the built-in themes
        // hide their password form (posting it would end the login).
        passkeyOnly: step.type === 'webauthn' && !passwordFallback,
        // Any step that is not a password, without a password fallback.
        passwordFormHidden: !passwordStep,
        // A password step that may fall back to a sign-in link.
        magicLinkFallback: fallback?.type === 'magic_link',
        // The OAuth request lives in the transaction; the hidden fields
        // stay empty, and anything posted in them is ignored.
        client_id: '',
        redirect_uri: '',
        response_type: '',
        response_mode: '',
        scope: '',
        state: '',
        nonce: '',
        code_challenge: '',
        code_challenge_method: '',
        prompt: '',
        acr_values: '',
        claims: '',
        error: messages.error,
        info: messages.info,
        login_hint: pinned?.username ?? state.loginHint ?? '',
        registerUrl: `/realms/${realm.name}/register${registerQs ? `?${registerQs}` : ''}`,
        forgotPasswordUrl: `/realms/${realm.name}/forgot-password${forgotPasswordQs ? `?${forgotPasswordQs}` : ''}`,
        passwordResetUnavailable: !(await this.emailOtp.canSend(realm)),
        // Only the providers of this step (or its fallback): a social step.
        identityProviders,
        csrfToken,
      },
      req,
      captcha ? { cspSources: captchaCspSources(captcha.provider) } : undefined,
    );
  }

  /** "Sign in with …" buttons for the social steps on the page. */
  private async providerButtons(
    realm: Realm,
    steps: RuntimeStep[],
  ): Promise<Array<{ alias: string; displayName: string; loginUrl: string }>> {
    const aliases = steps
      .map((s) => s.config?.['providerAlias'])
      .filter((a): a is string => typeof a === 'string');
    if (aliases.length === 0) return [];
    const providers = await this.prisma.identityProvider.findMany({
      where: { realmId: realm.id, alias: { in: aliases }, enabled: true },
      select: { alias: true, displayName: true },
    });
    return providers.map((p) => ({
      alias: p.alias,
      displayName: p.displayName ?? p.alias,
      loginUrl: `/realms/${realm.name}/broker/${encodeURIComponent(p.alias)}/login`,
    }));
  }

  /** The condition context: the whitelisted user, client and risk fields. */
  private async conditionContext(
    realm: Realm,
    user: User,
    state: Pick<AuthnTxnState, 'oauthParams' | 'riskLevel'>,
  ): Promise<ConditionContext> {
    const [groups, roles, factors, webauthnEnrolled] = await Promise.all([
      this.prisma.userGroup.findMany({
        where: { userId: user.id },
        select: { group: { select: { name: true } } },
      }),
      // Every role the user holds: direct, through groups and composites.
      loadEffectiveRoles(this.prisma, user.id),
      this.mfaService.getEnrolledFactors(user.id),
      this.webAuthnService.hasCredentials(user.id, realm.id),
    ]);
    return {
      user: {
        username: user.username,
        email: user.email,
        emailVerified: user.emailVerified,
        groups: groups.map((g) => g.group.name),
        roles: [...new Set(roles.map((r) => r.name))],
        totpEnrolled: factors.includes('totp'),
        webauthnEnrolled,
      },
      client: { clientId: state.oauthParams['client_id'] ?? null },
      risk: { level: state.riskLevel },
    };
  }

  private recordStepError(
    realm: Realm,
    state: AuthnTxnState,
    step: RuntimeStep,
    ip: string,
    message: string,
    username?: string,
  ): void {
    // The second-factor verifier records its own MFA error event.
    if (step.type === 'totp') return;
    void this.eventsService.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType.LOGIN_ERROR,
      userId: username === undefined ? (state.userId ?? undefined) : undefined,
      username: username ?? state.username,
      clientId: state.oauthParams['client_id'],
      ipAddress: ip,
      error: message,
    });
  }

  // ─── Replies ───────────────────────────────────────────────

  /**
   * A fresh start through the authorization endpoint, rebuilt from the
   * stored (or posted) OAuth request, so a restart gets everything `/auth`
   * does: validation, the binding, single sign-on and `prompt`. Without a
   * client (a sign-in to the account console) there is no authorization
   * request to rebuild, and the login page starts a new transaction.
   * `notice` says why on the login page (a fixed message per code).
   */
  private restartReply(
    realm: Realm,
    from: {
      oauthParams?: Record<string, string>;
      loginHint?: string | null;
      claims?: string | null;
    },
    notice: LoginNotice,
  ): Reply {
    const params = pickOAuthParams(from.oauthParams ?? {}, TXN_OAUTH_KEYS);
    if (!params['client_id']) {
      return { kind: 'redirect', url: `/realms/${realm.name}/login`, notice };
    }
    const qs = new URLSearchParams(params);
    if (from.loginHint) qs.set('login_hint', from.loginHint);
    if (from.claims) qs.set('claims', from.claims);
    return {
      kind: 'redirect',
      url: `/realms/${realm.name}/protocol/openid-connect/auth?${qs.toString()}`,
      notice,
    };
  }

  private unexpectedStep(): Reply {
    return {
      kind: 'error',
      status: 400,
      title: serverText('pageTitleSignInFailed'),
      message: UNEXPECTED_STEP_MESSAGE,
    };
  }

  private concurrent(): Reply {
    return {
      kind: 'error',
      status: 409,
      title: serverText('errorTitleSignInInProgress'),
      message: CONCURRENT_MESSAGE,
    };
  }

  private misconfiguredReply(): Extract<Reply, { kind: 'error' }> {
    return {
      kind: 'error',
      status: 503,
      title: serverText('errorTitleSignInUnavailable'),
      message: MISCONFIGURED_MESSAGE,
    };
  }

  private renderMisconfigured(
    realm: Realm,
    binding: Extract<FlowBindingResolution, { kind: 'misconfigured' }>,
    req: Request,
    res: Response,
  ): void {
    this.logger.error(
      `Login in realm ${realm.id} refused: ${binding.source} flow binding ${binding.flowId} is ${binding.reason}`,
    );
    this.renderError(realm, this.misconfiguredReply(), req, res);
  }

  private renderError(
    realm: Realm,
    reply: Extract<Reply, { kind: 'error' }>,
    req: Request,
    res: Response,
  ): void {
    res.status(reply.status);
    this.themeRender.render(
      res,
      realm,
      'login',
      'error',
      {
        pageTitle: reply.title,
        errorTitle: reply.title,
        errorMessage: reply.message,
        backUrl: `/realms/${realm.name}/login`,
      },
      req,
    );
  }

  /**
   * Answers in the shape the endpoint's page expects: the passkey script
   * reads JSON (`{ redirectUrl }` / `{ message }`), the forms follow
   * redirects and show themed error pages.
   */
  private send(
    endpoint: LoginEndpoint | 'page',
    realm: Realm,
    reply: Reply,
    req: Request,
    res: Response,
  ): void {
    if (reply.kind === 'redirect' && reply.notice) {
      res.cookie(LOGIN_NOTICE_COOKIE, reply.notice, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        maxAge: 60 * 1000,
        path: `/realms/${realm.name}`,
      });
    }
    if (endpoint === 'webauthn') {
      // The challenge handle is single use, whatever the outcome.
      res.clearCookie(WEBAUTHN_LOGIN_COOKIE, { path: `/realms/${realm.name}` });
      if (reply.kind === 'redirect') {
        res.status(200).json({ redirectUrl: reply.url });
      } else if (reply.kind === 'formPost') {
        res.status(200).json({ formPost: reply.formPost });
      } else {
        res
          .status(reply.status)
          .json({ statusCode: reply.status, message: reply.message });
      }
      return;
    }
    if (reply.kind === 'redirect') {
      res.redirect(302, reply.url);
    } else if (reply.kind === 'formPost') {
      this.themeRender.renderAuthorizationForm(res, realm, reply.formPost);
    } else {
      this.renderError(realm, reply, req, res);
    }
  }

  // ─── Cookies and lookups ───────────────────────────────────

  /** The restart notice for this page view, if any (shown once). */
  private takeNotice(realm: Realm, req: Request, res: Response): string {
    const code = (req.cookies as Record<string, string | undefined>)?.[
      LOGIN_NOTICE_COOKIE
    ];
    if (!code) return '';
    res.clearCookie(LOGIN_NOTICE_COOKIE, { path: `/realms/${realm.name}` });
    return Object.prototype.hasOwnProperty.call(LOGIN_NOTICES, code)
      ? LOGIN_NOTICES[code as LoginNotice]
      : '';
  }

  private txnCookie(req: Request): string | undefined {
    const value = (req.cookies as Record<string, string | undefined>)?.[
      AUTHN_TXN_COOKIE
    ];
    return value || undefined;
  }

  private setTxnCookie(realm: Realm, res: Response, token: string): void {
    res.cookie(AUTHN_TXN_COOKIE, token, {
      httpOnly: true,
      secure: true, // session/auth cookies must never traverse plain HTTP (localhost is a secure context)
      // Lax: /auth sets it on a navigation that an application on another
      // site started, and the redirect to the login page must carry it.
      // Every state-changing form still carries a CSRF token.
      sameSite: 'lax',
      maxAge: AUTHN_TXN_TTL_MS,
      path: `/realms/${realm.name}`,
    });
  }

  private clearTxnCookie(realm: Realm, res: Response): void {
    res.clearCookie(AUTHN_TXN_COOKIE, { path: `/realms/${realm.name}` });
  }

  private findClient(
    realm: Realm,
    clientId: string,
  ): Promise<Pick<Client, 'authFlowId'> | null> {
    return this.prisma.client.findUnique({
      where: { realmId_clientId: { realmId: realm.id, clientId } },
      select: { authFlowId: true },
    });
  }
}

/** Messages and the alternative view a login page shows. */
interface PageMessages {
  error: string;
  info: string;
  view?: 'password' | 'link';
  /** The last password attempt asked for the CAPTCHA widget (captcha=1). */
  captcha?: boolean;
}

/** Steps with the same key check the same thing (see canAttempt). */
function attemptKey(step: RuntimeStep): string {
  const alias = step.config?.['providerAlias'];
  return step.type === 'social' && typeof alias === 'string'
    ? `social:${alias}`
    : step.type;
}

/** Step types that check a password (the password-expiry gate applies). */
const PASSWORD_STEP_TYPES: ReadonlySet<string> = new Set(['password', 'ldap']);

/** Condition fields only a login knows (risk is assessed at sign-in). */
const SSO_UNKNOWN_CONDITION_FIELDS: ReadonlySet<string> = new Set([
  'risk.level',
]);

/** The OAuth request a transaction keeps (the form keys plus acr_values). */
const TXN_OAUTH_KEYS = [...OAUTH_FORM_PARAM_KEYS, 'acr_values'] as const;

function graphOf(flow: AuthenticationFlow): FlowGraph {
  return new FlowGraph(runtimeSteps(flow.steps));
}

function describeError(err: unknown): string {
  if (err instanceof HttpException) {
    const response = err.getResponse();
    if (typeof response === 'string') return response;
    if (response && typeof response === 'object' && 'message' in response) {
      const message: unknown = response.message;
      if (typeof message === 'string') return message;
      if (Array.isArray(message)) return message.join(', ');
    }
    return err.message;
  }
  return serverText('msgRequestNotProcessed');
}
