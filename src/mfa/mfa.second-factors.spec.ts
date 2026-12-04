import type { Realm } from '@prisma/client';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import {
  MfaService,
  emailOtpBinding,
  webAuthnCountsAsSecondFactor,
  webAuthnMfaBinding,
} from './mfa.service.js';

/** Passkeys and email codes as second factors (MfaService). */
describe('MfaService second factors: passkeys and email codes', () => {
  const realm = {
    id: 'realm-1',
    name: 'test-realm',
    webAuthnEnabled: true,
    webAuthnMfaEnabled: true,
  } as Realm;
  const assertion = {
    id: 'cred',
    rawId: 'cred',
    type: 'public-key',
    response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' },
    clientExtensionResults: {},
  } as AuthenticationResponseJSON;

  let prisma: {
    userCredential: Record<string, jest.Mock>;
    user: { findUnique: jest.Mock };
    webAuthnCredential: { count: jest.Mock };
    recoveryCode: { deleteMany: jest.Mock };
    otpAttempt: { deleteMany: jest.Mock };
  };
  let emailOtp: { verify: jest.Mock };
  let webAuthn: { verifyAuthentication: jest.Mock };
  let service: MfaService;

  /** The user's verified credential rows and passkey count. */
  function enrolled(types: string[], passkeys = 0, realmFlags = realm) {
    prisma.userCredential.findMany.mockResolvedValue(
      types.map((type) => ({ type })),
    );
    prisma.userCredential.findUnique.mockImplementation(
      ({ where }: { where: { userId_type: { type: string } } }) =>
        Promise.resolve(
          types.includes(where.userId_type.type) ? { verified: true } : null,
        ),
    );
    prisma.user.findUnique.mockResolvedValue({
      realmId: 'realm-1',
      realm: {
        webAuthnEnabled: realmFlags.webAuthnEnabled,
        webAuthnMfaEnabled: realmFlags.webAuthnMfaEnabled,
      },
    });
    prisma.webAuthnCredential.count.mockResolvedValue(passkeys);
  }

  beforeEach(() => {
    prisma = {
      userCredential: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        upsert: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      user: { findUnique: jest.fn() },
      webAuthnCredential: { count: jest.fn() },
      recoveryCode: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      otpAttempt: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };
    emailOtp = { verify: jest.fn() };
    webAuthn = { verifyAuthentication: jest.fn() };
    service = new MfaService(
      prisma as any,
      {} as any,
      undefined,
      undefined,
      undefined,
      emailOtp as any,
      webAuthn as any,
    );
  });

  describe('webAuthnCountsAsSecondFactor', () => {
    it('needs passkeys on and counted as a second factor', () => {
      expect(webAuthnCountsAsSecondFactor(realm)).toBe(true);
      expect(
        webAuthnCountsAsSecondFactor({ ...realm, webAuthnMfaEnabled: false }),
      ).toBe(false);
      expect(
        webAuthnCountsAsSecondFactor({ ...realm, webAuthnEnabled: false }),
      ).toBe(false);
      expect(webAuthnCountsAsSecondFactor(null)).toBe(false);
    });
  });

  it('binds codes and challenges to their purpose', () => {
    expect(emailOtpBinding('login', 't')).toBe('mfa-login:t');
    expect(emailOtpBinding('enroll', 't')).not.toBe(
      emailOtpBinding('login', 't'),
    );
    expect(webAuthnMfaBinding('step_up', 't')).toBe('mfa-step_up:t');
  });

  describe('getEnrolledFactors', () => {
    it('lists email codes and passkeys with the other factors, in order', async () => {
      enrolled(['email', 'totp'], 2);
      await expect(service.getEnrolledFactors('user-1')).resolves.toEqual([
        'totp',
        'email',
        'webauthn',
      ]);
      expect(prisma.webAuthnCredential.count).toHaveBeenCalledWith({
        where: { userId: 'user-1', realmId: 'realm-1' },
      });
    });

    it('leaves passkeys out where the realm does not count them', async () => {
      enrolled([], 1, { ...realm, webAuthnMfaEnabled: false });
      await expect(service.getEnrolledFactors('user-1')).resolves.toEqual([]);
      expect(prisma.webAuthnCredential.count).not.toHaveBeenCalled();
      await expect(service.isMfaEnabled('user-1')).resolves.toBe(false);
    });

    it('makes a passkey count as having a second factor', async () => {
      enrolled([], 1);
      await expect(service.isMfaEnabled('user-1')).resolves.toBe(true);
    });
  });

  describe('hasFlowCodeFactor', () => {
    it.each([
      [['totp'], 0, true],
      [['sms'], 0, true],
      [['email'], 0, false],
      [[], 1, false],
    ])('%j with %d passkeys: %s', async (types, passkeys, expected) => {
      enrolled(types, passkeys);
      await expect(service.hasFlowCodeFactor('user-1')).resolves.toBe(expected);
    });
  });

  describe('email codes', () => {
    it('turns them on as a verified credential without a secret', async () => {
      await service.enableEmail('user-1');
      expect(prisma.userCredential.upsert).toHaveBeenCalledWith({
        where: { userId_type: { userId: 'user-1', type: 'email' } },
        create: {
          userId: 'user-1',
          type: 'email',
          secretKey: '',
          verified: true,
        },
        update: { verified: true },
      });
    });

    it('turns them off, and the recovery codes with the last factor', async () => {
      enrolled([]);
      await service.disableEmail('user-1');
      expect(prisma.userCredential.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', type: 'email' },
      });
      expect(prisma.recoveryCode.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
      });
    });

    it('keeps the recovery codes while another factor is left', async () => {
      enrolled(['totp']);
      await service.disableEmail('user-1');
      expect(prisma.recoveryCode.deleteMany).not.toHaveBeenCalled();
    });

    it('checks an emailed code against the binding it was sent for', async () => {
      enrolled(['email']);
      emailOtp.verify.mockResolvedValue({ ok: true });
      const binding = emailOtpBinding('login', 'challenge');
      await expect(
        service.verifySecondFactor('user-1', {
          method: 'email',
          code: ' 123456 ',
          realmId: 'realm-1',
          binding,
        }),
      ).resolves.toEqual({ verified: true, factor: 'email' });
      expect(emailOtp.verify).toHaveBeenCalledWith({
        realmId: 'realm-1',
        userId: 'user-1',
        binding,
        code: '123456',
      });
    });

    it('refuses a wrong code', async () => {
      enrolled(['email']);
      emailOtp.verify.mockResolvedValue({ ok: false, reason: 'invalid' });
      await expect(
        service.verifySecondFactor('user-1', {
          method: 'email',
          code: '000000',
          realmId: 'realm-1',
          binding: 'b',
        }),
      ).resolves.toEqual({ verified: false });
    });

    it('never accepts an email code from a user who did not turn them on', async () => {
      enrolled(['totp']);
      await expect(
        service.verifySecondFactor('user-1', {
          method: 'email',
          code: '123456',
          realmId: 'realm-1',
          binding: 'b',
        }),
      ).resolves.toEqual({ verified: false });
      expect(emailOtp.verify).not.toHaveBeenCalled();
    });

    it('refuses an empty code without looking it up', async () => {
      await expect(
        service.verifySecondFactor('user-1', {
          method: 'email',
          code: '  ',
          realmId: 'realm-1',
          binding: 'b',
        }),
      ).resolves.toEqual({ verified: false });
      expect(emailOtp.verify).not.toHaveBeenCalled();
    });
  });

  describe('passkeys and security keys', () => {
    const input = (r: Realm = realm) => ({
      method: 'webauthn' as const,
      realm: r,
      response: assertion,
      binding: webAuthnMfaBinding('login', 'challenge'),
    });

    it('accepts an assertion of one of the user’s keys', async () => {
      webAuthn.verifyAuthentication.mockResolvedValue({
        user: { id: 'user-1' },
      });
      await expect(
        service.verifySecondFactor('user-1', input()),
      ).resolves.toEqual({ verified: true, factor: 'webauthn' });
      expect(webAuthn.verifyAuthentication).toHaveBeenCalledWith(
        realm,
        assertion,
        'mfa-login:challenge',
        undefined,
        'user-1',
      );
    });

    it('refuses an assertion of another user’s key', async () => {
      webAuthn.verifyAuthentication.mockResolvedValue({
        user: { id: 'user-2' },
      });
      await expect(
        service.verifySecondFactor('user-1', input()),
      ).resolves.toEqual({ verified: false });
    });

    it('refuses an assertion the library rejects', async () => {
      webAuthn.verifyAuthentication.mockRejectedValue(
        new Error('Challenge expired'),
      );
      await expect(
        service.verifySecondFactor('user-1', input()),
      ).resolves.toEqual({ verified: false });
    });

    it('refuses any assertion where the realm does not count passkeys', async () => {
      await expect(
        service.verifySecondFactor(
          'user-1',
          input({ ...realm, webAuthnMfaEnabled: false }),
        ),
      ).resolves.toEqual({ verified: false });
      expect(webAuthn.verifyAuthentication).not.toHaveBeenCalled();
    });
  });

  it('removes email codes with the other factors on an admin reset', async () => {
    await service.disableAllFactors('user-1');
    expect(prisma.userCredential.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', type: { in: ['totp', 'sms', 'email'] } },
    });
  });
});
