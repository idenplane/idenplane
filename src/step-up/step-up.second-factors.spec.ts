import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import type { Realm } from '@prisma/client';
import { StepUpController } from './step-up.controller.js';
import { ACR_MFA } from '../authn-core/acr.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';
import { EmailOtpError } from '../auth-flow/email-otp.service.js';

/** Passkeys, security keys and email codes in an MFA step-up. */
describe('StepUpController second factors', () => {
  const realm = {
    id: 'realm-1',
    name: 'acme',
    smsProvider: 'none',
    webAuthnEnabled: true,
    webAuthnMfaEnabled: true,
  } as unknown as Realm;
  const user = { id: 'user-1', username: 'jdoe', email: 'j@example.com' };
  const req = () =>
    ({
      cookies: { [SESSION_COOKIE]: 'sso' },
      headers: {},
      socket: { remoteAddress: '198.51.100.20' },
    }) as unknown as Request;
  const assertion = {
    id: 'cred',
    rawId: 'cred',
    type: 'public-key',
    response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' },
  };

  let mfaService: Record<string, jest.Mock>;
  let webAuthnService: Record<string, jest.Mock>;
  let emailOtp: Record<string, jest.Mock>;
  let stepUpService: Record<string, jest.Mock>;
  let controller: StepUpController;

  beforeEach(() => {
    stepUpService = {
      isStepUpCached: jest.fn().mockResolvedValue(false),
      recordStepUp: jest.fn().mockResolvedValue(undefined),
    };
    mfaService = {
      isMfaEnabled: jest.fn().mockResolvedValue(true),
      isEmailEnabled: jest.fn().mockResolvedValue(true),
      createMfaChallenge: jest.fn().mockResolvedValue('mfa-tok'),
      getEnrolledFactors: jest.fn().mockResolvedValue(['email', 'webauthn']),
      getMfaChallenge: jest
        .fn()
        .mockResolvedValue({ userId: 'user-1', realmId: 'realm-1' }),
      validateMfaChallengeWithAttemptCheck: jest
        .fn()
        .mockResolvedValue({ userId: 'user-1', realmId: 'realm-1' }),
      verifySecondFactor: jest.fn(),
      consumeMfaChallenge: jest.fn().mockResolvedValue(true),
    };
    webAuthnService = {
      generateAuthenticationOptions: jest
        .fn()
        .mockResolvedValue({ challenge: 'chal', allowCredentials: [] }),
    };
    emailOtp = {
      canDeliver: jest.fn().mockResolvedValue(true),
      send: jest.fn().mockResolvedValue({
        maskedEmail: 'j***@example.com',
        expiresAt: new Date('2026-12-04T10:05:00.000Z'),
      }),
    };
    controller = new StepUpController(
      stepUpService as any,
      {
        client: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ stepUpCacheDuration: 600, requiredAcr: null }),
        },
        loginSession: { findUnique: jest.fn().mockResolvedValue({ id: 'ls' }) },
      } as any,
      mfaService as any,
      {
        validateLoginSession: jest.fn().mockResolvedValue(user),
        findUserById: jest.fn().mockResolvedValue(user),
      } as any,
      { sha256: (s: string) => `h(${s})` } as any,
      webAuthnService as any,
      {
        checkTotpRateLimit: jest.fn().mockResolvedValue({ blocked: false }),
        recordTotpFailure: jest.fn().mockResolvedValue(undefined),
        resetTotpFailures: jest.fn().mockResolvedValue(undefined),
      } as any,
      {} as any,
      { enforce: jest.fn(), isRequired: jest.fn() } as any,
      {} as never,
      emailOtp as any,
    );
  });

  describe('challenge', () => {
    it('offers a passkey with options bound to the MFA token, and email codes', async () => {
      await expect(
        controller.challenge(realm, ACR_MFA, 'client-a', req()),
      ).resolves.toEqual({
        status: 'challenge_required',
        challenge_type: 'webauthn',
        methods: ['webauthn', 'email', 'recovery'],
        acr: ACR_MFA,
        mfa_token: 'mfa-tok',
        webauthn_options: { challenge: 'chal', allowCredentials: [] },
      });
      expect(
        webAuthnService.generateAuthenticationOptions,
      ).toHaveBeenCalledWith(realm, 'user-1', 'mfa-step_up:mfa-tok');
    });

    it('leaves out email codes the realm cannot deliver, and passkeys it does not count', async () => {
      emailOtp.canDeliver.mockResolvedValue(false);
      const res = (await controller.challenge(
        { ...realm, webAuthnMfaEnabled: false } as Realm,
        ACR_MFA,
        'client-a',
        req(),
      )) as { methods: string[]; webauthn_options?: unknown };
      expect(res.methods).toEqual(['recovery']);
      expect(res.webauthn_options).toBeUndefined();
    });
  });

  describe('sendEmail', () => {
    it('emails a code bound to the MFA token', async () => {
      await expect(
        controller.sendEmail(realm, { mfa_token: 'mfa-tok' }, req()),
      ).resolves.toEqual({
        status: 'sent',
        masked_email: 'j***@example.com',
        expires_at: '2026-12-04T10:05:00.000Z',
      });
      expect(emailOtp.send).toHaveBeenCalledWith({
        realm,
        user,
        binding: 'mfa-step_up:mfa-tok',
      });
    });

    it('refuses another user’s MFA token', async () => {
      mfaService.getMfaChallenge.mockResolvedValue({
        userId: 'user-2',
        realmId: 'realm-1',
      });
      await expect(
        controller.sendEmail(realm, { mfa_token: 'mfa-tok' }, req()),
      ).rejects.toThrow(UnauthorizedException);
      expect(emailOtp.send).not.toHaveBeenCalled();
    });

    it('refuses a user who did not turn email codes on', async () => {
      mfaService.isEmailEnabled.mockResolvedValue(false);
      await expect(
        controller.sendEmail(realm, { mfa_token: 'mfa-tok' }, req()),
      ).rejects.toThrow(BadRequestException);
      expect(emailOtp.send).not.toHaveBeenCalled();
    });

    it('reports the send limits as a bad request', async () => {
      emailOtp.send.mockRejectedValue(
        new EmailOtpError('rate_limited', 'Too many codes'),
      );
      await expect(
        controller.sendEmail(realm, { mfa_token: 'mfa-tok' }, req()),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('verify', () => {
    const body = { acr: ACR_MFA, client_id: 'client-a', mfa_token: 'mfa-tok' };

    it('accepts an emailed code bound to the MFA token (amr otp)', async () => {
      mfaService.verifySecondFactor.mockResolvedValue({
        verified: true,
        factor: 'email',
      });
      await expect(
        controller.verify(
          realm,
          { ...body, method: 'email', otp: '123456' },
          req(),
        ),
      ).resolves.toEqual({
        status: 'success',
        acr: ACR_MFA,
        amr: ['pwd', 'otp'],
      });
      expect(mfaService.verifySecondFactor).toHaveBeenCalledWith('user-1', {
        method: 'email',
        code: '123456',
        realmId: 'realm-1',
        binding: 'mfa-step_up:mfa-tok',
      });
    });

    it('accepts a security key (amr hwk)', async () => {
      mfaService.verifySecondFactor.mockResolvedValue({
        verified: true,
        factor: 'webauthn',
      });
      await expect(
        controller.verify(
          realm,
          { ...body, method: 'webauthn', ...assertion } as any,
          req(),
        ),
      ).resolves.toEqual({
        status: 'success',
        acr: ACR_MFA,
        amr: ['pwd', 'hwk'],
      });
      expect(mfaService.verifySecondFactor).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({
          method: 'webauthn',
          binding: 'mfa-step_up:mfa-tok',
          response: expect.objectContaining({ id: 'cred' }),
        }),
      );
    });

    it('requires a whole assertion for a security key', async () => {
      await expect(
        controller.verify(
          realm,
          { ...body, method: 'webauthn', id: 'cred' } as any,
          req(),
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mfaService.verifySecondFactor).not.toHaveBeenCalled();
    });
  });
});
