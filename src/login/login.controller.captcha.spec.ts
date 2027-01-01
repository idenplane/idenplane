import { encodeOAuthCookie } from './hosted-oauth.js';
import { CsrfService } from '../common/csrf/csrf.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Realm, User } from '@prisma/client';
import type { Request, Response } from 'express';
import { LoginController } from './login.controller.js';
import { describeScopes } from '../consent/scope-descriptions.js';
import { LoginCaptchaUnavailableException } from '../captcha/login-captcha.service.js';
import { ForgotPasswordDto, type LoginDto } from './dto/login.dto.js';

/**
 * The CAPTCHA parts of the hosted sign-in and forgot-password pages:
 * the widget only when a CAPTCHA is required, the token handed to the
 * check, and the answers. LoginCaptchaService and CaptchaService are stubs:
 * no provider is ever called.
 */
describe('LoginController CAPTCHA', () => {
  const IP = '203.0.113.9';
  const crypto = new CryptoService();
  let loginService: { validateCredentials: jest.Mock };
  let themeRender: { render: jest.Mock };
  let loginCaptcha: {
    isRequired: jest.Mock;
    isRequiredFor: jest.Mock;
    enforce: jest.Mock;
  };
  let captcha: { verifyToken: jest.Mock };
  let prisma: {
    $transaction: jest.Mock;
    verificationToken: { findUnique: jest.Mock; deleteMany: jest.Mock };
    identityProvider: { findMany: jest.Mock };
    user: {
      findUnique: jest.Mock;
      findMany: jest.Mock;
      findFirst: jest.Mock;
      create: jest.Mock;
      updateManyAndReturn: jest.Mock;
      updateMany: jest.Mock;
    };
  };
  let emailService: { isConfigured: jest.Mock };
  let verification: { validateToken: jest.Mock };
  let registration: {
    sendVerificationEmail: jest.Mock;
    verifyEmail: jest.Mock;
  };
  let autoAssign: jest.Mock;
  let passwordPolicy: { validate: jest.Mock; recordHistory: jest.Mock };
  let sessions: { revokeAllUserSessions: jest.Mock };
  let events: { recordLoginEvent: jest.Mock };
  let controller: LoginController;
  let getRegistrationAttributes: jest.Mock;
  const oauth = { authorizeWithUser: jest.fn() };
  const consent = {
    getConsentRequest: jest.fn(),
    preferences: jest.fn(),
    approveRequest: jest.fn(),
  };

  const realm = (over: Partial<Realm> = {}): Realm =>
    ({
      id: 'realm-1',
      name: 'acme',
      registrationAllowed: false,
      webAuthnEnabled: false,
      captchaEnabled: false,
      captchaOnLogin: true,
      captchaLoginAfterFailures: 3,
      captchaOnResetPassword: false,
      allowedEmailDomains: [],
      captchaProvider: 'hcaptcha',
      hcaptchaSiteKey: 'hc-site',
      recaptchaSiteKey: null,
      ...over,
    }) as Realm;

  const req = () =>
    ({
      cookies: { csrf: 'csrf-token' },
      headers: { 'user-agent': 'jest' },
      socket: { remoteAddress: IP },
      ip: IP,
    }) as unknown as Request;
  const res = () =>
    ({
      cookie: jest.fn(),
      redirect: jest.fn(),
      status: jest.fn(),
      setHeader: jest.fn(),
      clearCookie: jest.fn(),
    }) as unknown as Response & { redirect: jest.Mock };

  /** The view model and render options of the last rendered page. */
  const rendered = () => {
    const call = themeRender.render.mock.calls.at(-1)!;
    return {
      page: call[3] as string,
      vars: call[4] as Record<string, unknown>,
      options: call[6] as { cspSources?: Record<string, string[]> } | undefined,
    };
  };

  beforeEach(() => {
    loginService = { validateCredentials: jest.fn() };
    themeRender = { render: jest.fn() };
    loginCaptcha = {
      isRequired: jest.fn().mockResolvedValue(false),
      isRequiredFor: jest.fn().mockResolvedValue(false),
      enforce: jest.fn().mockResolvedValue(undefined),
    };
    captcha = { verifyToken: jest.fn().mockResolvedValue(undefined) };
    prisma = {
      $transaction: jest.fn((write: (tx: typeof prisma) => unknown) =>
        write(prisma),
      ),
      verificationToken: { findUnique: jest.fn(), deleteMany: jest.fn() },
      identityProvider: { findMany: jest.fn().mockResolvedValue([]) },
      user: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'new-user' }),
        updateManyAndReturn: jest.fn(),
        updateMany: jest.fn(),
      },
    };
    emailService = { isConfigured: jest.fn().mockResolvedValue(false) };
    verification = { validateToken: jest.fn() };
    registration = {
      sendVerificationEmail: jest.fn().mockResolvedValue(false),
      verifyEmail: jest.fn().mockResolvedValue({ success: true }),
    };
    passwordPolicy = {
      validate: jest.fn().mockResolvedValue({ valid: true }),
      recordHistory: jest.fn(),
    };
    sessions = { revokeAllUserSessions: jest.fn() };
    events = { recordLoginEvent: jest.fn().mockResolvedValue(undefined) };
    const csrfService = {
      formToken: CsrfService.prototype.formToken,
      refreshFormToken: CsrfService.prototype.refreshFormToken,
      isToken: () => false,
      assertValid: CsrfService.prototype.assertValid,
      generateToken: () => 'csrf-token',
      cookieName: () => 'csrf',
      validate: () => true,
    };
    const config = {
      get: (key: string, fallback?: string) =>
        key === 'BASE_URL' ? 'https://idp.example.com' : fallback,
    };
    const flowRuntime = {
      showLoginPage: jest.fn().mockResolvedValue(false),
      showTotpPage: jest.fn().mockResolvedValue(false),
      dispatch: jest.fn().mockResolvedValue(false),
    };
    autoAssign = jest.fn();
    getRegistrationAttributes = jest
      .fn()
      .mockResolvedValue([
        { name: 'colors', type: 'multi-select', options: ['blue', 'green'] },
      ]);
    const any = {} as any;
    controller = new LoginController(
      loginService as any, // loginService
      oauth as never,
      consent as never,
      verification as any,
      emailService as any,
      prisma as any,
      {
        hashPassword: jest.fn().mockResolvedValue('hashed-new'),
        sha256: crypto.sha256.bind(crypto),
        encrypt: crypto.encrypt.bind(crypto),
        open: crypto.open.bind(crypto),
      } as any,
      config as any,
      passwordPolicy as any,
      any, // mfaService
      themeRender as any,
      any, // themeEmail
      events as any,
      { getRegistrationAttributes } as never,
      csrfService as any,
      any, // loginFlow
      any, // smsOtp
      { takePasswordChangeResume: jest.fn().mockResolvedValue(null) } as never,
      any, // secondFactorVerifier
      flowRuntime as any,
      captcha as any,
      { check: jest.fn().mockResolvedValue({ valid: true }) } as never,
      sessions as any,
      loginCaptcha as any,
      // No organization routes sign-ins by domain.
      {
        managedIdentityProviderAliases: jest.fn().mockResolvedValue([]),
        isActive: jest.fn().mockResolvedValue(false),
        identityProviderFor: jest.fn().mockResolvedValue(null),
        identityProviderByHint: jest.fn().mockResolvedValue(null),
        autoAssignUserByEmailDomain: autoAssign,
      } as any,
      registration as any,
    );
  });

  describe('GET login', () => {
    it('renders no widget, and keeps the CSP, while no CAPTCHA is required', async () => {
      await controller.showLoginForm(realm(), {}, req(), res());
      const { page, vars, options } = rendered();
      expect(page).toBe('login');
      expect(vars['captcha']).toBeNull();
      expect(options).toBeUndefined();
      expect(loginCaptcha.isRequired).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'realm-1' }),
        expect.any(String),
        null,
      );
    });

    it('renders the widget and admits the provider in the CSP once the IP needs a CAPTCHA', async () => {
      loginCaptcha.isRequired.mockResolvedValue(true);
      await controller.showLoginForm(realm(), {}, req(), res());
      const { vars, options } = rendered();
      expect(vars['captcha']).toMatchObject({
        provider: 'hcaptcha',
        siteKey: 'hc-site',
        tokenField: 'h-captcha-response',
      });
      expect(options?.cspSources?.['script-src']).toContain(
        'https://hcaptcha.com',
      );
    });

    it('renders the widget when the last attempt asked for it (captcha=1)', async () => {
      await controller.showLoginForm(realm(), { captcha: '1' }, req(), res());
      expect(rendered().vars['captcha']).not.toBeNull();
      expect(loginCaptcha.isRequired).not.toHaveBeenCalled();
    });

    it('ignores captcha=1, and queries nothing, with captchaOnLogin off', async () => {
      await controller.showLoginForm(
        realm({ captchaOnLogin: false }),
        { captcha: '1' },
        req(),
        res(),
      );
      expect(rendered().vars['captcha']).toBeNull();
      expect(loginCaptcha.isRequired).not.toHaveBeenCalled();
    });
  });

  describe('POST login', () => {
    const body = (over: Record<string, string> = {}) =>
      ({
        username: 'alice',
        password: 'wrong',
        _csrf: 'csrf-token',
        client_id: 'web',
        ...over,
      }) as unknown as LoginDto;

    it("hands the realm provider's token to the check that runs before the password", async () => {
      const user = { id: 'user-1' } as User;
      loginService.validateCredentials.mockImplementation(
        async (_r, _u, _p, _ip, options) => {
          await options.beforePasswordCheck(user);
          throw new UnauthorizedException('Invalid credentials');
        },
      );
      await controller.handleLogin(
        realm(),
        body({ 'h-captcha-response': 'hc-tok', 'g-recaptcha-response': 'x' }),
        req(),
        res(),
      );
      expect(loginCaptcha.enforce).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'realm-1' }),
        expect.any(String),
        'user-1',
        'hc-tok',
        'idp.example.com',
      );
    });

    it('answers a failed sign-in with the generic error and asks for the widget once a CAPTCHA is required', async () => {
      loginService.validateCredentials.mockRejectedValue(
        new UnauthorizedException('Invalid credentials'),
      );
      loginCaptcha.isRequiredFor.mockResolvedValue(true);
      const response = res();
      await controller.handleLogin(realm(), body(), req(), response);
      const location = new URL(
        response.redirect.mock.calls[0][0] as string,
        'https://idp.example.com',
      );
      expect(location.pathname).toBe('/realms/acme/login');
      expect(location.searchParams.get('error')).toBe('Invalid credentials');
      expect(location.searchParams.get('captcha')).toBe('1');
      expect(location.searchParams.get('client_id')).toBe('web');
      expect(loginCaptcha.isRequiredFor).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'realm-1' }),
        expect.any(String),
        'alice',
      );
    });

    it('does not ask for the widget below the threshold', async () => {
      loginService.validateCredentials.mockRejectedValue(
        new UnauthorizedException('Invalid credentials'),
      );
      const response = res();
      await controller.handleLogin(realm(), body(), req(), response);
      expect(response.redirect.mock.calls[0][0]).not.toContain('captcha=');
    });

    it('never looks the CAPTCHA up with captchaOnLogin off', async () => {
      loginService.validateCredentials.mockRejectedValue(
        new UnauthorizedException('Invalid credentials'),
      );
      await controller.handleLogin(
        realm({ captchaOnLogin: false }),
        body(),
        req(),
        res(),
      );
      expect(loginCaptcha.isRequiredFor).not.toHaveBeenCalled();
    });

    it('shows the "temporarily unavailable" message when a required CAPTCHA cannot be verified', async () => {
      loginService.validateCredentials.mockRejectedValue(
        new LoginCaptchaUnavailableException(),
      );
      const response = res();
      await controller.handleLogin(realm(), body(), req(), response);
      const location = new URL(
        response.redirect.mock.calls[0][0] as string,
        'https://idp.example.com',
      );
      expect(location.searchParams.get('error')).toBe(
        'Sign-in is temporarily unavailable. Please try again later.',
      );
    });
  });

  describe('hosted retry pages', () => {
    it('requires a different password and clears the flag when saving it', async () => {
      const user = {
        id: 'user-1',
        enabled: true,
        passwordHash: 'hashed-temporary',
        passwordChangeRequired: true,
      };
      prisma.verificationToken.findUnique.mockResolvedValue({
        id: 'record',
        userId: user.id,
        type: 'change_password',
        expiresAt: new Date(Date.now() + 60_000),
      });
      prisma.user.findUnique.mockResolvedValue(user);
      prisma.user.updateMany.mockResolvedValue({ count: 1 });
      const submit = (newPassword: string) =>
        controller.handleChangePassword(
          realm(),
          {
            token: 'change-token',
            currentPassword: 'Temporary123!',
            newPassword,
            confirmPassword: newPassword,
          },
          req(),
          res(),
        );

      await submit('Temporary123!');
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
      await submit('NewPassword123!');
      expect(prisma.user.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: user.id,
          passwordHash: user.passwordHash,
          passwordChangeRequired: true,
        }),
        data: expect.objectContaining({
          passwordHash: 'hashed-new',
          passwordChangeRequired: null,
        }),
      });
      expect(prisma.verificationToken.deleteMany).toHaveBeenCalledWith({
        where: { id: 'record' },
      });
    });

    it('marks the address verified when an emailed password reset succeeds', async () => {
      const user = {
        id: 'user-1',
        email: 'same@example.test',
        emailVerified: true,
      };
      verification.validateToken.mockResolvedValue({
        userId: user.id,
        email: user.email,
      });
      prisma.user.findUnique.mockResolvedValue({ id: user.id });
      prisma.user.updateManyAndReturn.mockResolvedValue([user]);
      await controller.handleResetPassword(
        realm(),
        {
          token: 'emailed-token',
          password: 'NewPassword123!',
          confirmPassword: 'NewPassword123!',
        },
        req(),
        res(),
      );
      expect(prisma.user.updateManyAndReturn).toHaveBeenCalledWith({
        where: { id: user.id, email: user.email },
        data: {
          passwordHash: 'hashed-new',
          passwordChangedAt: expect.any(Date),
          passwordChangeRequired: null,
          emailVerified: true,
        },
      });
      expect(autoAssign).toHaveBeenCalledWith('realm-1', user);
      expect(sessions.revokeAllUserSessions).toHaveBeenCalledWith(
        realm(),
        'user-1',
      );
    });

    it('refuses to reset and verify when the email changes after the token is claimed', async () => {
      verification.validateToken.mockResolvedValue({
        userId: 'user-1',
        email: 'old@example.test',
      });
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1' });
      prisma.user.updateManyAndReturn.mockResolvedValue([]);
      const response = res();
      await controller.handleResetPassword(
        realm(),
        {
          token: 'emailed-token',
          password: 'NewPassword123!',
          confirmPassword: 'NewPassword123!',
        },
        req(),
        response,
      );
      expect(prisma.user.updateManyAndReturn).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'user-1', email: 'old@example.test' },
        }),
      );
      expect(response.redirect).toHaveBeenCalledWith(
        expect.stringContaining('/reset-password?error='),
      );
      expect(autoAssign).not.toHaveBeenCalled();
    });

    it('keeps query OAuth parameters when DTO fields are unset and seals the resume cookie', async () => {
      emailService.isConfigured.mockResolvedValue(true);
      const request = Object.assign(req(), {
        query: { client_id: 'app', state: 'resume' },
      });
      const response = res();
      await controller.handleForgotPassword(
        realm(),
        Object.assign(new ForgotPasswordDto(), {
          email: 'unknown@example.test',
        }),
        request,
        response,
      );
      expect(response.cookie).toHaveBeenCalledWith(
        'IDENPLANE_MAIL_RESUME',
        expect.stringMatching(/^ek1\./),
        expect.objectContaining({ sameSite: 'lax', maxAge: 3_600_000 }),
      );
      const [, value] = jest.mocked(response.cookie).mock.calls[0];
      expect(value).not.toContain('client_id');
      expect(crypto.open(value)?.plaintext).toMatch(
        /^mail-resume:realm-1:[\da-f-]{36}:client_id=app&state=resume$/,
      );
      expect(response.redirect).toHaveBeenCalledWith(
        expect.stringContaining('client_id=app&state=resume'),
      );
    });

    it('clears the matching resume cookie and limits the confirmation notice to five minutes', async () => {
      const resume = '36e0d236-125c-4fee-97ee-586bf594d7bf';
      const request = Object.assign(req(), { query: { resume } });
      request.cookies.IDENPLANE_MAIL_RESUME = crypto.encrypt(
        `mail-resume:realm-1:${resume}:client_id=app`,
      );
      const response = res();
      await controller.confirmVerifyEmail(
        realm(),
        { token: 'mail-token' },
        request,
        response,
      );
      expect(response.clearCookie).toHaveBeenCalledWith(
        'IDENPLANE_MAIL_RESUME',
        expect.objectContaining({ path: '/realms/acme' }),
      );
      expect(response.cookie).toHaveBeenCalledWith(
        'IDENPLANE_EMAIL_CONFIRMED',
        '1',
        expect.objectContaining({ maxAge: 300_000 }),
      );
      expect(response.redirect).toHaveBeenCalledWith(
        303,
        '/realms/acme/verify-email?success=1&client_id=app',
      );
    });

    it.each(['wrong realm', 'wrong reference', 'unsealed cookie'])(
      'ignores the resume cookie with %s',
      async (kind) => {
        const resume = '36e0d236-125c-4fee-97ee-586bf594d7bf';
        const request = Object.assign(req(), { query: { resume } });
        const value = `mail-resume:${kind === 'wrong realm' ? 'realm-2' : 'realm-1'}:${kind === 'wrong reference' ? 'old' : resume}:client_id=app`;
        request.cookies.IDENPLANE_MAIL_RESUME =
          kind === 'unsealed cookie' ? value : crypto.encrypt(value);
        const response = res();
        await controller.confirmVerifyEmail(
          realm(),
          { token: 'mail-token' },
          request,
          response,
        );
        expect(response.clearCookie).not.toHaveBeenCalled();
        expect(response.redirect).toHaveBeenCalledWith(
          303,
          '/realms/acme/verify-email?success=1',
        );
      },
    );

    it('puts the original authorization request on the forgot-password link', async () => {
      await controller.showLoginForm(
        realm(),
        { client_id: 'app', state: 'a&b' },
        req(),
        res(),
      );
      expect(rendered().vars['forgotPasswordUrl']).toBe(
        '/realms/acme/forgot-password?client_id=app&state=a%26b',
      );
    });

    it.each([true, false])(
      'tells the page whether a reset link can be sent (email set up: %s)',
      async (configured) => {
        emailService.isConfigured.mockResolvedValue(configured);
        await controller.showLoginForm(realm(), {}, req(), res());
        expect(rendered().vars['passwordResetUnavailable']).toBe(!configured);
      },
    );

    it('shows the signed-out notice on login', async () => {
      await controller.showLoginForm(realm(), { signedOut: '1' }, req(), res());
      expect(rendered().vars['info']).toBe('You are signed out.');
    });

    it('restarts an expired MFA challenge with the original OAuth parameters', async () => {
      const request = req();
      request.cookies['IDENPLANE_MFA_RESTART'] = encodeOAuthCookie({
        client_id: 'app',
        state: 'a&b',
      });
      const response = res();
      await controller.showTotpForm(realm(), '', request, response);
      const retry = new URL(
        response.redirect.mock.calls[0][0],
        'https://idp.example.com',
      );
      expect(retry.pathname).toBe('/realms/acme/login');
      expect(retry.searchParams.get('state')).toBe('a&b');
      expect(retry.searchParams.get('error')).toContain('session expired');
    });

    it.each([
      { scope: 'openid profile', shown: ['openid', 'profile'] },
      { scope: undefined, shown: ['openid'] },
    ])(
      'shows the 1.6.1 list for scope=$scope while evaluating all defaults for consent',
      async ({ scope, shown }) => {
        const request = req();
        request.cookies['IDENPLANE_SESSION'] = 'session';
        Object.assign(loginService, {
          validateLoginSession: jest.fn().mockResolvedValue({ id: 'alice' }),
        });
        const pending = {
          userId: 'alice',
          scopes: [...shown, 'web-origins', 'reports'],
          oauthParams: { scope },
        };
        consent.getConsentRequest.mockResolvedValue(pending);
        consent.preferences.mockResolvedValue({
          choices: [{ name: 'Reports' }],
          snapshot: 'revision',
        });
        await controller.showConsentForm(realm(), 'request', request, res());
        expect(consent.preferences).toHaveBeenCalledWith('realm-1', pending);
        expect(rendered().vars.scopes).toEqual(describeScopes(shown));
        expect(rendered().vars.gdprCategories).toEqual([{ name: 'Reports' }]);
      },
    );

    it('shows the policy and forwards only approved scopes and the original auth context', async () => {
      const request = req();
      request.cookies['IDENPLANE_SESSION'] = 'session';
      const user = { id: 'alice' };
      Object.assign(loginService, {
        validateLoginSession: jest.fn().mockResolvedValue(user),
      });
      const pending = {
        userId: user.id,
        scopes: ['openid', 'email'],
        oauthParams: { scope: 'openid email' },
        amr: ['pwd'],
      };
      consent.getConsentRequest.mockResolvedValue(pending);
      consent.preferences.mockResolvedValue({
        choices: [{ name: 'Contact' }],
        snapshot: 'revision',
      });
      consent.approveRequest.mockResolvedValueOnce(null).mockResolvedValueOnce({
        approvedScopes: ['openid'],
        recordConsent: jest.fn(),
      });
      oauth.authorizeWithUser.mockResolvedValue({
        redirectUrl: 'https://app.example.org/',
      });
      await controller.showConsentForm(realm(), 'request', request, res());
      expect(rendered().vars).toMatchObject({
        gdprCategories: [{ name: 'Contact' }],
        policySnapshot: 'revision',
      });
      const body = {
        action: 'grant',
        auth_req_id: 'request',
        policy_snapshot: 'revision',
        _csrf: 'csrf-token',
      };
      await controller.handleConsent(realm(), body, request, res());
      expect(oauth.authorizeWithUser).not.toHaveBeenCalled();
      await controller.handleConsent(realm(), body, request, res());
      expect(consent.approveRequest).toHaveBeenCalledWith(
        'realm-1',
        pending,
        body,
      );
      expect(oauth.authorizeWithUser).toHaveBeenCalledWith(
        realm(),
        user,
        pending.oauthParams,
        expect.objectContaining({
          approvedScopes: ['openid'],
          recordConsent: expect.any(Function),
          amr: ['pwd'],
        }),
      );
    });

    it.each([true, false])(
      'keeps a 1.6.1 empty scope request distinct from refusing every scope (empty=%s)',
      async (empty) => {
        const request = req();
        request.cookies['IDENPLANE_SESSION'] = 'session';
        Object.assign(loginService, {
          validateLoginSession: jest.fn().mockResolvedValue({ id: 'alice' }),
        });
        const scopes = empty ? [] : ['email'];
        const redirect_uri = 'https://app.example.org/';
        const recordRefusal = jest.fn();
        consent.getConsentRequest.mockResolvedValueOnce({
          userId: 'alice',
          scopes,
          oauthParams: { redirect_uri, scope: scopes.join(' '), state: 's' },
        });
        consent.approveRequest.mockResolvedValueOnce({
          approvedScopes: [],
          recordConsent: jest.fn(),
          recordRefusal,
        });
        oauth.authorizeWithUser
          .mockClear()
          .mockResolvedValue({ redirectUrl: redirect_uri + '?code=c' });
        const response = res();
        await controller.handleConsent(
          realm(),
          {
            action: 'grant',
            auth_req_id: 'request',
            _csrf: 'csrf-token',
          },
          request,
          response,
        );
        expect(oauth.authorizeWithUser).toHaveBeenCalledTimes(empty ? 1 : 0);
        expect(recordRefusal).toHaveBeenCalledTimes(empty ? 0 : 1);
        const url = new URL(response.redirect.mock.calls[0][1]);
        if (empty) expect(url.searchParams.get('code')).toBe('c');
        else {
          expect(url.searchParams.get('error')).toBe('access_denied');
          expect(url.searchParams.get('state')).toBe('s');
          expect(url.searchParams.has('code')).toBe(false);
        }
      },
    );

    const signup = {
      username: 'Alice',
      email: 'alice@example.com',
      password: 'short-example',
      confirmPassword: 'short-example',
      _csrf: 'csrf-token',
    };

    it('omits refused links, warns once per setting without the URLs and accepts the form without checkboxes', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      const settings = realm({
        registrationAllowed: true,
        termsOfServiceUrl: 'example.com/terms',
        privacyPolicyUrl: 'javascript:void(0)',
      });
      await controller.showRegistrationForm(settings, {}, req(), res());
      expect(rendered().vars).toMatchObject({
        termsOfServiceUrl: null,
        privacyPolicyUrl: null,
      });
      Object.assign(prisma, { $executeRaw: jest.fn() });
      await controller.handleRegistration(settings, signup, req(), res());
      expect(prisma.user.create).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls).toEqual([
        ['Ignoring invalid termsOfServiceUrl in realm "acme"'],
        ['Ignoring invalid privacyPolicyUrl in realm "acme"'],
      ]);
      warn.mockRestore();
    });

    it('requires acceptance for a displayed terms link, including a site path', async () => {
      await controller.handleRegistration(
        realm({ registrationAllowed: true, termsOfServiceUrl: '/terms' }),
        signup,
        req(),
        res(),
      );
      expect(rendered().vars).toMatchObject({
        termsOfServiceUrl: '/terms',
        error: expect.stringContaining('accept the terms'),
      });
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it.each([
      ['Department', 'Department'],
      [' ', 'dept'],
    ])(
      'names an omitted required field with label "%s" for an old registration theme',
      async (displayName, label) => {
        getRegistrationAttributes.mockResolvedValue([
          { name: 'dept', displayName, type: 'text', required: true },
        ]);
        await controller.handleRegistration(
          realm({ registrationAllowed: true }),
          signup,
          req(),
          res(),
        );
        expect(rendered().vars.error).toBe(`'${label}' is required.`);
        expect(prisma.user.create).not.toHaveBeenCalled();
      },
    );

    it('only links to an HTTP(S) privacy policy or site path on the hosted page', async () => {
      for (const [url, expected] of [
        ['https://example.com/privacy', 'https://example.com/privacy'],
        ['javascript:void(0)', null],
        ['/privacy', '/privacy'],
        ['//other.example', null],
      ]) {
        await controller.showRegistrationForm(
          realm({ registrationAllowed: true, privacyPolicyUrl: url }),
          {},
          req(),
          res(),
        );
        expect(rendered().vars.privacyPolicyUrl).toBe(expected);
      }
    });

    it('validates repeated multi-select values before creating the account', async () => {
      const response = res();
      await controller.handleRegistration(
        realm({ registrationAllowed: true }),
        {
          _csrf: 'csrf-token',
          username: 'Alice',
          email: 'alice@example.com',
          password: 'short-example',
          confirmPassword: 'short-example',
          attr_colors: ['blue', 'pink'],
        },
        req(),
        response,
      );
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(rendered().vars.error).toContain('colors');
    });

    it('keeps typed registration fields on the form and does not expose passwords or CAPTCHA', async () => {
      const response = res();
      await controller.handleRegistration(
        realm({ registrationAllowed: true }),
        {
          username: 'Alice',
          email: 'Alice@example.com',
          firstName: 'Alice',
          lastName: 'Example',
          terms_accepted: '1',
          attr_colors: ['blue', 'green'],
          client_id: 'app',
          password: 'private-password',
          confirmPassword: 'does-not-match',
          'h-captcha-response': 'private-captcha',
        },
        req(),
        response,
      );
      expect(response.redirect).not.toHaveBeenCalled();
      expect(rendered().vars).toMatchObject({
        username: 'Alice',
        email: 'Alice@example.com',
        firstName: 'Alice',
        lastName: 'Example',
        termsAccepted: true,
        client_id: 'app',
        error: 'Passwords do not match.',
        customAttributes: [
          {
            multiOptions: [
              { value: 'blue', selected: true },
              { value: 'green', selected: true },
            ],
          },
        ],
      });
      expect(JSON.stringify(rendered().vars)).not.toMatch(
        /private-password|does-not-match|private-captcha/,
      );
    });

    it('shows an email format error before account lookup', async () => {
      await controller.handleRegistration(
        realm({ registrationAllowed: true }),
        {
          username: 'Alice',
          email: 'invalid-address',
        },
        req(),
        res(),
      );
      expect(rendered().vars).toMatchObject({
        email: 'invalid-address',
        error: 'Enter a valid email address.',
      });
      expect(prisma.user.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('forgot password', () => {
    const body = (over: Record<string, string> = {}) =>
      ({
        email: 'alice@example.com',
        _csrf: 'csrf-token',
        ...over,
      }) as unknown as ForgotPasswordDto;

    beforeEach(() => emailService.isConfigured.mockResolvedValue(true));

    it('renders no widget with captchaOnResetPassword off', async () => {
      await controller.showForgotPasswordForm(realm(), {}, req(), res());
      expect(rendered().vars['captcha']).toBeNull();
      expect(rendered().options).toBeUndefined();
    });

    it('always renders the widget with captchaOnResetPassword on', async () => {
      await controller.showForgotPasswordForm(
        realm({ captchaOnResetPassword: true, captchaOnLogin: false }),
        {},
        req(),
        res(),
      );
      expect(rendered().page).toBe('forgot-password');
      expect(rendered().vars['captcha']).toMatchObject({
        provider: 'hcaptcha',
      });
      expect(rendered().options?.cspSources).toBeDefined();
    });

    it('shows no widget and says why when the realm cannot send email', async () => {
      emailService.isConfigured.mockResolvedValue(false);
      await controller.showForgotPasswordForm(
        realm({ captchaOnResetPassword: true }),
        { info: 'sent' },
        req(),
        res(),
      );
      expect(rendered().vars).toMatchObject({
        passwordResetUnavailable: true,
        captcha: null,
        info: '',
      });
      expect(rendered().vars['error']).toContain('not available');
    });

    it('asks no provider and looks nothing up when the realm cannot send email', async () => {
      emailService.isConfigured.mockResolvedValue(false);
      const response = res();
      await controller.handleForgotPassword(
        realm({ captchaOnResetPassword: true }),
        body(),
        req(),
        response,
      );
      expect(response.redirect).toHaveBeenCalledWith(
        '/realms/acme/forgot-password',
      );
      expect(captcha.verifyToken).not.toHaveBeenCalled();
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('does not call the provider with captchaOnResetPassword off', async () => {
      const response = res();
      await controller.handleForgotPassword(realm(), body(), req(), response);
      expect(captcha.verifyToken).not.toHaveBeenCalled();
      expect(response.redirect.mock.calls[0][0]).toContain('info=');
    });

    it('verifies the token for reset_password before looking the address up', async () => {
      const response = res();
      await controller.handleForgotPassword(
        realm({ captchaOnResetPassword: true }),
        body({ 'h-captcha-response': 'hc-tok' }),
        req(),
        response,
      );
      expect(captcha.verifyToken).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'realm-1' }),
        'hc-tok',
        expect.objectContaining({
          action: 'reset_password',
          expectedHostname: 'idp.example.com',
        }),
      );
      expect(prisma.user.findUnique).toHaveBeenCalled();
      expect(response.redirect.mock.calls[0][0]).toContain('info=');
    });

    it('sends the user back with the CAPTCHA error and looks nothing up', async () => {
      captcha.verifyToken.mockRejectedValue(
        new BadRequestException('CAPTCHA required'),
      );
      const response = res();
      await controller.handleForgotPassword(
        realm({ captchaOnResetPassword: true }),
        body(),
        req(),
        response,
      );
      expect(response.redirect).toHaveBeenCalledWith(
        '/realms/acme/forgot-password?error=CAPTCHA+required',
      );
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('fails closed when the provider is down', async () => {
      captcha.verifyToken.mockRejectedValue(
        new ServiceUnavailableException('Password reset is down'),
      );
      const response = res();
      await controller.handleForgotPassword(
        realm({ captchaOnResetPassword: true }),
        body(),
        req(),
        response,
      );
      expect(response.redirect.mock.calls[0][0]).toContain('error=');
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });
  });
});
