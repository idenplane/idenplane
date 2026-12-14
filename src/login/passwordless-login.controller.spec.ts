import { CsrfService } from '../common/csrf/csrf.service.js';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Realm, User } from '@prisma/client';
import { PasswordlessLoginController } from './passwordless-login.controller.js';
import {
  PASSWORDLESS_COOKIE,
  type PasswordlessTxn,
} from './passwordless-login.service.js';

describe('PasswordlessLoginController', () => {
  const IP = '203.0.113.9';
  const realm = {
    id: 'realm-1',
    name: 'acme',
    magicLinkEnabled: true,
    emailOtpLoginEnabled: true,
    magicLinkExpirySeconds: 300,
    captchaOnLogin: false,
    captchaProvider: null,
  } as unknown as Realm;
  const user = {
    id: 'user-1',
    realmId: 'realm-1',
    enabled: true,
  } as unknown as User;
  const txn = (
    over: Partial<PasswordlessTxn['data']> = {},
  ): PasswordlessTxn => ({
    id: '11111111-1111-4111-8111-111111111111',
    attempts: 0,
    expiresAt: new Date(Date.now() + 60_000),
    data: {
      realmId: 'realm-1',
      method: 'code',
      userId: 'user-1',
      linkHash: null,
      codeHash: 'h',
      requestId: 'req-1',
      oauthParams: { client_id: 'app', redirect_uri: 'https://app.example/cb' },
      rememberMe: true,
      ...over,
    },
  });

  let passwordless: Record<string, jest.Mock>;
  let loginService: Record<string, jest.Mock>;
  let loginFlow: { continueAfterPrimaryAuth: jest.Mock };
  let gates: { evaluate: jest.Mock };
  let loginCaptcha: { enforce: jest.Mock; isRequiredFor: jest.Mock };
  let homeRealm: { identityProviderFor: jest.Mock };
  let csrfValid: boolean;
  let themeRender: { render: jest.Mock };
  let events: { recordLoginEvent: jest.Mock };
  let controller: PasswordlessLoginController;

  const req = (cookies: Record<string, string> = {}) =>
    ({
      cookies: { csrf: 'c', ...cookies },
      headers: { 'user-agent': 'jest' },
      socket: { remoteAddress: IP },
      ip: IP,
    }) as unknown as Request;
  const res = () => {
    const r: any = {
      cookie: jest.fn(),
      clearCookie: jest.fn(),
      redirect: jest.fn(),
      status: jest.fn(),
      setHeader: jest.fn(),
    };
    return r as Response & {
      redirect: jest.Mock;
      cookie: jest.Mock;
      clearCookie: jest.Mock;
      status: jest.Mock;
      setHeader: jest.Mock;
    };
  };
  const redirectedTo = (r: { redirect: jest.Mock }) => {
    const call = r.redirect.mock.calls.at(-1)!;
    return new URL(call[call.length - 1] as string, 'https://idp.example');
  };

  beforeEach(() => {
    passwordless = {
      offered: jest.fn().mockResolvedValue({ link: true, code: true }),
      findUser: jest.fn().mockResolvedValue(user),
      ipAllowed: jest.fn().mockResolvedValue(true),
      start: jest.fn().mockResolvedValue({ browserToken: 'b'.repeat(64) }),
      findByBrowser: jest.fn().mockResolvedValue(null),
      verifyCode: jest.fn(),
      findByLink: jest.fn(),
      claimLink: jest.fn(),
      recordWrongCode: jest.fn().mockResolvedValue(undefined),
    };
    loginService = {
      assertIpNotLocked: jest.fn().mockResolvedValue(undefined),
      assertAccountNotLocked: jest.fn(),
      findUserById: jest.fn().mockResolvedValue(user),
    };
    loginFlow = {
      continueAfterPrimaryAuth: jest.fn().mockResolvedValue(undefined),
    };
    gates = {
      evaluate: jest
        .fn()
        .mockResolvedValue({ kind: 'continue', riskStepUp: false }),
    };
    loginCaptcha = {
      enforce: jest.fn().mockResolvedValue(undefined),
      isRequiredFor: jest.fn().mockResolvedValue(false),
    };
    homeRealm = { identityProviderFor: jest.fn().mockResolvedValue(null) };
    csrfValid = true;
    themeRender = { render: jest.fn() };
    events = { recordLoginEvent: jest.fn().mockResolvedValue(undefined) };
    const csrf = {
      formToken: CsrfService.prototype.formToken,
      refreshFormToken: CsrfService.prototype.refreshFormToken,
      isToken: () => false,
      assertValid: CsrfService.prototype.assertValid,
      generateToken: () => 'c',
      cookieName: () => 'csrf',
      validate: () => csrfValid,
    };
    controller = new PasswordlessLoginController(
      passwordless as any,
      loginService as any,
      loginFlow as any,
      gates as any,
      loginCaptcha as any,
      homeRealm as any,
      csrf as any,
      themeRender as any,
      events as any,
    );
  });

  const form = (over: Record<string, string> = {}) =>
    ({
      _csrf: 'c',
      username: 'jane@example.com',
      password: 'typed-but-ignored',
      passwordless: 'code',
      client_id: 'app',
      redirect_uri: 'https://app.example/cb',
      state: 's1',
      rememberMe: 'true',
      ...over,
    }) as any;

  describe('POST login/passwordless', () => {
    it('refuses a missing CSRF token', async () => {
      csrfValid = false;
      await expect(
        controller.start(realm, form(), req(), res()),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(passwordless.start).not.toHaveBeenCalled();
    });

    it('starts the sign-in and shows the check-your-email page', async () => {
      const r = res();
      await controller.start(realm, form(), req(), r);

      expect(loginService.assertIpNotLocked).toHaveBeenCalledWith(realm, IP);
      expect(loginCaptcha.enforce).toHaveBeenCalledWith(
        realm,
        IP,
        'user-1',
        undefined,
        expect.any(String),
      );
      expect(passwordless.start).toHaveBeenCalledWith({
        realm,
        method: 'code',
        user,
        username: 'jane@example.com',
        oauthParams: {
          client_id: 'app',
          redirect_uri: 'https://app.example/cb',
          state: 's1',
        },
        rememberMe: true,
        ipAddress: IP,
        userAgent: 'jest',
      });
      expect(r.cookie).toHaveBeenCalledWith(
        PASSWORDLESS_COOKIE,
        'b'.repeat(64),
        expect.objectContaining({
          httpOnly: true,
          secure: true,
          sameSite: 'strict',
          path: '/realms/acme',
          maxAge: 300_000,
        }),
      );
      expect(r.redirect).toHaveBeenCalledWith(
        303,
        '/realms/acme/login/passwordless',
      );
    });

    it('answers an unknown account exactly like a known one', async () => {
      const known = res();
      await controller.start(realm, form(), req(), known);
      passwordless.findUser.mockResolvedValue(null);
      const unknown = res();
      await controller.start(
        realm,
        form({ username: 'nobody@example.com' }),
        req(),
        unknown,
      );
      expect(unknown.redirect.mock.calls).toEqual(known.redirect.mock.calls);
      expect(unknown.cookie.mock.calls[0][2]).toEqual(
        known.cookie.mock.calls[0][2],
      );
      expect(passwordless.start).toHaveBeenLastCalledWith(
        expect.objectContaining({ user: null }),
      );
    });

    it.each([
      [
        'a method the realm does not offer',
        form({ passwordless: 'link' }),
        'This sign-in method is not available.',
      ],
      [
        'no method',
        form({ passwordless: '' }),
        'This sign-in method is not available.',
      ],
      [
        'no identifier',
        form({ username: '  ' }),
        'Enter your email address or username.',
      ],
    ])(
      'refuses %s, keeping the authorization request',
      async (_l, body, error) => {
        passwordless.offered.mockResolvedValue({ link: false, code: true });
        const r = res();
        await controller.start(realm, body, req(), r);
        const url = redirectedTo(r);
        expect(url.pathname).toBe('/realms/acme/login');
        expect(url.searchParams.get('error')).toBe(error);
        expect(url.searchParams.get('client_id')).toBe('app');
        expect(passwordless.start).not.toHaveBeenCalled();
      },
    );

    it('refuses a failed CAPTCHA, an IP lockout and a rate-limited IP before sending', async () => {
      loginCaptcha.enforce.mockRejectedValueOnce(
        new UnauthorizedException('Invalid credentials'),
      );
      loginCaptcha.isRequiredFor.mockResolvedValue(true);
      const r1 = res();
      await controller.start(
        { ...realm, captchaOnLogin: true } as Realm,
        form(),
        req(),
        r1,
      );
      expect(redirectedTo(r1).searchParams.get('error')).toBe(
        'Invalid credentials',
      );
      expect(redirectedTo(r1).searchParams.get('captcha')).toBe('1');

      loginService.assertIpNotLocked.mockRejectedValueOnce(
        new UnauthorizedException('Invalid credentials'),
      );
      const r2 = res();
      await controller.start(realm, form(), req(), r2);
      expect(redirectedTo(r2).searchParams.get('error')).toBe(
        'Invalid credentials',
      );

      passwordless.ipAllowed.mockResolvedValueOnce(false);
      const r3 = res();
      await controller.start(realm, form(), req(), r3);
      expect(redirectedTo(r3).searchParams.get('error')).toBe(
        'Too many requests. Please try again later.',
      );

      expect(passwordless.start).not.toHaveBeenCalled();
      expect(events.recordLoginEvent).toHaveBeenCalledTimes(3);
    });

    it('sends an address of an organization that routes by domain to its SSO', async () => {
      homeRealm.identityProviderFor.mockResolvedValue('corp');
      const r = res();
      await controller.start(realm, form(), req(), r);
      const url = redirectedTo(r);
      expect(url.pathname).toBe('/realms/acme/broker/corp/login');
      expect(url.searchParams.get('login_hint')).toBe('jane@example.com');
      expect(passwordless.start).not.toHaveBeenCalled();
    });
  });

  describe('GET login/passwordless', () => {
    it('shows the code form, the same for every sign-in', async () => {
      passwordless.findByBrowser.mockResolvedValue(txn({ userId: null }));
      await controller.showSent(
        { ...realm, requireEmailVerification: true },
        undefined,
        req(),
        res(),
      );
      const [, , , page, vars] = themeRender.render.mock.calls[0];
      expect(page).toBe('passwordless');
      expect(vars).not.toHaveProperty('resendUrl');
      expect(vars).toMatchObject({
        codeMethod: true,
        minutes: 5,
        info: 'If an account matches what you entered, we emailed it a sign-in code. Enter the code below.',
        loginUrl:
          '/realms/acme/login?client_id=app&redirect_uri=https%3A%2F%2Fapp.example%2Fcb',
      });
    });

    it('sends the browser back to sign in without a sign-in in progress', async () => {
      const r = res();
      await controller.showSent(realm, undefined, req(), r);
      expect(redirectedTo(r).searchParams.get('error')).toBe(
        'Your sign-in expired. Please sign in again.',
      );
    });
  });

  describe('POST login/passwordless/code', () => {
    const cookie = { [PASSWORDLESS_COOKIE]: 'b'.repeat(64) };

    it('continues like a password sign-in, with amr ["email"]', async () => {
      passwordless.verifyCode.mockResolvedValue({ kind: 'ok', txn: txn() });
      const r = res();
      await controller.verifyCode(
        realm,
        { _csrf: 'c', code: '123456' },
        req(cookie),
        r,
      );

      expect(passwordless.verifyCode).toHaveBeenCalledWith(
        realm,
        'b'.repeat(64),
        '123456',
      );
      expect(loginService.assertAccountNotLocked).toHaveBeenCalledWith(
        realm,
        user,
      );
      expect(gates.evaluate).toHaveBeenCalledWith(
        realm,
        user,
        expect.objectContaining({
          skipPasswordExpiry: true,
          resume: {
            oauthParams: txn().data.oauthParams,
            rememberMe: true,
          },
        }),
      );
      expect(loginFlow.continueAfterPrimaryAuth).toHaveBeenCalledWith(
        realm,
        user,
        txn().data.oauthParams,
        { primaryAmr: ['email'], rememberMe: true },
        expect.anything(),
        r,
      );
      expect(r.clearCookie).toHaveBeenCalledWith(
        PASSWORDLESS_COOKIE,
        expect.objectContaining({ path: '/realms/acme' }),
      );
    });

    it.each([
      ['disabled', { ...user, enabled: false }],
      ['deleted', null],
    ])('refuses a %s account', async (_l, found) => {
      passwordless.verifyCode.mockResolvedValue({ kind: 'ok', txn: txn() });
      loginService.findUserById.mockResolvedValue(found);
      const r = res();
      await controller.verifyCode(
        realm,
        { _csrf: 'c', code: '123456' },
        req(cookie),
        r,
      );
      expect(loginFlow.continueAfterPrimaryAuth).not.toHaveBeenCalled();
      expect(redirectedTo(r).searchParams.get('error')).toBe(
        'Invalid credentials',
      );
    });

    it('refuses a locked account', async () => {
      passwordless.verifyCode.mockResolvedValue({ kind: 'ok', txn: txn() });
      loginService.assertAccountNotLocked.mockImplementation(() => {
        throw new UnauthorizedException(
          'Account is temporarily locked. Please try again later.',
        );
      });
      const r = res();
      await controller.verifyCode(
        realm,
        { _csrf: 'c', code: '123456' },
        req(cookie),
        r,
      );
      expect(loginFlow.continueAfterPrimaryAuth).not.toHaveBeenCalled();
      expect(redirectedTo(r).searchParams.get('error')).toMatch(
        /temporarily locked/,
      );
    });

    it('stops at a risk block', async () => {
      passwordless.verifyCode.mockResolvedValue({ kind: 'ok', txn: txn() });
      gates.evaluate.mockResolvedValue({
        kind: 'block',
        redirectUrl: '/blocked',
      });
      const r = res();
      await controller.verifyCode(
        realm,
        { _csrf: 'c', code: '123456' },
        req(cookie),
        r,
      );
      expect(r.redirect).toHaveBeenCalledWith('/blocked');
      expect(loginFlow.continueAfterPrimaryAuth).not.toHaveBeenCalled();
    });

    it('says how many guesses remain after a wrong code, and counts it', async () => {
      passwordless.verifyCode.mockResolvedValue({
        kind: 'invalid',
        txn: { ...txn(), attempts: 2 },
      });
      const r = res();
      await controller.verifyCode(
        realm,
        { _csrf: 'c', code: '000000' },
        req(cookie),
        r,
      );
      const url = redirectedTo(r);
      expect(url.pathname).toBe('/realms/acme/login/passwordless');
      expect(url.searchParams.get('error')).toBe(
        'Invalid code. 3 attempt(s) remaining.',
      );
      expect(passwordless.recordWrongCode).toHaveBeenCalledWith(realm, IP);
    });

    it.each([
      ['locked', 'Too many incorrect codes. Please sign in again.'],
      ['expired', 'The code has expired. Please request a new one.'],
    ])('ends a %s sign-in', async (kind, error) => {
      passwordless.verifyCode.mockResolvedValue({ kind, txn: txn() });
      const r = res();
      await controller.verifyCode(
        realm,
        { _csrf: 'c', code: '000000' },
        req(cookie),
        r,
      );
      const url = redirectedTo(r);
      expect(url.pathname).toBe('/realms/acme/login');
      expect(url.searchParams.get('error')).toBe(error);
      expect(url.searchParams.get('client_id')).toBe('app');
      expect(r.clearCookie).toHaveBeenCalled();
    });
  });

  describe('the link', () => {
    const token = `${txn().id}.${'a'.repeat(64)}`;

    it('opening it uses nothing: it shows a confirmation page', async () => {
      passwordless.findByLink.mockResolvedValue(txn({ method: 'link' }));
      const r = res();
      await controller.showLink(realm, token, req(), r);
      expect(passwordless.claimLink).not.toHaveBeenCalled();
      expect(loginFlow.continueAfterPrimaryAuth).not.toHaveBeenCalled();
      expect(r.setHeader).toHaveBeenCalledWith(
        'Referrer-Policy',
        'no-referrer',
      );
      const [, , , page, vars] = themeRender.render.mock.calls[0];
      expect(page).toBe('passwordless-link');
      expect(vars).toMatchObject({ token, csrfToken: 'c' });
    });

    it('opening an invalid link shows an error', async () => {
      passwordless.findByLink.mockResolvedValue(null);
      const r = res();
      await controller.showLink(realm, token, req(), r);
      expect(r.status).toHaveBeenCalledWith(400);
      expect(themeRender.render.mock.calls[0][3]).toBe('error');
    });

    it('the confirmation uses it and signs this browser in', async () => {
      passwordless.claimLink.mockResolvedValue(txn({ method: 'link' }));
      const r = res();
      await controller.useLink(realm, { _csrf: 'c', token }, req(), r);
      expect(passwordless.claimLink).toHaveBeenCalledWith(realm, token);
      expect(loginFlow.continueAfterPrimaryAuth).toHaveBeenCalledWith(
        realm,
        user,
        txn().data.oauthParams,
        { primaryAmr: ['email'], rememberMe: true },
        expect.anything(),
        r,
      );
    });

    it('a used, expired or wrong link signs nobody in', async () => {
      passwordless.claimLink.mockResolvedValue(null);
      const r = res();
      await controller.useLink(realm, { _csrf: 'c', token }, req(), r);
      expect(r.status).toHaveBeenCalledWith(400);
      expect(loginFlow.continueAfterPrimaryAuth).not.toHaveBeenCalled();
    });

    it('the confirmation needs its CSRF token', async () => {
      csrfValid = false;
      await expect(
        controller.useLink(realm, { _csrf: 'x', token }, req(), res()),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(passwordless.claimLink).not.toHaveBeenCalled();
    });
  });
});
