import type { Realm } from '@prisma/client';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { SecondFactorVerifier } from './second-factor-verifier.service.js';
import { LoginEventType } from '../events/event-types.js';

describe('SecondFactorVerifier', () => {
  const realm = { id: 'realm-1', name: 'test-realm' } as Realm;
  const assertion = {
    id: 'cred',
    rawId: 'cred',
    type: 'public-key',
    response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c' },
    clientExtensionResults: {},
  } as AuthenticationResponseJSON;
  let mfa: { verifySecondFactor: jest.Mock };
  let bruteForce: Record<string, jest.Mock>;
  let events: { recordLoginEvent: jest.Mock };
  let verifier: SecondFactorVerifier;

  beforeEach(() => {
    mfa = { verifySecondFactor: jest.fn() };
    bruteForce = {
      checkTotpRateLimit: jest
        .fn()
        .mockResolvedValue({ blocked: false, remainingAttempts: 4 }),
      recordTotpFailure: jest.fn().mockResolvedValue(undefined),
      resetTotpFailures: jest.fn().mockResolvedValue(undefined),
    };
    events = { recordLoginEvent: jest.fn().mockResolvedValue(undefined) };
    verifier = new SecondFactorVerifier(
      mfa as any,
      bruteForce as any,
      events as any,
    );
  });

  const factors = [
    { input: { code: '123456' }, factor: 'totp', method: 'totp' },
    {
      input: { recoveryCode: 'r-1' },
      factor: 'recovery',
      method: 'recovery_code',
    },
    {
      input: { webauthn: assertion },
      factor: 'webauthn',
      method: 'webauthn',
    },
    { input: { smsCode: '1234567' }, factor: 'sms', method: 'sms' },
    { input: { emailCode: '123456' }, factor: 'email', method: 'email' },
  ] as const;

  it.each(factors)(
    'records $method and the client only once the challenge is claimed',
    async ({ input, factor, method }) => {
      mfa.verifySecondFactor.mockResolvedValue({ verified: true, factor });
      const result = await verifier.verify(
        realm,
        'user-1',
        input,
        'chal',
        'ip',
        'app',
      );
      if (!result.ok) throw new Error('Expected a verified factor');
      expect(events.recordLoginEvent).not.toHaveBeenCalled();
      await verifier.recordSuccess(realm, 'user-1', result.factor, 'ip', 'app');
      expect(events.recordLoginEvent).toHaveBeenCalledWith({
        realmId: realm.id,
        type: LoginEventType.MFA_VERIFY,
        userId: 'user-1',
        clientId: 'app',
        ipAddress: 'ip',
        details: { method },
      });
    },
  );

  it.each(factors)(
    'records a wrong $method answer without the submitted credential',
    async ({ input, method }) => {
      mfa.verifySecondFactor.mockResolvedValue({ verified: false });
      await verifier.verify(realm, 'user-1', input, 'chal', 'ip', 'app');
      expect(events.recordLoginEvent).toHaveBeenCalledWith({
        realmId: realm.id,
        type: LoginEventType.MFA_VERIFY_ERROR,
        userId: 'user-1',
        clientId: 'app',
        ipAddress: 'ip',
        error: 'Invalid MFA code',
        details: { method },
      });
    },
  );

  it('checks an emailed code bound to this sign-in', async () => {
    mfa.verifySecondFactor.mockResolvedValue({
      verified: true,
      factor: 'email',
    });
    await expect(
      verifier.verify(realm, 'user-1', { emailCode: '123456' }, 'chal', 'ip'),
    ).resolves.toEqual({ ok: true, factor: 'email' });
    expect(mfa.verifySecondFactor).toHaveBeenCalledWith('user-1', {
      method: 'email',
      code: '123456',
      realmId: 'realm-1',
      binding: 'mfa-login:chal',
    });
  });

  it('checks a security key against the challenge of this sign-in', async () => {
    mfa.verifySecondFactor.mockResolvedValue({
      verified: true,
      factor: 'webauthn',
    });
    await expect(
      verifier.verify(realm, 'user-1', { webauthn: assertion }, 'chal', 'ip'),
    ).resolves.toEqual({ ok: true, factor: 'webauthn' });
    expect(mfa.verifySecondFactor).toHaveBeenCalledWith('user-1', {
      method: 'webauthn',
      realm,
      response: assertion,
      binding: 'mfa-login:chal',
    });
  });

  it('counts a wrong emailed code towards the lockout', async () => {
    mfa.verifySecondFactor.mockResolvedValue({ verified: false });
    await expect(
      verifier.verify(realm, 'user-1', { emailCode: '000000' }, 'chal', 'ip'),
    ).resolves.toEqual({
      ok: false,
      reason: 'invalid',
      tooManyAttempts: false,
    });
    expect(bruteForce.recordTotpFailure).toHaveBeenCalledWith(
      realm,
      'user-1',
      'ip',
    );
    expect(events.recordLoginEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: LoginEventType.MFA_VERIFY_ERROR }),
    );
  });

  it('refuses a security-key answer that is not an assertion, as a failure', async () => {
    mfa.verifySecondFactor.mockResolvedValue({ verified: false });
    await expect(
      verifier.verify(realm, 'user-1', { webauthn: null }, 'chal', 'ip'),
    ).resolves.toMatchObject({ ok: false, reason: 'invalid' });
    expect(mfa.verifySecondFactor).toHaveBeenCalledWith('user-1', {
      method: 'totp',
      code: '',
    });
    expect(bruteForce.recordTotpFailure).toHaveBeenCalled();
    expect(events.recordLoginEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: LoginEventType.MFA_VERIFY_ERROR,
        details: { method: 'webauthn' },
      }),
    );
  });

  it('does not check anything while the user is locked out', async () => {
    bruteForce.checkTotpRateLimit.mockResolvedValue({
      blocked: true,
      remainingAttempts: 0,
    });
    await expect(
      verifier.verify(realm, 'user-1', { emailCode: '123456' }, 'chal', 'ip'),
    ).resolves.toEqual({ ok: false, reason: 'rate_limited' });
    expect(mfa.verifySecondFactor).not.toHaveBeenCalled();
    expect(events.recordLoginEvent).not.toHaveBeenCalled();
  });

  it('keeps the other factors as they were', async () => {
    mfa.verifySecondFactor.mockResolvedValue({ verified: true, factor: 'sms' });
    await verifier.verify(realm, 'user-1', { smsCode: '1234567' }, 'c', 'ip');
    expect(mfa.verifySecondFactor).toHaveBeenLastCalledWith('user-1', {
      method: 'sms',
      code: '1234567',
      realmId: 'realm-1',
      purpose: 'login',
      binding: 'c',
    });
    await verifier.verify(realm, 'user-1', { code: '123456' }, 'c', 'ip');
    expect(mfa.verifySecondFactor).toHaveBeenLastCalledWith('user-1', {
      method: 'totp',
      code: '123456',
    });
    await verifier.verify(realm, 'user-1', { recoveryCode: 'r-1' }, 'c', 'ip');
    expect(mfa.verifySecondFactor).toHaveBeenLastCalledWith('user-1', {
      method: 'recovery',
      code: 'r-1',
    });
  });
});
