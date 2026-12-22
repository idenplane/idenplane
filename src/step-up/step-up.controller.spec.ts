import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import type { Realm } from '@prisma/client';
import { StepUpController } from './step-up.controller.js';
import { ACR_MFA, ACR_PASSWORD, ACR_WEBAUTHN } from '../authn-core/acr.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';
import { SmsOtpError } from '../sms/sms-otp.service.js';
import { LoginCaptchaUnavailableException } from '../captcha/login-captcha.service.js';

const SESSION_TOKEN = 'sso-session-token';
const CLIENT_IP = '198.51.100.20';

function makeReq(
  cookies: Record<string, string> = {
    [SESSION_COOKIE]: SESSION_TOKEN,
  },
): Request {
  return {
    cookies,
    headers: { 'x-forwarded-for': '6.6.6.6' },
    socket: { remoteAddress: CLIENT_IP },
  } as unknown as Request;
}

const realm = {
  id: 'realm-1',
  name: 'acme',
  smsProvider: 'none',
} as unknown as Realm;
const user = { id: 'user-1', username: 'jdoe' };

type ChallengeResult = { challenge_type?: string; methods?: string[] };

describe('StepUpController', () => {
  let controller: StepUpController;
  let stepUpService: { isStepUpCached: jest.Mock; recordStepUp: jest.Mock };
  let prisma: {
    client: { findUnique: jest.Mock };
    loginSession: { findUnique: jest.Mock };
  };
  let mfaService: {
    isMfaEnabled: jest.Mock;
    createMfaChallenge: jest.Mock;
    getEnrolledFactors: jest.Mock;
    getMfaChallenge: jest.Mock;
    validateMfaChallengeWithAttemptCheck: jest.Mock;
    verifySecondFactor: jest.Mock;
    consumeMfaChallenge: jest.Mock;
  };
  let loginService: {
    validateLoginSession: jest.Mock;
    validateCredentials: jest.Mock;
  };
  let crypto: { sha256: jest.Mock };
  let webAuthnService: {
    hasCredentials: jest.Mock;
    generateAuthenticationOptions: jest.Mock;
    verifyAuthentication: jest.Mock;
  };
  let bruteForce: {
    checkTotpRateLimit: jest.Mock;
    recordTotpFailure: jest.Mock;
    resetTotpFailures: jest.Mock;
  };
  let smsOtp: { sendCode: jest.Mock };
  let loginCaptcha: { enforce: jest.Mock; isRequired: jest.Mock };
  const savedTrustedProxies = process.env.TRUSTED_PROXIES;

  beforeAll(() => {
    delete process.env.TRUSTED_PROXIES;
  });

  afterAll(() => {
    if (savedTrustedProxies !== undefined) {
      process.env.TRUSTED_PROXIES = savedTrustedProxies;
    }
  });

  beforeEach(() => {
    stepUpService = {
      isStepUpCached: jest.fn().mockResolvedValue(false),
      recordStepUp: jest.fn().mockResolvedValue(undefined),
    };
    prisma = {
      client: {
        findUnique: jest.fn().mockResolvedValue({
          stepUpCacheDuration: 600,
          requiredAcr: ACR_MFA,
        }),
      },
      loginSession: {
        findUnique: jest.fn().mockResolvedValue({ id: 'ls-1' }),
      },
    };
    mfaService = {
      isMfaEnabled: jest.fn().mockResolvedValue(true),
      createMfaChallenge: jest.fn().mockResolvedValue('mfa-tok'),
      getEnrolledFactors: jest.fn().mockResolvedValue(['totp']),
      getMfaChallenge: jest.fn(),
      validateMfaChallengeWithAttemptCheck: jest.fn().mockResolvedValue({
        userId: 'user-1',
        realmId: 'realm-1',
      }),
      verifySecondFactor: jest
        .fn()
        .mockResolvedValue({ verified: true, factor: 'totp' }),
      consumeMfaChallenge: jest.fn().mockResolvedValue(true),
    };
    loginService = {
      validateLoginSession: jest.fn().mockResolvedValue(user),
      validateCredentials: jest.fn().mockResolvedValue(user),
    };
    crypto = { sha256: jest.fn((s: string) => `sha256(${s})`) };
    webAuthnService = {
      hasCredentials: jest.fn().mockResolvedValue(true),
      generateAuthenticationOptions: jest
        .fn()
        .mockResolvedValue({ challenge: 'chal', allowCredentials: [] }),
      verifyAuthentication: jest
        .fn()
        .mockResolvedValue({ user: { id: 'user-1' } }),
    };
    bruteForce = {
      checkTotpRateLimit: jest.fn().mockResolvedValue({ blocked: false }),
      recordTotpFailure: jest.fn().mockResolvedValue(undefined),
      resetTotpFailures: jest.fn().mockResolvedValue(undefined),
    };
    smsOtp = { sendCode: jest.fn() };
    loginCaptcha = {
      enforce: jest.fn().mockResolvedValue(undefined),
      isRequired: jest.fn().mockResolvedValue(false),
    };

    controller = new StepUpController(
      stepUpService as any,
      prisma as any,
      mfaService as any,
      loginService as any,
      crypto as any,
      webAuthnService as any,
      bruteForce as any,
      smsOtp as any,
      loginCaptcha as any,
      {} as never,
    );
  });

  // ─── GET /challenge ─────────────────────────────────────────────────────

  describe('challenge', () => {
    it('restarts a legacy browser continuation at the local authorization endpoint', async () => {
      const path =
        '/realms/acme/protocol/openid-connect/auth?client_id=client-a&state=s';
      const req = makeReq();
      req.query = { continue: path };
      const res = { redirect: jest.fn() };
      await controller.getChallenge(
        realm,
        ACR_MFA,
        'client-a',
        req,
        res as never,
      );
      expect(res.redirect).toHaveBeenCalledWith(302, path);
      expect(mfaService.createMfaChallenge).not.toHaveBeenCalled();
    });
    it('keeps the JSON challenge API for programmatic callers', async () => {
      const req = makeReq();
      req.query = {};
      req.headers.accept = 'application/json';
      const res = { json: jest.fn() };
      await controller.getChallenge(
        realm,
        ACR_MFA,
        'client-a',
        req,
        res as never,
      );
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ mfa_token: 'mfa-tok' }),
      );
    });
    it.each([
      ['no acr', '', 'client-a', makeReq()],
      ['no client_id', ACR_MFA, '', makeReq()],
      ['no session cookie', ACR_MFA, 'client-a', makeReq({})],
      [
        'no cookies at all',
        ACR_MFA,
        'client-a',
        {
          headers: {},
          socket: { remoteAddress: CLIENT_IP },
        } as unknown as Request,
      ],
    ])('rejects with BadRequest when %s', async (_l, acr, clientId, req) => {
      await expect(
        controller.challenge(realm, acr, clientId, req),
      ).rejects.toThrow(BadRequestException);
      expect(loginService.validateLoginSession).not.toHaveBeenCalled();
    });

    it('ignores a session token passed anywhere but the cookie', async () => {
      const req = {
        cookies: {},
        query: { session_token: SESSION_TOKEN },
        headers: {},
        socket: { remoteAddress: CLIENT_IP },
      } as unknown as Request;
      await expect(
        controller.challenge(realm, ACR_MFA, 'client-a', req),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects an invalid or expired session with Unauthorized', async () => {
      loginService.validateLoginSession.mockResolvedValue(null);
      await expect(
        controller.challenge(realm, ACR_MFA, 'client-a', makeReq()),
      ).rejects.toThrow(
        new UnauthorizedException('Invalid or expired session'),
      );
      expect(loginService.validateLoginSession).toHaveBeenCalledWith(
        realm,
        SESSION_TOKEN,
      );
    });

    it('rejects when the login session record is missing', async () => {
      prisma.loginSession.findUnique.mockResolvedValue(null);
      await expect(
        controller.challenge(realm, ACR_MFA, 'client-a', makeReq()),
      ).rejects.toThrow(new UnauthorizedException('Session not found'));
      // looked up by hash, never by the raw token
      expect(crypto.sha256).toHaveBeenCalledWith(SESSION_TOKEN);
      expect(prisma.loginSession.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: `sha256(${SESSION_TOKEN})` },
      });
    });

    it('reports satisfied when an unexpired step-up already covers the ACR', async () => {
      stepUpService.isStepUpCached.mockResolvedValue(true);
      await expect(
        controller.challenge(realm, ACR_MFA, 'client-a', makeReq()),
      ).resolves.toEqual({ status: 'satisfied', acr: ACR_MFA });
      expect(stepUpService.isStepUpCached).toHaveBeenCalledWith(
        'ls-1',
        ACR_MFA,
      );
      expect(mfaService.createMfaChallenge).not.toHaveBeenCalled();
    });

    describe('MFA', () => {
      it('requires MFA enrolment', async () => {
        mfaService.isMfaEnabled.mockResolvedValue(false);
        await expect(
          controller.challenge(realm, ACR_MFA, 'client-a', makeReq()),
        ).rejects.toThrow(BadRequestException);
        expect(mfaService.isMfaEnabled).toHaveBeenCalledWith('user-1');
        expect(mfaService.createMfaChallenge).not.toHaveBeenCalled();
      });

      it('issues an MFA challenge bound to the user and realm', async () => {
        await expect(
          controller.challenge(realm, ACR_MFA, 'client-a', makeReq()),
        ).resolves.toEqual({
          status: 'challenge_required',
          challenge_type: 'totp',
          methods: ['totp', 'recovery'],
          acr: ACR_MFA,
          mfa_token: 'mfa-tok',
        });
        expect(mfaService.createMfaChallenge).toHaveBeenCalledWith(
          'user-1',
          'realm-1',
        );
      });

      it('offers sms only when the realm can deliver texts', async () => {
        mfaService.getEnrolledFactors.mockResolvedValue(['totp', 'sms']);

        const noSms: ChallengeResult = await controller.challenge(
          realm,
          ACR_MFA,
          'client-a',
          makeReq(),
        );
        expect(noSms.methods).toEqual(['totp', 'recovery']);

        const smsRealm = { ...realm, smsProvider: 'twilio' } as Realm;
        const withSms: ChallengeResult = await controller.challenge(
          smsRealm,
          ACR_MFA,
          'client-a',
          makeReq(),
        );
        expect(withSms.methods).toEqual(['totp', 'sms', 'recovery']);
      });

      it('falls back to recovery codes when no TOTP is enrolled', async () => {
        mfaService.getEnrolledFactors.mockResolvedValue(['sms']);
        const smsRealm = { ...realm, smsProvider: 'twilio' } as Realm;
        const res: ChallengeResult = await controller.challenge(
          smsRealm,
          ACR_MFA,
          'client-a',
          makeReq(),
        );
        expect(res.challenge_type).toBe('sms');
        expect(res.methods).toEqual(['sms', 'recovery']);
      });
    });

    describe('WebAuthn', () => {
      it('requires a registered passkey', async () => {
        webAuthnService.hasCredentials.mockResolvedValue(false);
        await expect(
          controller.challenge(realm, ACR_WEBAUTHN, 'client-a', makeReq()),
        ).rejects.toThrow(BadRequestException);
        expect(webAuthnService.hasCredentials).toHaveBeenCalledWith(
          'user-1',
          'realm-1',
        );
        expect(
          webAuthnService.generateAuthenticationOptions,
        ).not.toHaveBeenCalled();
      });

      it('returns server-generated authentication options', async () => {
        await expect(
          controller.challenge(realm, ACR_WEBAUTHN, 'client-a', makeReq()),
        ).resolves.toEqual({
          status: 'challenge_required',
          challenge_type: 'webauthn',
          acr: ACR_WEBAUTHN,
          webauthn_options: { challenge: 'chal', allowCredentials: [] },
        });
        expect(
          webAuthnService.generateAuthenticationOptions,
        ).toHaveBeenCalledWith(realm, 'user-1');
      });
    });

    it('asks for the password for a password step-up', async () => {
      await expect(
        controller.challenge(realm, ACR_PASSWORD, 'client-a', makeReq()),
      ).resolves.toEqual({
        status: 'challenge_required',
        challenge_type: 'password',
        acr: ACR_PASSWORD,
      });
    });

    describe('password step-up CAPTCHA (captchaOnLogin)', () => {
      const captchaRealm = {
        ...realm,
        captchaOnLogin: true,
        captchaProvider: 'hcaptcha',
        hcaptchaSiteKey: 'hc-site',
      } as unknown as Realm;

      it('sends the widget once the user or this IP needs a CAPTCHA', async () => {
        loginCaptcha.isRequired.mockResolvedValue(true);
        await expect(
          controller.challenge(
            captchaRealm,
            ACR_PASSWORD,
            'client-a',
            makeReq(),
          ),
        ).resolves.toEqual({
          status: 'challenge_required',
          challenge_type: 'password',
          acr: ACR_PASSWORD,
          captcha: {
            provider: 'hcaptcha',
            site_key: 'hc-site',
            script_url: expect.stringContaining('hcaptcha.com'),
            token_field: 'h-captcha-response',
          },
        });
        expect(loginCaptcha.isRequired).toHaveBeenCalledWith(
          captchaRealm,
          CLIENT_IP,
          'user-1',
        );
      });

      it('sends no widget while none is required, nor with captchaOnLogin off', async () => {
        const res = await controller.challenge(
          captchaRealm,
          ACR_PASSWORD,
          'client-a',
          makeReq(),
        );
        expect(res).not.toHaveProperty('captcha');
        loginCaptcha.isRequired.mockClear();
        await controller.challenge(realm, ACR_PASSWORD, 'client-a', makeReq());
        expect(loginCaptcha.isRequired).not.toHaveBeenCalled();
      });
    });

    it('rejects an unsupported ACR', async () => {
      await expect(
        controller.challenge(realm, 'urn:other:acr', 'client-a', makeReq()),
      ).rejects.toThrow(
        new BadRequestException('Unsupported ACR value: urn:other:acr'),
      );
    });
  });

  // ─── POST /sms ──────────────────────────────────────────────────────────

  describe('sendSms', () => {
    beforeEach(() => {
      mfaService.getMfaChallenge.mockResolvedValue({
        userId: 'user-1',
        realmId: 'realm-1',
      });
    });

    it('requires both the session cookie and mfa_token', async () => {
      await expect(controller.sendSms(realm, {}, makeReq())).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        controller.sendSms(realm, { mfa_token: 'mfa-tok' }, makeReq({})),
      ).rejects.toThrow(BadRequestException);
      await expect(
        controller.sendSms(realm, undefined as any, makeReq()),
      ).rejects.toThrow(BadRequestException);
      expect(smsOtp.sendCode).not.toHaveBeenCalled();
    });

    it('rejects an invalid session', async () => {
      loginService.validateLoginSession.mockResolvedValue(null);
      await expect(
        controller.sendSms(realm, { mfa_token: 'mfa-tok' }, makeReq()),
      ).rejects.toThrow(
        new UnauthorizedException('Invalid or expired session'),
      );
      expect(smsOtp.sendCode).not.toHaveBeenCalled();
    });

    it.each([
      ['unknown/expired', null],
      ['another user', { userId: 'user-2', realmId: 'realm-1' }],
      ['another realm', { userId: 'user-1', realmId: 'realm-2' }],
    ])('rejects an MFA token belonging to %s', async (_l, challengeValue) => {
      mfaService.getMfaChallenge.mockResolvedValue(challengeValue);
      await expect(
        controller.sendSms(realm, { mfa_token: 'mfa-tok' }, makeReq()),
      ).rejects.toThrow(
        new UnauthorizedException('Invalid or expired MFA token'),
      );
      expect(smsOtp.sendCode).not.toHaveBeenCalled();
    });

    it('sends a code bound to the step-up challenge and returns ISO timestamps', async () => {
      smsOtp.sendCode.mockResolvedValue({
        maskedPhone: '+1******89',
        expiresAt: new Date('2026-03-01T12:05:00.000Z'),
        resendAvailableAt: new Date('2026-03-01T12:01:00.000Z'),
      });

      await expect(
        controller.sendSms(realm, { mfa_token: 'mfa-tok' }, makeReq()),
      ).resolves.toEqual({
        status: 'sent',
        masked_phone: '+1******89',
        expires_at: '2026-03-01T12:05:00.000Z',
        resend_available_at: '2026-03-01T12:01:00.000Z',
      });
      expect(smsOtp.sendCode).toHaveBeenCalledWith({
        realm,
        userId: 'user-1',
        purpose: 'step_up',
        binding: 'mfa-tok',
        ip: CLIENT_IP,
      });
    });

    it('maps a cooldown SmsOtpError to BadRequest with retry_after', async () => {
      smsOtp.sendCode.mockRejectedValue(
        new SmsOtpError('cooldown', 'Wait a bit', 42),
      );
      const err = await controller
        .sendSms(realm, { mfa_token: 'mfa-tok' }, makeReq())
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toEqual({
        error: 'cooldown',
        message: 'Wait a bit',
        retry_after: 42,
      });
    });

    it('maps an SmsOtpError without retry time to BadRequest without retry_after', async () => {
      smsOtp.sendCode.mockRejectedValue(
        new SmsOtpError('unavailable', 'No phone'),
      );
      const err = await controller
        .sendSms(realm, { mfa_token: 'mfa-tok' }, makeReq())
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toEqual({
        error: 'unavailable',
        message: 'No phone',
      });
    });

    it('rethrows unexpected errors unchanged', async () => {
      const boom = new Error('provider exploded');
      smsOtp.sendCode.mockRejectedValue(boom);
      await expect(
        controller.sendSms(realm, { mfa_token: 'mfa-tok' }, makeReq()),
      ).rejects.toBe(boom);
    });
  });

  // ─── POST /verify ───────────────────────────────────────────────────────

  describe('verify', () => {
    const base = { client_id: 'client-a' };

    describe('common checks', () => {
      it.each([
        ['no session cookie', { ...base, acr: ACR_MFA }, makeReq({})],
        ['no acr', { ...base, acr: '' }, makeReq()],
        ['no client_id', { acr: ACR_MFA, client_id: '' }, makeReq()],
      ])('rejects with BadRequest when %s', async (_l, body, req) => {
        await expect(
          controller.verify(realm, body as any, req),
        ).rejects.toThrow(BadRequestException);
        expect(loginService.validateLoginSession).not.toHaveBeenCalled();
      });

      it('does not accept the session token from the body', async () => {
        await expect(
          controller.verify(
            realm,
            { ...base, acr: ACR_PASSWORD, session_token: SESSION_TOKEN } as any,
            makeReq({}),
          ),
        ).rejects.toThrow(BadRequestException);
      });

      it('rejects an invalid session', async () => {
        loginService.validateLoginSession.mockResolvedValue(null);
        await expect(
          controller.verify(
            realm,
            { ...base, acr: ACR_PASSWORD, password: 'pw' },
            makeReq(),
          ),
        ).rejects.toThrow(
          new UnauthorizedException('Invalid or expired session'),
        );
      });

      it('rejects when the login session record is missing', async () => {
        prisma.loginSession.findUnique.mockResolvedValue(null);
        await expect(
          controller.verify(
            realm,
            { ...base, acr: ACR_PASSWORD, password: 'pw' },
            makeReq(),
          ),
        ).rejects.toThrow(new UnauthorizedException('Session not found'));
      });

      it('rejects an unknown client (looked up within the realm)', async () => {
        prisma.client.findUnique.mockResolvedValue(null);
        await expect(
          controller.verify(
            realm,
            { ...base, acr: ACR_PASSWORD, password: 'pw' },
            makeReq(),
          ),
        ).rejects.toThrow(new BadRequestException('Client not found'));
        expect(prisma.client.findUnique).toHaveBeenCalledWith({
          where: {
            realmId_clientId: { realmId: 'realm-1', clientId: 'client-a' },
          },
          select: { stepUpCacheDuration: true, requiredAcr: true },
        });
        expect(loginService.validateCredentials).not.toHaveBeenCalled();
      });

      it('rejects an unsupported ACR without recording anything', async () => {
        await expect(
          controller.verify(realm, { ...base, acr: 'urn:x' }, makeReq()),
        ).rejects.toThrow(
          new BadRequestException('Unsupported ACR value: urn:x'),
        );
        expect(stepUpService.recordStepUp).not.toHaveBeenCalled();
      });
    });

    describe('MFA', () => {
      const mfaBody = {
        ...base,
        acr: ACR_MFA,
        mfa_token: 'mfa-tok',
        otp: '123456',
      };

      it.each([
        ['mfa_token', { ...mfaBody, mfa_token: undefined }],
        ['otp', { ...mfaBody, otp: undefined }],
      ])('requires %s', async (_l, body) => {
        await expect(controller.verify(realm, body, makeReq())).rejects.toThrow(
          BadRequestException,
        );
        expect(
          mfaService.validateMfaChallengeWithAttemptCheck,
        ).not.toHaveBeenCalled();
      });

      it('rejects an unknown or expired MFA token', async () => {
        mfaService.validateMfaChallengeWithAttemptCheck.mockResolvedValue(null);
        await expect(
          controller.verify(realm, mfaBody, makeReq()),
        ).rejects.toThrow(
          new UnauthorizedException('Invalid or expired MFA token'),
        );
        expect(mfaService.verifySecondFactor).not.toHaveBeenCalled();
      });

      it("rejects another user's MFA token", async () => {
        mfaService.validateMfaChallengeWithAttemptCheck.mockResolvedValue({
          userId: 'user-2',
          realmId: 'realm-1',
        });
        await expect(
          controller.verify(realm, mfaBody, makeReq()),
        ).rejects.toThrow(
          new UnauthorizedException('MFA token does not match session user'),
        );
        expect(mfaService.verifySecondFactor).not.toHaveBeenCalled();
      });

      it('rejects an MFA token issued for another realm', async () => {
        mfaService.validateMfaChallengeWithAttemptCheck.mockResolvedValue({
          userId: 'user-1',
          realmId: 'realm-2',
        });
        await expect(
          controller.verify(realm, mfaBody, makeReq()),
        ).rejects.toThrow(
          new UnauthorizedException('Invalid or expired MFA token'),
        );
        expect(mfaService.verifySecondFactor).not.toHaveBeenCalled();
        expect(stepUpService.recordStepUp).not.toHaveBeenCalled();
      });

      it('refuses to check the code while the TOTP rate limit is exceeded', async () => {
        bruteForce.checkTotpRateLimit.mockResolvedValue({ blocked: true });
        await expect(
          controller.verify(realm, mfaBody, makeReq()),
        ).rejects.toThrow(
          new UnauthorizedException(
            'Too many failed attempts. Please try again later.',
          ),
        );
        expect(bruteForce.checkTotpRateLimit).toHaveBeenCalledWith(
          realm,
          'user-1',
        );
        expect(mfaService.verifySecondFactor).not.toHaveBeenCalled();
        expect(stepUpService.recordStepUp).not.toHaveBeenCalled();
      });

      it('records a failure (with the socket IP) for a wrong code and does not consume the challenge', async () => {
        mfaService.verifySecondFactor.mockResolvedValue({ verified: false });
        await expect(
          controller.verify(realm, mfaBody, makeReq()),
        ).rejects.toThrow(new UnauthorizedException('Invalid OTP code'));
        expect(bruteForce.recordTotpFailure).toHaveBeenCalledWith(
          realm,
          'user-1',
          CLIENT_IP,
        );
        expect(mfaService.consumeMfaChallenge).not.toHaveBeenCalled();
        expect(bruteForce.resetTotpFailures).not.toHaveBeenCalled();
        expect(stepUpService.recordStepUp).not.toHaveBeenCalled();
      });

      it('rejects when a parallel request already consumed the challenge', async () => {
        mfaService.consumeMfaChallenge.mockResolvedValue(false);
        await expect(
          controller.verify(realm, mfaBody, makeReq()),
        ).rejects.toThrow(
          new UnauthorizedException('Invalid or expired MFA token'),
        );
        expect(mfaService.consumeMfaChallenge).toHaveBeenCalledWith('mfa-tok');
        expect(bruteForce.resetTotpFailures).not.toHaveBeenCalled();
        expect(stepUpService.recordStepUp).not.toHaveBeenCalled();
      });

      it('verifies an authenticator code, resets failures and records the step-up with the client cache duration', async () => {
        await expect(
          controller.verify(realm, mfaBody, makeReq()),
        ).resolves.toEqual({
          status: 'success',
          acr: ACR_MFA,
          amr: ['pwd', 'otp'],
        });
        expect(
          mfaService.validateMfaChallengeWithAttemptCheck,
        ).toHaveBeenCalledWith('mfa-tok');
        expect(mfaService.verifySecondFactor).toHaveBeenCalledWith('user-1', {
          method: 'otp',
          code: '123456',
        });
        expect(bruteForce.resetTotpFailures).toHaveBeenCalledWith(
          'realm-1',
          'user-1',
        );
        expect(stepUpService.recordStepUp).toHaveBeenCalledWith(
          'ls-1',
          ACR_MFA,
          600,
        );
      });

      it('verifies an SMS code bound to the challenge and reports amr sms', async () => {
        mfaService.verifySecondFactor.mockResolvedValue({
          verified: true,
          factor: 'sms',
        });
        await expect(
          controller.verify(realm, { ...mfaBody, method: 'sms' }, makeReq()),
        ).resolves.toEqual({
          status: 'success',
          acr: ACR_MFA,
          amr: ['pwd', 'sms'],
        });
        expect(mfaService.verifySecondFactor).toHaveBeenCalledWith('user-1', {
          method: 'sms',
          code: '123456',
          realmId: 'realm-1',
          purpose: 'step_up',
          binding: 'mfa-tok',
        });
      });

      it('defaults the cache duration to 900s when the client sets none', async () => {
        prisma.client.findUnique.mockResolvedValue({
          stepUpCacheDuration: null,
          requiredAcr: null,
        });
        await controller.verify(realm, mfaBody, makeReq());
        expect(stepUpService.recordStepUp).toHaveBeenCalledWith(
          'ls-1',
          ACR_MFA,
          900,
        );
      });
    });

    describe('password', () => {
      it('requires a password', async () => {
        await expect(
          controller.verify(realm, { ...base, acr: ACR_PASSWORD }, makeReq()),
        ).rejects.toThrow(BadRequestException);
        expect(loginService.validateCredentials).not.toHaveBeenCalled();
      });

      it('maps any credential failure to Unauthorized and records nothing', async () => {
        loginService.validateCredentials.mockRejectedValue(
          new Error('Account locked'),
        );
        await expect(
          controller.verify(
            realm,
            { ...base, acr: ACR_PASSWORD, password: 'wrong' },
            makeReq(),
          ),
        ).rejects.toThrow(new UnauthorizedException('Invalid password'));
        expect(stepUpService.recordStepUp).not.toHaveBeenCalled();
      });

      it("re-checks the session user's password (not a caller-chosen username) and records the step-up", async () => {
        await expect(
          controller.verify(
            realm,
            {
              ...base,
              acr: ACR_PASSWORD,
              password: 'correct',
              username: 'admin',
            } as any,
            makeReq(),
          ),
        ).resolves.toEqual({
          status: 'success',
          acr: ACR_PASSWORD,
          amr: ['pwd'],
        });
        expect(loginService.validateCredentials).toHaveBeenCalledWith(
          realm,
          'jdoe',
          'correct',
          CLIENT_IP,
          { beforePasswordCheck: expect.any(Function) },
        );
        expect(stepUpService.recordStepUp).toHaveBeenCalledWith(
          'ls-1',
          ACR_PASSWORD,
          600,
        );
      });
    });

    describe('password CAPTCHA (captchaOnLogin)', () => {
      const captchaRealm = {
        ...realm,
        captchaOnLogin: true,
        captchaProvider: 'hcaptcha',
        hcaptchaSiteKey: 'hc-site',
      } as unknown as Realm;
      /** validateCredentials as LoginService runs it: the hook first. */
      const runHook = () =>
        loginService.validateCredentials.mockImplementation(
          async (
            _realm: unknown,
            _username: string,
            pw: string,
            _ip: string,
            options?: { beforePasswordCheck?: (u: unknown) => Promise<void> },
          ) => {
            await options?.beforePasswordCheck?.(user);
            if (pw !== 'correct') {
              throw new UnauthorizedException('Invalid credentials');
            }
            return user;
          },
        );

      it('checks the CAPTCHA answer for the session user before the password', async () => {
        runHook();
        await controller.verify(
          captchaRealm,
          {
            ...base,
            acr: ACR_PASSWORD,
            password: 'correct',
            captcha_token: 'tok',
          },
          makeReq(),
        );
        expect(loginCaptcha.enforce).toHaveBeenCalledWith(
          captchaRealm,
          CLIENT_IP,
          'user-1',
          'tok',
          expect.any(String),
        );
        expect(stepUpService.recordStepUp).toHaveBeenCalled();
      });

      it("also reads the answer from the provider's own form field", async () => {
        runHook();
        await controller.verify(
          captchaRealm,
          {
            ...base,
            acr: ACR_PASSWORD,
            password: 'correct',
            'h-captcha-response': 'hc',
          } as never,
          makeReq(),
        );
        expect(loginCaptcha.enforce).toHaveBeenCalledWith(
          captchaRealm,
          CLIENT_IP,
          'user-1',
          'hc',
          expect.any(String),
        );
      });

      it('refuses a missing or wrong answer like a wrong password, and says the next attempt needs one', async () => {
        runHook();
        loginCaptcha.enforce.mockRejectedValue(
          new UnauthorizedException('Invalid credentials'),
        );
        loginCaptcha.isRequired.mockResolvedValue(true);
        const err = (await controller
          .verify(
            captchaRealm,
            { ...base, acr: ACR_PASSWORD, password: 'correct' },
            makeReq(),
          )
          .catch((e: unknown) => e)) as UnauthorizedException;
        expect(err).toBeInstanceOf(UnauthorizedException);
        expect(err.getResponse()).toEqual({
          statusCode: 401,
          message: 'Invalid password',
          error: 'Unauthorized',
          captcha_required: true,
          captcha: {
            provider: 'hcaptcha',
            site_key: 'hc-site',
            script_url: expect.stringContaining('hcaptcha.com'),
            token_field: 'h-captcha-response',
          },
        });
        expect(stepUpService.recordStepUp).not.toHaveBeenCalled();
      });

      it('fails closed when the CAPTCHA cannot be verified', async () => {
        runHook();
        loginCaptcha.enforce.mockRejectedValue(
          new LoginCaptchaUnavailableException(),
        );
        await expect(
          controller.verify(
            captchaRealm,
            { ...base, acr: ACR_PASSWORD, password: 'correct' },
            makeReq(),
          ),
        ).rejects.toThrow(LoginCaptchaUnavailableException);
        expect(stepUpService.recordStepUp).not.toHaveBeenCalled();
      });

      it('answers a plain "Invalid password" while no CAPTCHA is required', async () => {
        runHook();
        await expect(
          controller.verify(
            captchaRealm,
            { ...base, acr: ACR_PASSWORD, password: 'wrong' },
            makeReq(),
          ),
        ).rejects.toThrow(new UnauthorizedException('Invalid password'));
      });
    });

    describe('WebAuthn', () => {
      const assertion = {
        id: 'cred-id',
        rawId: 'cred-raw',
        type: 'public-key',
        response: {
          authenticatorData: 'authData',
          clientDataJSON: 'cdj',
          signature: 'sig',
          userHandle: 'uh',
        },
      };
      const waBody = { ...base, acr: ACR_WEBAUTHN, ...assertion };

      it.each([
        ['id', { ...waBody, id: undefined }],
        ['rawId', { ...waBody, rawId: undefined }],
        ['response', { ...waBody, response: undefined }],
        ['type public-key', { ...waBody, type: 'password' }],
      ])('requires %s', async (_l, body) => {
        await expect(controller.verify(realm, body, makeReq())).rejects.toThrow(
          BadRequestException,
        );
        expect(webAuthnService.verifyAuthentication).not.toHaveBeenCalled();
      });

      it.each(['authenticatorData', 'clientDataJSON', 'signature'])(
        'requires response.%s',
        async (field) => {
          const body = {
            ...waBody,
            response: { ...assertion.response, [field]: undefined },
          };
          await expect(
            controller.verify(realm, body, makeReq()),
          ).rejects.toThrow(BadRequestException);
          expect(webAuthnService.verifyAuthentication).not.toHaveBeenCalled();
        },
      );

      it('maps a verification failure to Unauthorized with its message', async () => {
        webAuthnService.verifyAuthentication.mockRejectedValue(
          new Error('challenge expired'),
        );
        await expect(
          controller.verify(realm, waBody, makeReq()),
        ).rejects.toThrow(
          new UnauthorizedException(
            'WebAuthn verification failed: challenge expired',
          ),
        );
        expect(stepUpService.recordStepUp).not.toHaveBeenCalled();
      });

      it('maps a non-Error rejection to Unauthorized', async () => {
        webAuthnService.verifyAuthentication.mockRejectedValue('nope');
        await expect(
          controller.verify(realm, waBody, makeReq()),
        ).rejects.toThrow(
          new UnauthorizedException('WebAuthn verification failed: nope'),
        );
      });

      it("rejects a valid passkey that belongs to someone other than the session's user", async () => {
        webAuthnService.verifyAuthentication.mockResolvedValue({
          user: { id: 'user-2' },
        });
        await expect(
          controller.verify(realm, waBody, makeReq()),
        ).rejects.toThrow(
          new UnauthorizedException(
            'WebAuthn credential does not belong to the session user',
          ),
        );
        expect(stepUpService.recordStepUp).not.toHaveBeenCalled();
      });

      it('passes only the assertion fields to verification and records the step-up', async () => {
        await expect(
          controller.verify(
            realm,
            { ...waBody, extra: 'ignored' } as any,
            makeReq(),
          ),
        ).resolves.toEqual({
          status: 'success',
          acr: ACR_WEBAUTHN,
          amr: ['hwk'],
        });
        expect(webAuthnService.verifyAuthentication).toHaveBeenCalledWith(
          realm,
          {
            id: 'cred-id',
            rawId: 'cred-raw',
            response: {
              authenticatorData: 'authData',
              clientDataJSON: 'cdj',
              signature: 'sig',
              userHandle: 'uh',
            },
            type: 'public-key',
            clientExtensionResults: {},
          },
        );
        expect(stepUpService.recordStepUp).toHaveBeenCalledWith(
          'ls-1',
          ACR_WEBAUTHN,
          600,
        );
      });
    });
  });
});
