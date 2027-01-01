import {
  FlowRuntimeService,
  MAX_FLOW_FAILURES,
} from './flow-runtime.service.js';
import type { AuthnTxn, AuthnTxnState } from './authn-transaction.store.js';
import type { RuntimeStep } from './flow-graph.js';
import { ACR_MFA, ACR_PASSWORD } from '../authn-core/acr.js';
import { AUTHN_TXN_COOKIE } from '../authn-core/cookies.js';
import { mintFlowSessionProof } from '../authn-core/flow-contracts.js';
import { UnauthorizedException } from '@nestjs/common';
import { LoginCaptchaUnavailableException } from '../captcha/login-captcha.service.js';

const ENV = 'AUTH_FLOW_RUNTIME_ENABLED';

const realm = {
  id: 'realm-1',
  name: 'acme',
  authFlowsEnabled: true,
  webAuthnEnabled: true,
  registrationAllowed: false,
} as never;

const alice = {
  id: 'user-alice',
  username: 'alice',
  enabled: true,
  passwordHash: 'h',
  federationLink: null,
  email: 'a@x',
  emailVerified: true,
};

const step = (
  s: Partial<RuntimeStep> & Pick<RuntimeStep, 'id' | 'type' | 'order'>,
): RuntimeStep => ({ required: true, ...s });

function txnState(overrides: Partial<AuthnTxnState> = {}): AuthnTxnState {
  return {
    realmId: 'realm-1',
    flowId: 'flow-1',
    flowVersion: 2,
    oauthParams: {
      client_id: 'app',
      redirect_uri: 'https://app.example/cb',
      response_type: 'code',
      state: 'st',
    },
    requestedAcr: [],
    loginHint: null,
    claims: null,
    userId: null,
    mainStepId: 'pw',
    currentStepId: 'pw',
    synthetic: null,
    syntheticDone: [],
    enrolling: false,
    receipts: [],
    rememberMe: false,
    riskStepUp: false,
    riskScore: null,
    riskLevel: null,
    failures: 0,
    ...overrides,
  };
}

describe('FlowRuntimeService.dispatch', () => {
  let previousEnv: string | undefined;
  let steps: RuntimeStep[];
  let current: AuthnTxn;
  let store: Record<string, jest.Mock>;
  let handlers: Record<string, jest.Mock>;
  let verifier: { recordSuccess: jest.Mock };
  let events: { recordLoginEvent: jest.Mock };
  let resolver: { resolve: jest.Mock };
  let mfa: Record<string, jest.Mock>;
  let webAuthn: Record<string, jest.Mock>;
  let sessionIssuer: { issue: jest.Mock };
  let postAuth: { continueAuthorization: jest.Mock };
  let gates: { evaluate: jest.Mock };
  let theme: { render: jest.Mock };
  let runtime: FlowRuntimeService;
  let req: Record<string, unknown>;
  let res: Record<string, jest.Mock>;

  const flow = () => ({ id: 'flow-1', version: 2, steps, realmId: 'realm-1' });

  const password = (username = 'alice') => ({
    endpoint: 'password' as const,
    username,
    password: 'pw',
    rememberMe: false,
    deviceFingerprint: null,
    form: {},
  });
  const totp = { endpoint: 'totp' as const, code: '123456' };
  const passkey = {
    endpoint: 'webauthn' as const,
    response: {} as never,
    binding: 'b',
  };

  const committedState = (): AuthnTxnState =>
    store.commit.mock.calls.at(-1)?.[1] as AuthnTxnState;
  const redirectedTo = (): string => res.redirect.mock.calls.at(-1)?.[1];
  const renderedStatus = () => res.status.mock.calls.at(-1)?.[0];
  /** The restart notice code set on the browser, if any. */
  const notice = () =>
    res.cookie.mock.calls.find((c) => c[0] === 'IDENPLANE_LOGIN_NOTICE')?.[1];
  const AUTH_RESTART =
    /^\/realms\/acme\/protocol\/openid-connect\/auth\?client_id=app/;

  beforeEach(() => {
    previousEnv = process.env[ENV];
    process.env[ENV] = 'true';
    steps = [step({ id: 'pw', type: 'password', order: 1 })];
    current = {
      id: 'txn-1',
      version: 4,
      expiresAt: new Date(),
      state: txnState(),
    };

    store = {
      find: jest.fn(() => Promise.resolve({ status: 'active', txn: current })),
      begin: jest.fn((t: AuthnTxn) =>
        Promise.resolve({ ...t, version: t.version + 1 }),
      ),
      commit: jest.fn(
        (t: AuthnTxn, s: AuthnTxnState, o: { rotate?: boolean }) =>
          Promise.resolve({
            txn: { ...t, version: t.version + 1, state: s },
            token: o?.rotate ? 'rotated' : undefined,
          }),
      ),
      claim: jest.fn((t: AuthnTxn, s: AuthnTxnState = t.state) =>
        Promise.resolve(
          mintFlowSessionProof({
            txnId: t.id,
            realmId: 'realm-1',
            userId: s.userId as string,
            flowId: 'flow-1',
            flowVersion: 2,
          }),
        ),
      ),
      destroy: jest.fn(() => Promise.resolve()),
      create: jest.fn(),
    };
    handlers = {
      password: jest.fn(() =>
        Promise.resolve({
          kind: 'passed',
          userId: alice.id,
          amr: ['pwd'],
          user: alice,
        }),
      ),
      totp: jest.fn(() =>
        Promise.resolve({
          kind: 'passed',
          userId: alice.id,
          amr: ['otp'],
          factor: 'totp',
        }),
      ),
      webauthn: jest.fn(() =>
        Promise.resolve({
          kind: 'passed',
          userId: alice.id,
          amr: ['hwk'],
          user: alice,
        }),
      ),
    };
    resolver = {
      resolve: jest.fn(() =>
        Promise.resolve({ kind: 'bound', flow: flow(), source: 'realm' }),
      ),
    };
    mfa = {
      isMfaRequired: jest.fn().mockResolvedValue(false),
      isMfaEnabled: jest.fn().mockResolvedValue(false),
      // The factors a flow's totp step asks for follow isMfaEnabled here.
      hasFlowCodeFactor: jest.fn((id: string) => mfa.isMfaEnabled(id)),
      getEnrolledFactors: jest.fn().mockResolvedValue([]),
      createMfaEnrollment: jest.fn().mockResolvedValue('enrol-token'),
    };
    webAuthn = { hasCredentials: jest.fn().mockResolvedValue(false) };
    verifier = { recordSuccess: jest.fn() };
    events = { recordLoginEvent: jest.fn() };
    sessionIssuer = { issue: jest.fn().mockResolvedValue('session') };
    postAuth = {
      continueAuthorization: jest
        .fn()
        .mockResolvedValue('https://app.example/cb?code=c&state=st'),
    };
    gates = {
      evaluate: jest
        .fn()
        .mockResolvedValue({ kind: 'continue', riskStepUp: false }),
    };
    theme = { render: jest.fn() };
    const prisma = {
      client: { findUnique: jest.fn().mockResolvedValue({ authFlowId: null }) },
      userGroup: { findMany: jest.fn().mockResolvedValue([]) },
      userRole: { findMany: jest.fn().mockResolvedValue([]) },
    };

    runtime = new FlowRuntimeService(
      prisma as never,
      resolver as never,
      store as never,
      handlers as never,
      gates as never,
      verifier as never,
      sessionIssuer as never,
      postAuth as never,
      {
        validateAuthRequest: jest
          .fn()
          .mockResolvedValue({ id: 'client-pk', requiredAcr: null }),
      } as never,
      { findUserById: jest.fn().mockResolvedValue(alice) } as never,
      { getRiskRequiredAcr: jest.fn().mockResolvedValue(null) } as never,
      webAuthn as never,
      mfa as never,
      {} as never,
      events as never,
      theme as never,
      { formToken: () => 'csrf' } as never,
      { canSend: () => Promise.resolve(true) } as never, // emailOtp
      {} as never, // magicLinks
      {} as never, // broker
    );
    req = {
      cookies: { [AUTHN_TXN_COOKIE]: 'cookie-token' },
      headers: {},
      socket: { remoteAddress: '127.0.0.1' },
    };
    res = {
      cookie: jest.fn(),
      clearCookie: jest.fn(),
      redirect: jest.fn(),
      json: jest.fn(),
    };
    res.status = jest.fn(() => res);
  });

  afterEach(() => {
    if (previousEnv === undefined) delete process.env[ENV];
    else process.env[ENV] = previousEnv;
  });

  const dispatch = (
    submission: Parameters<FlowRuntimeService['dispatch']>[1],
  ) => runtime.dispatch(realm, submission, req as never, res as never);

  describe('legacy', () => {
    it('does nothing with the runtime switched off', async () => {
      delete process.env[ENV];
      expect(await dispatch(password())).toBe(false);
      expect(store.find).not.toHaveBeenCalled();
      expect(resolver.resolve).not.toHaveBeenCalled();
    });

    it('leaves a realm without flows (and no transaction) to the built-in login', async () => {
      req.cookies = {};
      const legacyRealm = { ...(realm as object), authFlowsEnabled: false };
      expect(
        await runtime.dispatch(
          legacyRealm as never,
          password(),
          req as never,
          res as never,
        ),
      ).toBe(false);
      expect(resolver.resolve).not.toHaveBeenCalled();
    });

    it('leaves a login the resolver calls legacy to the built-in login', async () => {
      req.cookies = {};
      resolver.resolve.mockResolvedValue({ kind: 'legacy' });
      expect(await dispatch(password())).toBe(false);
    });

    it('never falls back to the built-in login in a bound realm without a transaction', async () => {
      req.cookies = {};
      expect(await dispatch(password())).toBe(true);
      expect(handlers.password).not.toHaveBeenCalled();
      // The form has no OAuth request: the login page starts afresh.
      expect(redirectedTo()).toBe('/realms/acme/login');
      expect(notice()).toBe('invalid');
    });

    it('answers 503 for a misconfigured binding without a transaction', async () => {
      req.cookies = {};
      resolver.resolve.mockResolvedValue({
        kind: 'misconfigured',
        reason: 'flow_invalid',
        flowId: 'f',
        source: 'realm',
      });
      expect(await dispatch(password())).toBe(true);
      expect(renderedStatus()).toBe(503);
    });
  });

  describe('wrong endpoint', () => {
    it('answers 400 and ends the transaction', async () => {
      expect(await dispatch(totp)).toBe(true);
      expect(renderedStatus()).toBe(400);
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
      expect(handlers.totp).not.toHaveBeenCalled();
      expect(store.begin).not.toHaveBeenCalled();
      expect(res.clearCookie).toHaveBeenCalledWith(AUTHN_TXN_COOKIE, {
        path: '/realms/acme',
      });
    });

    it('answers a passkey post in JSON', async () => {
      await dispatch(passkey);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ statusCode: 400 }),
      );
    });

    it.each([
      ['webauthn', 'This step signs in with a passkey'],
      ['social', 'This step signs in with an identity provider'],
    ])(
      'answers a password on a %s step with no password fallback with the same step and a message, keeping the transaction',
      async (type, message) => {
        steps = [
          step({
            id: 'only',
            type: type as RuntimeStep['type'],
            order: 1,
            ...(type === 'social' ? { config: { providerAlias: 'gh' } } : {}),
          }),
        ];
        current.state = txnState({ mainStepId: 'only', currentStepId: 'only' });
        expect(await dispatch(password())).toBe(true);

        const url = new URL(redirectedTo(), 'https://idp.test');
        expect(url.pathname).toBe('/realms/acme/login');
        expect(url.searchParams.get('error')).toContain(message);
        // Nothing verified, locked, counted, committed or ended.
        expect(handlers.password).not.toHaveBeenCalled();
        expect(store.begin).not.toHaveBeenCalled();
        expect(store.commit).not.toHaveBeenCalled();
        expect(store.destroy).not.toHaveBeenCalled();
        expect(res.clearCookie).not.toHaveBeenCalled();
      },
    );

    it('answers a password on a passkey step whose fallback is not a password the same way', async () => {
      steps = [
        step({ id: 'pk', type: 'webauthn', order: 1, fallbackStepId: 'ml' }),
        step({ id: 'ml', type: 'magic_link', order: 2 }),
      ];
      current.state = txnState({ mainStepId: 'pk', currentStepId: 'pk' });
      await dispatch(password());
      expect(redirectedTo()).toMatch(/^\/realms\/acme\/login\?error=/);
      expect(handlers.password).not.toHaveBeenCalled();
      expect(store.destroy).not.toHaveBeenCalled();
    });

    it('still ends the transaction for a password posted on a second-factor step', async () => {
      steps = [
        step({ id: 'pw', type: 'password', order: 1 }),
        step({ id: 'otp', type: 'totp', order: 2 }),
      ];
      current.state = txnState({
        mainStepId: 'pw',
        currentStepId: 'otp',
        userId: alice.id,
      });
      await dispatch(password());
      expect(renderedStatus()).toBe(400);
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
      expect(handlers.password).not.toHaveBeenCalled();
    });

    it('treats the endpoint of the current step’s fallback as declining it', async () => {
      steps = [
        step({ id: 'pk', type: 'webauthn', order: 1, fallbackStepId: 'pw' }),
        step({ id: 'pw', type: 'password', order: 2 }),
      ];
      current.state = txnState({ mainStepId: 'pk', currentStepId: 'pk' });
      await dispatch(password());
      expect(handlers.password).toHaveBeenCalledWith(
        realm,
        expect.objectContaining({ id: 'pw' }),
        expect.anything(),
        null,
        expect.any(String),
      );
      expect(store.destroy).not.toHaveBeenCalled();
    });
  });

  describe('outcomes', () => {
    it('failed with a fallback moves to the fallback', async () => {
      steps = [
        step({ id: 'pk', type: 'webauthn', order: 1, fallbackStepId: 'pw' }),
        step({ id: 'pw', type: 'password', order: 2 }),
      ];
      current.state = txnState({ mainStepId: 'pk', currentStepId: 'pk' });
      handlers.webauthn.mockResolvedValue({ kind: 'failed', message: 'No.' });
      await dispatch(passkey);
      expect(committedState()).toMatchObject({
        currentStepId: 'pw',
        mainStepId: 'pk',
        failures: 1,
        userId: null,
        receipts: [],
      });
      expect(res.json).toHaveBeenCalledWith({
        redirectUrl: '/realms/acme/login?error=No.',
      });
      expect(store.destroy).not.toHaveBeenCalled();
    });

    it('failed without a fallback stays on the step with an error', async () => {
      handlers.password.mockResolvedValue({
        kind: 'failed',
        message: 'Invalid credentials',
      });
      await dispatch(password());
      expect(committedState()).toMatchObject({
        currentStepId: 'pw',
        failures: 1,
      });
      expect(redirectedTo()).toBe(
        '/realms/acme/login?error=Invalid+credentials',
      );
    });

    it(`starts over after ${MAX_FLOW_FAILURES} failures`, async () => {
      current.state = txnState({ failures: MAX_FLOW_FAILURES - 1 });
      handlers.password.mockResolvedValue({ kind: 'failed', message: 'x' });
      await dispatch(password());
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
      expect(store.commit).not.toHaveBeenCalled();
      expect(redirectedTo()).toMatch(AUTH_RESTART);
      expect(notice()).toBe('too_many_failures');
    });

    it('locked never takes the fallback: the transaction ends', async () => {
      steps = [
        step({ id: 'pw', type: 'password', order: 1 }),
        step({ id: 'otp', type: 'totp', order: 2, fallbackStepId: 'pw2' }),
        step({ id: 'pw2', type: 'password', order: 3 }),
      ];
      current.state = txnState({
        userId: alice.id,
        mainStepId: 'otp',
        currentStepId: 'otp',
      });
      handlers.totp.mockResolvedValue({ kind: 'locked', message: 'Too many.' });
      await dispatch(totp);
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
      expect(store.commit).not.toHaveBeenCalled();
      // A restart goes through /auth, rebuilt from the stored request.
      expect(redirectedTo()).toMatch(AUTH_RESTART);
      expect(notice()).toBe('locked');
    });

    it('a thrown error never takes the fallback: the transaction ends', async () => {
      steps = [
        step({ id: 'pk', type: 'webauthn', order: 1, fallbackStepId: 'pw' }),
        step({ id: 'pw', type: 'password', order: 2 }),
      ];
      current.state = txnState({ mainStepId: 'pk', currentStepId: 'pk' });
      handlers.webauthn.mockRejectedValue(new Error('boom'));
      await dispatch(passkey);
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
      expect(store.commit).not.toHaveBeenCalled();
    });

    it('rejects the loser of a concurrent submission without ending the transaction', async () => {
      store.begin.mockResolvedValue(null);
      await dispatch(password());
      expect(renderedStatus()).toBe(409);
      expect(handlers.password).not.toHaveBeenCalled();
      expect(store.destroy).not.toHaveBeenCalled();
    });
  });

  describe('identified-user pin', () => {
    beforeEach(() => {
      steps = [
        step({ id: 'pw', type: 'password', order: 1 }),
        step({ id: 'otp', type: 'totp', order: 2, fallbackStepId: 'pw2' }),
        step({ id: 'pw2', type: 'password', order: 3 }),
      ];
      current.state = txnState({
        userId: alice.id,
        mainStepId: 'otp',
        currentStepId: 'pw2',
        receipts: [{ stepId: 'pw', kind: 'password', amr: ['pwd'], at: '' }],
      });
    });

    it('hands the identified user to the fallback handler', async () => {
      await dispatch(password('alice'));
      expect(handlers.password).toHaveBeenCalledWith(
        realm,
        expect.objectContaining({ id: 'pw2' }),
        expect.anything(),
        alice,
        expect.any(String),
      );
    });

    it('fails closed when a fallback answers for another user', async () => {
      handlers.password.mockResolvedValue({ kind: 'user_mismatch' });
      await dispatch(password('mallory'));
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
      expect(sessionIssuer.issue).not.toHaveBeenCalled();
      expect(store.claim).not.toHaveBeenCalled();
    });

    it('fails closed when a passkey belongs to another user', async () => {
      current.state = { ...current.state, currentStepId: 'otp' };
      steps = [
        step({ id: 'pw', type: 'password', order: 1 }),
        step({ id: 'pk', type: 'webauthn', order: 2 }),
      ];
      current.state = {
        ...current.state,
        mainStepId: 'pk',
        currentStepId: 'pk',
      };
      handlers.webauthn.mockResolvedValue({ kind: 'user_mismatch' });
      await dispatch(passkey);
      expect(handlers.webauthn).toHaveBeenCalledWith(
        realm,
        expect.anything(),
        alice.id,
        expect.any(String),
      );
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
    });
  });

  describe('CAPTCHA on a password step (captchaOnLogin)', () => {
    const captchaRealm = {
      ...(realm as object),
      captchaOnLogin: true,
      captchaProvider: 'hcaptcha',
      hcaptchaSiteKey: 'hc-site',
    } as never;
    let loginCaptcha: {
      enforce: jest.Mock;
      enforceFor: jest.Mock;
      isRequired: jest.Mock;
      isRequiredFor: jest.Mock;
    };
    const dispatchIn = (
      r: never,
      submission: Parameters<FlowRuntimeService['dispatch']>[1],
    ) => runtime.dispatch(r, submission, req as never, res as never);
    const withToken = () => ({
      ...password(),
      form: { 'h-captcha-response': 'hc-token' },
    });

    beforeEach(() => {
      loginCaptcha = {
        enforce: jest.fn().mockResolvedValue(undefined),
        enforceFor: jest.fn().mockResolvedValue(undefined),
        isRequired: jest.fn().mockResolvedValue(false),
        isRequiredFor: jest.fn().mockResolvedValue(false),
      };
      Object.assign(runtime, { loginCaptcha });
    });

    it('checks the CAPTCHA for the named account before the password', async () => {
      await dispatchIn(captchaRealm, withToken());
      expect(loginCaptcha.enforceFor).toHaveBeenCalledWith(
        captchaRealm,
        expect.any(String),
        'alice',
        'hc-token',
        expect.any(String),
      );
      expect(handlers.password).toHaveBeenCalled();
      expect(loginCaptcha.enforceFor.mock.invocationCallOrder[0]).toBeLessThan(
        handlers.password.mock.invocationCallOrder[0],
      );
    });

    it('checks it for the identified user on a later password step', async () => {
      steps = [
        step({ id: 'pk', type: 'webauthn', order: 1 }),
        step({ id: 'pw', type: 'password', order: 2 }),
      ];
      current.state = txnState({
        userId: alice.id,
        mainStepId: 'pw',
        currentStepId: 'pw',
        receipts: [{ stepId: 'pk', amr: ['hwk'], at: 1 }] as never,
      });
      await dispatchIn(captchaRealm, withToken());
      expect(loginCaptcha.enforce).toHaveBeenCalledWith(
        captchaRealm,
        expect.any(String),
        alice.id,
        'hc-token',
        expect.any(String),
      );
      expect(loginCaptcha.enforceFor).not.toHaveBeenCalled();
    });

    it('refuses a missing or wrong CAPTCHA like a wrong password, without checking or counting anything', async () => {
      loginCaptcha.enforceFor.mockRejectedValue(
        new UnauthorizedException('Invalid credentials'),
      );
      await dispatchIn(captchaRealm, password());
      expect(handlers.password).not.toHaveBeenCalled();
      expect(store.begin).not.toHaveBeenCalled();
      expect(store.commit).not.toHaveBeenCalled();
      expect(store.destroy).not.toHaveBeenCalled();
      const url = new URL(redirectedTo(), 'https://idp.example');
      expect(url.pathname).toBe('/realms/acme/login');
      expect(url.searchParams.get('error')).toBe('Invalid credentials');
      expect(url.searchParams.get('captcha')).toBe('1');
    });

    it('fails closed when the CAPTCHA cannot be verified', async () => {
      loginCaptcha.enforceFor.mockRejectedValue(
        new LoginCaptchaUnavailableException(),
      );
      await dispatchIn(captchaRealm, password());
      expect(handlers.password).not.toHaveBeenCalled();
      const url = new URL(redirectedTo(), 'https://idp.example');
      expect(url.searchParams.get('error')).toBe(
        'Sign-in is temporarily unavailable. Please try again later.',
      );
    });

    it('asks for the widget after a failed password once one is required', async () => {
      handlers.password.mockResolvedValue({
        kind: 'failed',
        message: 'Invalid credentials',
      });
      loginCaptcha.isRequiredFor.mockResolvedValue(true);
      await dispatchIn(captchaRealm, password());
      expect(loginCaptcha.isRequiredFor).toHaveBeenCalledWith(
        captchaRealm,
        expect.any(String),
        'alice',
      );
      const url = new URL(redirectedTo(), 'https://idp.example');
      expect(url.searchParams.get('error')).toBe('Invalid credentials');
      expect(url.searchParams.get('captcha')).toBe('1');
    });

    it('does nothing with captchaOnLogin off', async () => {
      handlers.password.mockResolvedValue({
        kind: 'failed',
        message: 'Invalid credentials',
      });
      await dispatch(password());
      expect(loginCaptcha.enforceFor).not.toHaveBeenCalled();
      expect(loginCaptcha.isRequiredFor).not.toHaveBeenCalled();
      expect(redirectedTo()).not.toContain('captcha=1');
    });

    it('renders the widget on the password step, with the provider in the page CSP', async () => {
      await runtime.showLoginPage(
        captchaRealm,
        { captcha: '1' },
        req as never,
        res as never,
      );
      const [, , , view, locals, , options] = theme.render.mock.calls.at(
        -1,
      ) as unknown[];
      expect(view).toBe('login');
      expect(locals).toMatchObject({
        captcha: { provider: 'hcaptcha', siteKey: 'hc-site' },
      });
      expect(
        (options as { cspSources: Record<string, string[]> }).cspSources[
          'script-src'
        ],
      ).toContain('https://hcaptcha.com');
    });

    it('renders no widget while none is required', async () => {
      await runtime.showLoginPage(captchaRealm, {}, req as never, res as never);
      expect(loginCaptcha.isRequired).toHaveBeenCalled();
      const [, , , , locals, , options] = theme.render.mock.calls.at(
        -1,
      ) as unknown[];
      expect(locals).toMatchObject({ captcha: null });
      expect(options).toBeUndefined();
    });
  });

  describe('passing steps', () => {
    it('identifies, runs the gates once, rotates the cookie and moves on', async () => {
      steps = [
        step({ id: 'pw', type: 'password', order: 1 }),
        step({ id: 'otp', type: 'totp', order: 2 }),
      ];
      mfa.isMfaEnabled.mockResolvedValue(true);
      await dispatch({ ...password(), rememberMe: true });
      expect(gates.evaluate).toHaveBeenCalledTimes(1);
      expect(gates.evaluate.mock.calls[0][2]).toMatchObject({
        form: current.state.oauthParams,
        skipPasswordExpiry: false,
      });
      expect(store.commit.mock.calls[0][2]).toEqual({ rotate: true });
      expect(committedState()).toMatchObject({
        userId: alice.id,
        rememberMe: true,
        mainStepId: 'otp',
        currentStepId: 'otp',
        receipts: [expect.objectContaining({ stepId: 'pw', amr: ['pwd'] })],
      });
      expect(res.cookie).toHaveBeenCalledWith(
        AUTHN_TXN_COOKIE,
        'rotated',
        expect.objectContaining({ httpOnly: true, secure: true }),
      );
      expect(redirectedTo()).toBe('/realms/acme/totp');
    });

    it('a gate block ends the transaction', async () => {
      gates.evaluate.mockResolvedValue({
        kind: 'block',
        redirectUrl: '/realms/acme/change-password?token=t',
      });
      await dispatch(password());
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
      expect(redirectedTo()).toBe('/realms/acme/change-password?token=t');
      expect(sessionIssuer.issue).not.toHaveBeenCalled();
    });

    it('skips password expiry after a passkey identification', async () => {
      steps = [step({ id: 'pk', type: 'webauthn', order: 1 })];
      current.state = txnState({ mainStepId: 'pk', currentStepId: 'pk' });
      await dispatch(passkey);
      expect(gates.evaluate.mock.calls[0][2]).toMatchObject({
        skipPasswordExpiry: true,
      });
    });

    it('finalises: claim, session with the proof and ACR/AMR from receipts, then consent / code', async () => {
      await dispatch(password());
      expect(store.claim).toHaveBeenCalledTimes(1);
      const [, user, context, , , options] = sessionIssuer.issue.mock.calls[0];
      expect(user).toBe(alice);
      expect(context).toEqual({
        acr: ACR_PASSWORD,
        amr: ['pwd'],
        authTime: expect.any(Date),
      });
      expect(options.proof).toMatchObject({ kind: 'flow', userId: alice.id });
      expect(postAuth.continueAuthorization).toHaveBeenCalledWith(
        realm,
        alice,
        expect.objectContaining({ id: 'client-pk' }),
        current.state.oauthParams,
        // The same auth_time as the session, for silent SSO later.
        context,
        // The request, for a pending SAML request of a client-less sign-in.
        expect.objectContaining({ cookies: expect.any(Object) }),
      );
      expect(redirectedTo()).toBe('https://app.example/cb?code=c&state=st');
    });

    it('a lost claim issues no session', async () => {
      store.claim.mockResolvedValue(null);
      await dispatch(password());
      expect(sessionIssuer.issue).not.toHaveBeenCalled();
      expect(renderedStatus()).toBe(409);
    });

    it('adds a TOTP assurance step when MFA is required and the user has a factor', async () => {
      mfa.isMfaRequired.mockResolvedValue(true);
      mfa.isMfaEnabled.mockResolvedValue(true);
      await dispatch(password());
      expect(store.claim).not.toHaveBeenCalled();
      expect(committedState()).toMatchObject({ synthetic: 'totp' });
      expect(redirectedTo()).toBe('/realms/acme/totp');
    });

    it('finalises at MFA after the assurance step', async () => {
      current.state = txnState({
        userId: alice.id,
        synthetic: 'totp',
        currentStepId: '__assurance_totp',
        receipts: [{ stepId: 'pw', kind: 'password', amr: ['pwd'], at: '' }],
      });
      mfa.isMfaRequired.mockResolvedValue(true);
      mfa.isMfaEnabled.mockResolvedValue(true);
      await dispatch(totp);
      expect(handlers.totp).toHaveBeenCalledWith(
        realm,
        alice.id,
        totp,
        current.id,
        expect.any(String),
        'app',
      );
      expect(verifier.recordSuccess).toHaveBeenCalledWith(
        realm,
        alice.id,
        'totp',
        expect.any(String),
        'app',
      );
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'LOGIN',
          clientId: 'app',
          details: { acr: ACR_MFA, amr: ['pwd', 'otp'] },
        }),
      );
      expect(sessionIssuer.issue.mock.calls[0][2]).toEqual({
        acr: ACR_MFA,
        amr: ['pwd', 'otp'],
        authTime: expect.any(Date),
      });
    });

    it('ends the transaction with an OIDC error if enrolment is unavailable', async () => {
      mfa.isMfaRequired.mockResolvedValue(true);
      mfa.createMfaEnrollment.mockRejectedValue(new Error('unavailable'));
      await dispatch(password());
      const url = new URL(redirectedTo());
      expect(url.searchParams.get('error')).toBe(
        'unmet_authentication_requirements',
      );
      expect(url.searchParams.get('state')).toBe('st');
      expect(store.destroy).toHaveBeenCalled();
      expect(sessionIssuer.issue).not.toHaveBeenCalled();
    });

    it('takes the enrolment detour when MFA is required and the user has none', async () => {
      mfa.isMfaRequired.mockResolvedValue(true);
      await dispatch(password());
      expect(mfa.createMfaEnrollment).toHaveBeenCalledWith(
        expect.objectContaining({ authnTxnId: 'txn-1', userId: alice.id }),
      );
      expect(committedState()).toMatchObject({ enrolling: true });
      expect(redirectedTo()).toMatch(/\/account\/totp-setup/);
      expect(sessionIssuer.issue).not.toHaveBeenCalled();
    });

    it('asks for a passkey as the second factor where the realm counts passkeys', async () => {
      mfa.isMfaRequired.mockResolvedValue(true);
      webAuthn.hasCredentials.mockResolvedValue(true);
      await runtime.dispatch(
        { ...(realm as object), webAuthnMfaEnabled: true } as never,
        password(),
        req as never,
        res as never,
      );
      expect(committedState()).toMatchObject({ synthetic: 'webauthn' });
      expect(mfa.createMfaEnrollment).not.toHaveBeenCalled();
    });

    it('does not count a passkey as a second factor where the realm does not', async () => {
      mfa.isMfaRequired.mockResolvedValue(true);
      webAuthn.hasCredentials.mockResolvedValue(true);
      await dispatch(password());
      expect(committedState()).toMatchObject({ enrolling: true });
    });
  });

  describe('enrolment detour', () => {
    const enrollment = (overrides = {}) => ({
      userId: alice.id,
      realmId: 'realm-1',
      factor: 'totp' as const,
      verified: true,
      authnTxnId: 'txn-1',
      ...overrides,
    });

    beforeEach(() => {
      steps = [
        step({ id: 'pw', type: 'password', order: 1 }),
        step({ id: 'otp', type: 'totp', order: 2 }),
      ];
      current.state = txnState({
        userId: alice.id,
        mainStepId: 'otp',
        currentStepId: 'otp',
        enrolling: true,
        receipts: [{ stepId: 'pw', kind: 'password', amr: ['pwd'], at: '' }],
      });
      mfa.isMfaEnabled.mockResolvedValue(true);
    });

    const resume = (e: ReturnType<typeof enrollment>) =>
      runtime.resumeAfterEnrolment(realm, e, req as never, res as never);

    it('ends the linked transaction on Cancel without issuing a session', async () => {
      await expect(
        runtime.cancelEnrolment(
          realm,
          enrollment(),
          req as never,
          res as never,
        ),
      ).resolves.toBe(true);
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
      expect(res.clearCookie).toHaveBeenCalledWith(AUTHN_TXN_COOKIE, {
        path: '/realms/acme',
      });
      expect(sessionIssuer.issue).not.toHaveBeenCalled();
    });

    it('leaves a newer transaction and its cookie alone on Cancel', async () => {
      await expect(
        runtime.cancelEnrolment(
          realm,
          enrollment({ authnTxnId: 'txn-old' }),
          req as never,
          res as never,
        ),
      ).resolves.toBe(false);
      expect(store.destroy).toHaveBeenCalledWith('txn-old');
      expect(store.destroy).not.toHaveBeenCalledWith('txn-1');
      expect(res.clearCookie).not.toHaveBeenCalled();
    });

    it('returns an OIDC error if the new factor disappeared before Continue', async () => {
      mfa.isMfaEnabled.mockResolvedValue(false);
      await resume(enrollment());
      const url = new URL(redirectedTo());
      expect(url.searchParams.get('error')).toBe(
        'unmet_authentication_requirements',
      );
      expect(url.searchParams.get('state')).toBe('st');
      expect(sessionIssuer.issue).not.toHaveBeenCalled();
    });

    it('resumes the flow with the new factor as the step receipt', async () => {
      await resume(enrollment());
      expect(sessionIssuer.issue.mock.calls[0][2]).toEqual({
        acr: ACR_MFA,
        amr: ['pwd', 'otp'],
        authTime: expect.any(Date),
      });
    });

    it.each([
      ['sms', 'sms'],
      ['email', 'otp'],
      ['webauthn', 'hwk'],
    ] as const)(
      'records a %s enrolment with its own method (%s)',
      async (factor, amr) => {
        await resume(enrollment({ factor }));
        expect(sessionIssuer.issue.mock.calls[0][2]).toEqual({
          acr: ACR_MFA,
          amr: ['pwd', amr],
          authTime: expect.any(Date),
        });
      },
    );

    it.each([
      ['another transaction', { authnTxnId: 'txn-other' }],
      ['another user', { userId: 'user-mallory' }],
    ])('fails closed for %s', async (_label, overrides) => {
      await resume(enrollment(overrides));
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
      expect(sessionIssuer.issue).not.toHaveBeenCalled();
      expect(redirectedTo()).toBe('/realms/acme/login');
      expect(notice()).toBe('invalid');
    });

    it('fails closed when the transaction is not waiting for enrolment', async () => {
      current.state = { ...current.state, enrolling: false };
      await resume(enrollment());
      expect(sessionIssuer.issue).not.toHaveBeenCalled();
    });
  });

  describe('pinned flow', () => {
    it('restarts when the flow version changed', async () => {
      resolver.resolve.mockResolvedValue({
        kind: 'bound',
        flow: { ...flow(), version: 3 },
        source: 'realm',
      });
      await dispatch(password());
      expect(handlers.password).not.toHaveBeenCalled();
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
      expect(redirectedTo()).toMatch(AUTH_RESTART);
      expect(redirectedTo()).toContain('redirect_uri=');
      expect(notice()).toBe('flow_changed');
    });

    it('restarts when the transaction expired', async () => {
      store.find.mockResolvedValue({ status: 'expired', txn: current });
      await dispatch(password());
      expect(handlers.password).not.toHaveBeenCalled();
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
    });

    it('refuses an unknown transaction instead of falling back', async () => {
      store.find.mockResolvedValue({ status: 'missing' });
      expect(await dispatch(password())).toBe(true);
      expect(handlers.password).not.toHaveBeenCalled();
      expect(redirectedTo()).toBe('/realms/acme/login');
      expect(notice()).toBe('invalid');
    });
  });
  describe('plugin (auth-provider) steps', () => {
    const pluginStep = step({
      id: 'hw',
      type: 'plugin',
      order: 1,
      config: { plugin: 'hardware-token' },
    });
    const submission = {
      endpoint: 'plugin' as const,
      fields: { code: '123456' },
    };
    let plugins: { getAuthProvider: jest.Mock };

    beforeEach(() => {
      steps = [pluginStep];
      current.state = txnState({ mainStepId: 'hw', currentStepId: 'hw' });
      handlers.plugin = jest.fn(() =>
        Promise.resolve({
          kind: 'passed',
          userId: alice.id,
          amr: [],
          user: alice,
        }),
      );
      plugins = {
        getAuthProvider: jest.fn().mockReturnValue({
          name: 'hardware-token',
          displayName: 'Hardware token',
          fields: [{ name: 'code', label: 'Token code' }],
        }),
      };
      (runtime as unknown as { plugins: unknown }).plugins = plugins;
    });

    it('runs the plugin handler and signs the identified user in', async () => {
      expect(await dispatch(submission)).toBe(true);
      expect(handlers.plugin).toHaveBeenCalledWith(
        realm,
        pluginStep,
        submission,
        null,
        expect.any(String),
      );
      const [, user, context] = sessionIssuer.issue.mock.calls[0];
      expect(user).toBe(alice);
      // An identifying step of its own factor: the password level, no AMR.
      expect(context).toEqual({
        acr: ACR_PASSWORD,
        amr: [],
        authTime: expect.any(Date),
      });
    });

    it('never falls back to the built-in login without a transaction', async () => {
      req.cookies = {};
      expect(await dispatch(submission)).toBe(false);
      expect(handlers.plugin).not.toHaveBeenCalled();
    });

    it('ends the transaction when the plugin fails closed', async () => {
      handlers.plugin.mockRejectedValue(new Error('plugin disabled'));
      await dispatch(submission);
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
      expect(sessionIssuer.issue).not.toHaveBeenCalled();
    });

    it('refuses the plugin endpoint on another step', async () => {
      steps = [step({ id: 'pw', type: 'password', order: 1 })];
      current.state = txnState();
      await dispatch(submission);
      expect(handlers.plugin).not.toHaveBeenCalled();
      expect(store.destroy).toHaveBeenCalledWith('txn-1');
    });

    it('renders the plugin page with the fields the plugin declares', async () => {
      await runtime.showLoginPage(realm, {}, req as never, res as never);
      const [, , , view, locals] = theme.render.mock.calls.at(-1) as unknown[];
      expect(view).toBe('plugin-step');
      expect(locals).toMatchObject({
        stepTitle: 'Hardware token',
        fields: [{ name: 'code', label: 'Token code', type: 'text' }],
        csrfToken: 'csrf',
      });
    });

    it('shows the misconfiguration page when the plugin is not enabled here', async () => {
      plugins.getAuthProvider.mockReturnValue(null);
      await runtime.showLoginPage(realm, {}, req as never, res as never);
      expect(renderedStatus()).toBe(503);
      const [, , , view] = theme.render.mock.calls.at(-1) as unknown[];
      expect(view).toBe('error');
    });
  });
});
