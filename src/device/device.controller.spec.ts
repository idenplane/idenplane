import { ForbiddenException } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Realm } from '@prisma/client';
import { DeviceController } from './device.controller.js';
import { CsrfService } from '../common/csrf/csrf.service.js';
import {
  DEVICE_REQUEST_COOKIE,
  SAML_REQUEST_COOKIE,
  SESSION_COOKIE,
} from '../authn-core/cookies.js';
import { SERVER_MESSAGES } from '../theme/server-messages.js';
import { ACR_MFA } from '../authn-core/acr.js';

describe('DeviceController (verification pages)', () => {
  const realm = { id: 'realm-1', name: 'demo' } as Realm;
  const csrf = new CsrfService();
  const CSRF = 'a'.repeat(64);

  let verification: {
    start: jest.Mock;
    load: jest.Mock;
    evaluateSession: jest.Mock;
    remember: jest.Mock;
    decide: jest.Mock;
    refuse: jest.Mock;
  };
  let bruteForce: { checkIpLocked: jest.Mock; recordIpFailure: jest.Mock };
  let themeRender: { render: jest.Mock };
  let controller: DeviceController;

  const loaded = (data: Record<string, unknown> = {}) => ({
    pendingId: 'pending-1',
    data: { realmId: realm.id, deviceCodeId: 'dc-1', ...data },
    device: { id: 'dc-1', userCode: 'ABCD-EFGH', scope: 'openid email' },
    client: {
      id: 'client-1',
      clientId: 'tv-app',
      name: 'TV App',
      description: null,
    },
  });
  const user = { id: 'user-1', username: 'alice', email: 'alice@example.com' };
  const context = { acr: ACR_MFA, amr: ['pwd', 'otp'], authTime: new Date() };

  const req = (cookies: Record<string, string> = {}): Request =>
    ({
      cookies: { [csrf.cookieName(realm.name)]: CSRF, ...cookies },
      headers: {},
      socket: { remoteAddress: '203.0.113.7' },
    }) as unknown as Request;

  const res = () => {
    const r = {
      cookie: jest.fn(),
      clearCookie: jest.fn(),
      redirect: jest.fn(),
      status: jest.fn(),
      set: jest.fn(),
    };
    r.status.mockReturnValue(r);
    return r as unknown as Response & typeof r;
  };

  /** The template and data of the last rendered page. */
  const rendered = () => {
    const calls = themeRender.render.mock.calls;
    const call = calls[calls.length - 1] as unknown[];
    return { template: call[3], data: call[4] as Record<string, unknown> };
  };

  beforeEach(() => {
    verification = {
      start: jest.fn(),
      load: jest.fn().mockResolvedValue(loaded()),
      evaluateSession: jest.fn(),
      remember: jest.fn().mockResolvedValue(undefined),
      decide: jest.fn().mockResolvedValue(true),
      refuse: jest.fn().mockResolvedValue(undefined),
    };
    bruteForce = {
      checkIpLocked: jest.fn().mockResolvedValue({ locked: false }),
      recordIpFailure: jest.fn().mockResolvedValue(undefined),
    };
    themeRender = { render: jest.fn() };
    controller = new DeviceController(
      {} as any,
      verification as any,
      bruteForce as any,
      themeRender as any,
      csrf,
      {} as any,
      {} as any,
    );
  });

  describe('GET /device', () => {
    it('prefills a well-formed code from verification_uri_complete, and keeps it out of the Referer', () => {
      const r = res();
      controller.devicePage(realm, 'abcd-efgh', req(), r);
      expect(rendered()).toMatchObject({
        template: 'device',
        data: { userCode: 'ABCD-EFGH', error: '' },
      });
      expect(r.set).toHaveBeenCalledWith('Referrer-Policy', 'no-referrer');
    });

    it('does not echo anything else back', () => {
      controller.devicePage(realm, '<script>', req(), res());
      expect(rendered().data['userCode']).toBe('');
    });
  });

  describe('POST /device', () => {
    it('requires the CSRF token', async () => {
      await expect(
        controller.submitCode(realm, { user_code: 'ABCD-EFGH' }, req(), res()),
      ).rejects.toThrow(ForbiddenException);
      expect(verification.start).not.toHaveBeenCalled();
    });

    it('binds the browser to the verification with an opaque cookie and continues', async () => {
      const expiresAt = new Date(Date.now() + 300_000);
      verification.start.mockResolvedValue({
        kind: 'ok',
        handle: 'opaque',
        expiresAt,
      });
      const r = res();
      await controller.submitCode(
        realm,
        { user_code: 'ABCD-EFGH', _csrf: CSRF },
        req(),
        r,
      );
      expect(r.cookie).toHaveBeenCalledWith(
        DEVICE_REQUEST_COOKIE,
        'opaque',
        expect.objectContaining({
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: '/realms/demo',
        }),
      );
      expect(r.redirect).toHaveBeenCalledWith(
        303,
        '/realms/demo/device/continue',
      );
      expect(bruteForce.recordIpFailure).not.toHaveBeenCalled();
    });

    it('drops a SAML request the browser left waiting, so the sign-in comes back to the device', async () => {
      verification.start.mockResolvedValue({
        kind: 'ok',
        handle: 'opaque',
        expiresAt: new Date(Date.now() + 300_000),
      });
      const r = res();
      await controller.submitCode(
        realm,
        { user_code: 'ABCD-EFGH', _csrf: CSRF },
        req({ [SAML_REQUEST_COOKIE]: 'waiting' }),
        r,
      );
      expect(r.clearCookie).toHaveBeenCalledWith(SAML_REQUEST_COOKIE, {
        path: '/realms/demo',
      });
    });

    it('keeps a waiting SAML request when the code is not accepted', async () => {
      verification.start.mockResolvedValue({ kind: 'expired' });
      const r = res();
      await controller.submitCode(
        realm,
        { user_code: 'ABCD-EFGH', _csrf: CSRF },
        req({ [SAML_REQUEST_COOKIE]: 'waiting' }),
        r,
      );
      expect(r.clearCookie).not.toHaveBeenCalledWith(
        SAML_REQUEST_COOKIE,
        expect.anything(),
      );
    });

    it('counts a wrong code as a failed attempt of the IP', async () => {
      verification.start.mockResolvedValue({ kind: 'invalid' });
      await controller.submitCode(
        realm,
        { user_code: 'ZZZZ-ZZZZ', _csrf: CSRF },
        req(),
        res(),
      );
      expect(bruteForce.recordIpFailure).toHaveBeenCalledWith(
        realm,
        '203.0.113.7',
      );
      expect(rendered()).toMatchObject({
        template: 'device',
        data: { error: SERVER_MESSAGES.msgDeviceCodeInvalid },
      });
    });

    it.each([
      ['expired', SERVER_MESSAGES.msgDeviceCodeExpired],
      ['used', SERVER_MESSAGES.msgDeviceCodeUsed],
    ])('says clearly when the code is %s', async (kind, message) => {
      verification.start.mockResolvedValue({ kind });
      await controller.submitCode(
        realm,
        { user_code: 'ABCD-EFGH', _csrf: CSRF },
        req(),
        res(),
      );
      expect(rendered().data['error']).toBe(message);
      expect(bruteForce.recordIpFailure).not.toHaveBeenCalled();
    });

    it('checks no code from a locked-out IP', async () => {
      bruteForce.checkIpLocked.mockResolvedValue({ locked: true });
      const r = res();
      await controller.submitCode(
        realm,
        { user_code: 'ABCD-EFGH', _csrf: CSRF },
        req(),
        r,
      );
      expect(verification.start).not.toHaveBeenCalled();
      expect(r.status).toHaveBeenCalledWith(429);
    });
  });

  describe('GET /device/continue', () => {
    it('sends a browser without a session to the regular login, remembering when', async () => {
      verification.evaluateSession.mockResolvedValue({ kind: 'login' });
      const r = res();
      await controller.continueVerification(
        realm,
        req({ [DEVICE_REQUEST_COOKIE]: 'opaque' }),
        r,
      );
      expect(verification.load).toHaveBeenCalledWith(realm, 'opaque');
      expect(verification.remember).toHaveBeenCalledWith(expect.anything(), {
        loginRequestedAt: expect.any(String),
      });
      expect(r.redirect).toHaveBeenCalledWith(302, '/realms/demo/login');
    });

    it('shows the confirmation screen for the signed-in user, bound to them', async () => {
      verification.evaluateSession.mockResolvedValue({
        kind: 'ok',
        user,
        context,
      });
      await controller.continueVerification(
        realm,
        req({ [DEVICE_REQUEST_COOKIE]: 'opaque', [SESSION_COOKIE]: 'sso' }),
        res(),
      );
      expect(verification.evaluateSession).toHaveBeenCalledWith(
        realm,
        expect.anything(),
        'sso',
      );
      expect(verification.remember).toHaveBeenCalledWith(expect.anything(), {
        confirmUserId: 'user-1',
      });
      expect(rendered()).toMatchObject({
        template: 'device-consent',
        data: {
          clientName: 'TV App',
          userCode: 'ABCD-EFGH',
          accountName: 'alice@example.com',
          scopes: [SERVER_MESSAGES.scopeOpenid, SERVER_MESSAGES.scopeEmail],
        },
      });
    });

    it('denies the device when a fresh sign-in is still too weak for the client', async () => {
      verification.evaluateSession.mockResolvedValue({
        kind: 'insufficient',
        user,
      });
      const r = res();
      await controller.continueVerification(
        realm,
        req({ [DEVICE_REQUEST_COOKIE]: 'opaque', [SESSION_COOKIE]: 'sso' }),
        r,
      );
      expect(verification.refuse).toHaveBeenCalled();
      expect(r.status).toHaveBeenCalledWith(403);
      expect(rendered().data['errorMessage']).toBe(
        SERVER_MESSAGES.msgStrongerSignInRequired,
      );
    });

    it('explains an expired verification on the code entry page', async () => {
      verification.load.mockResolvedValue({ kind: 'expired' });
      const r = res();
      await controller.continueVerification(realm, req(), r);
      expect(r.clearCookie).toHaveBeenCalledWith(DEVICE_REQUEST_COOKIE, {
        path: '/realms/demo',
      });
      expect(rendered()).toMatchObject({
        template: 'device',
        data: { error: SERVER_MESSAGES.msgDeviceCodeExpired },
      });
    });
  });

  describe('POST /device/continue', () => {
    const cookies = {
      [DEVICE_REQUEST_COOKIE]: 'opaque',
      [SESSION_COOKIE]: 'sso',
    };

    it('requires the CSRF token', async () => {
      await expect(
        controller.decide(realm, { action: 'deny' }, req(cookies), res()),
      ).rejects.toThrow(ForbiddenException);
      expect(verification.decide).not.toHaveBeenCalled();
    });

    it('refuses to deny without a signed-in session', async () => {
      verification.evaluateSession.mockResolvedValue({ kind: 'login' });
      const r = res();
      await controller.decide(
        realm,
        { action: 'deny', _csrf: CSRF },
        req({ [DEVICE_REQUEST_COOKIE]: 'opaque' }),
        r,
      );
      expect(r.status).toHaveBeenCalledWith(403);
      expect(verification.decide).not.toHaveBeenCalled();
    });

    it('refuses a decision from another user than the one the screen was shown to', async () => {
      verification.load.mockResolvedValue(loaded({ confirmUserId: 'user-2' }));
      verification.evaluateSession.mockResolvedValue({
        kind: 'ok',
        user,
        context,
      });
      const r = res();
      await controller.decide(
        realm,
        { action: 'approve', _csrf: CSRF },
        req(cookies),
        r,
      );
      expect(r.status).toHaveBeenCalledWith(403);
      expect(verification.decide).not.toHaveBeenCalled();
    });

    it.each([
      ['approve', true, SERVER_MESSAGES.msgDeviceAuthorized],
      ['deny', false, SERVER_MESSAGES.msgDeviceDenied],
    ])(
      '%s: decides for the signed-in user',
      async (action, approve, message) => {
        verification.load.mockResolvedValue(
          loaded({ confirmUserId: 'user-1' }),
        );
        verification.evaluateSession.mockResolvedValue({
          kind: 'ok',
          user,
          context,
        });
        const r = res();
        await controller.decide(
          realm,
          { action, _csrf: CSRF },
          req(cookies),
          r,
        );
        expect(verification.decide).toHaveBeenCalledWith(
          realm,
          expect.anything(),
          user,
          approve,
          context,
        );
        expect(r.clearCookie).toHaveBeenCalledWith(DEVICE_REQUEST_COOKIE, {
          path: '/realms/demo',
        });
        expect(rendered()).toMatchObject({
          template: 'device-success',
          data: { message },
        });
      },
    );

    it('shows a denial when remembered choices exclude all device scopes', async () => {
      verification.load.mockResolvedValue(loaded({ confirmUserId: 'user-1' }));
      verification.evaluateSession.mockResolvedValue({
        kind: 'ok',
        user,
        context,
      });
      verification.decide.mockResolvedValue('denied');
      await controller.decide(
        realm,
        { action: 'approve', _csrf: CSRF },
        req(cookies),
        res(),
      );
      expect(rendered()).toMatchObject({
        data: { message: SERVER_MESSAGES.msgDeviceDenied },
      });
    });

    it('says the code was used when another request decided first', async () => {
      verification.load.mockResolvedValue(loaded({ confirmUserId: 'user-1' }));
      verification.evaluateSession.mockResolvedValue({
        kind: 'ok',
        user,
        context,
      });
      verification.decide.mockResolvedValue(false);
      await controller.decide(
        realm,
        { action: 'approve', _csrf: CSRF },
        req(cookies),
        res(),
      );
      expect(rendered()).toMatchObject({
        template: 'device',
        data: { error: SERVER_MESSAGES.msgDeviceCodeUsed },
      });
    });
  });

  it('POST /device/switch-account signs in again and forgets the old session for this device', async () => {
    const r = res();
    await controller.switchAccount(
      realm,
      { _csrf: CSRF },
      req({ [DEVICE_REQUEST_COOKIE]: 'opaque' }),
      r,
    );
    expect(verification.remember).toHaveBeenCalledWith(expect.anything(), {
      switchAccount: true,
      loginRequestedAt: expect.any(String),
      confirmUserId: undefined,
    });
    expect(r.redirect).toHaveBeenCalledWith(303, '/realms/demo/login');
  });
});
