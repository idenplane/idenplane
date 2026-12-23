import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { FlowStepHandlers } from './flow-step-handlers.service.js';
import {
  BrokeredUserNotCreatedException,
  FederatedLinkConflictException,
} from '../broker/broker.service.js';
import { BrokeredProfileNotSavedException } from '../broker/broker-mappers.service.js';
import { LdapOperationError } from '../user-federation/ldap.client.js';
import { PasskeyUserMismatchError } from '../webauthn/webauthn.service.js';
import type { RuntimeStep } from './flow-graph.js';

const realm = { id: 'realm-1' } as never;
const alice = { id: 'u-alice', username: 'alice', federationLink: null };
const pw: RuntimeStep = {
  id: 'pw',
  type: 'password',
  order: 1,
  required: true,
};
const ldap: RuntimeStep = {
  id: 'ld',
  type: 'ldap',
  order: 1,
  required: true,
  config: { federationProviderId: 'corp' },
};

describe('FlowStepHandlers', () => {
  let login: {
    validateCredentials: jest.Mock;
    assertIpNotLocked: jest.Mock;
    assertAccountNotLocked: jest.Mock;
  };
  let verifier: { verify: jest.Mock };
  let webAuthn: { verifyAuthentication: jest.Mock };
  let emailOtp: { verify: jest.Mock };
  let magicLinks: { matchesFlowLink: jest.Mock; completeFlowLink: jest.Mock };
  let broker: {
    fetchExternalIdentity: jest.Mock;
    resolveFederatedUser: jest.Mock;
    belongsToUser: jest.Mock;
  };
  let handlers: FlowStepHandlers;

  beforeEach(() => {
    login = {
      validateCredentials: jest.fn().mockResolvedValue(alice),
      assertIpNotLocked: jest.fn().mockResolvedValue(undefined),
      assertAccountNotLocked: jest.fn(),
    };
    verifier = { verify: jest.fn() };
    webAuthn = { verifyAuthentication: jest.fn() };
    emailOtp = { verify: jest.fn() };
    magicLinks = {
      matchesFlowLink: jest.fn().mockReturnValue(true),
      completeFlowLink: jest.fn().mockResolvedValue(true),
    };
    broker = {
      fetchExternalIdentity: jest
        .fn()
        .mockResolvedValue({ idp: {}, external: { sub: 's' } }),
      resolveFederatedUser: jest.fn(),
      belongsToUser: jest.fn(),
    };
    handlers = new FlowStepHandlers(
      login as never,
      verifier as never,
      webAuthn as never,
      emailOtp as never,
      magicLinks as never,
      broker as never,
    );
  });

  describe('email_otp', () => {
    it('passes a correct code as otp, bound to the transaction', async () => {
      emailOtp.verify.mockResolvedValue({ ok: true });
      const out = await handlers.emailOtp(
        realm,
        'u-alice',
        { code: '123456' },
        'txn-1',
      );
      expect(out).toEqual({ kind: 'passed', userId: 'u-alice', amr: ['otp'] });
      expect(emailOtp.verify).toHaveBeenCalledWith({
        realmId: 'realm-1',
        userId: 'u-alice',
        binding: 'txn-1',
        code: '123456',
      });
    });

    it.each([
      ['invalid', 'failed'],
      ['expired', 'failed'],
      ['not_found', 'failed'],
      ['locked', 'locked'],
    ])('maps %s to %s (locked never runs a fallback)', async (reason, kind) => {
      emailOtp.verify.mockResolvedValue({ ok: false, reason });
      const out = await handlers.emailOtp(realm, 'u-alice', { code: '1' }, 't');
      expect(out.kind).toBe(kind);
    });
  });

  describe('magic_link', () => {
    const link = {
      requestId: 'req-1',
      tokenHash: 'h',
      userId: 'u-alice',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };

    it('passes the link of this transaction once, as otp, for its account', async () => {
      const out = await handlers.magicLink({ token: 't' }, link, null);
      expect(out).toEqual({ kind: 'passed', userId: 'u-alice', amr: ['otp'] });
      expect(magicLinks.completeFlowLink).toHaveBeenCalledWith('req-1');
    });

    it('fails a token that is not this transaction’s link, without using it', async () => {
      magicLinks.matchesFlowLink.mockReturnValue(false);
      const out = await handlers.magicLink({ token: 'other' }, link, null);
      expect(out.kind).toBe('failed');
      expect(magicLinks.completeFlowLink).not.toHaveBeenCalled();
      expect((await handlers.magicLink({ token: 't' }, null, null)).kind).toBe(
        'failed',
      );
    });

    it('fails a link already used (single use)', async () => {
      magicLinks.completeFlowLink.mockResolvedValue(false);
      expect((await handlers.magicLink({ token: 't' }, link, null)).kind).toBe(
        'failed',
      );
    });

    it('refuses a link for another account than the identified one', async () => {
      const out = await handlers.magicLink({ token: 't' }, link, {
        id: 'u-bob',
      } as never);
      expect(out).toEqual({ kind: 'user_mismatch' });
      expect(magicLinks.completeFlowLink).not.toHaveBeenCalled();
    });
  });

  describe('social', () => {
    const social: RuntimeStep = {
      id: 'so',
      type: 'social',
      order: 1,
      required: true,
      config: { providerAlias: 'google' },
    };
    const input = (over: Record<string, unknown> = {}) => ({
      alias: 'google',
      code: 'c',
      flow: { txn: 't', step: 'so', nonce: 'n' },
      ...over,
    });

    it('identifies the linked (or new) account with no methods', async () => {
      broker.resolveFederatedUser.mockResolvedValue({
        id: 'u-alice',
        enabled: true,
      });
      const out = await handlers.social(realm, social, input(), null);
      expect(out).toMatchObject({ kind: 'passed', userId: 'u-alice', amr: [] });
    });

    it('fails a cancelled sign-in or another provider, so a fallback can run', async () => {
      expect(
        (await handlers.social(realm, social, input({ code: undefined }), null))
          .kind,
      ).toBe('failed');
      expect(
        (await handlers.social(realm, social, input({ alias: 'github' }), null))
          .kind,
      ).toBe('failed');
      expect(broker.fetchExternalIdentity).not.toHaveBeenCalled();
    });

    it('fails a provider error and a link-only miss', async () => {
      broker.fetchExternalIdentity.mockRejectedValueOnce(
        new UnauthorizedException('Failed to exchange code'),
      );
      expect((await handlers.social(realm, social, input(), null)).kind).toBe(
        'failed',
      );
      broker.resolveFederatedUser.mockRejectedValueOnce(
        new UnauthorizedException('link-only'),
      );
      expect((await handlers.social(realm, social, input(), null)).kind).toBe(
        'failed',
      );
    });

    it('after identification: never creates an account, and refuses someone else', async () => {
      broker.belongsToUser.mockResolvedValueOnce('linked');
      expect(
        await handlers.social(realm, social, input(), alice as never),
      ).toMatchObject({ kind: 'passed', userId: 'u-alice' });
      broker.belongsToUser.mockResolvedValueOnce('not_linked');
      expect(
        (await handlers.social(realm, social, input(), alice as never)).kind,
      ).toBe('failed');
      broker.belongsToUser.mockResolvedValueOnce('other_user');
      expect(
        await handlers.social(realm, social, input(), alice as never),
      ).toEqual({ kind: 'user_mismatch' });
      expect(broker.resolveFederatedUser).not.toHaveBeenCalled();
    });

    it('fails the step cleanly when the account is linked to the provider with another subject', async () => {
      broker.resolveFederatedUser.mockRejectedValueOnce(
        new FederatedLinkConflictException('Google'),
      );
      const before = await handlers.social(realm, social, input(), null);
      expect(before).toMatchObject({ kind: 'failed' });
      expect((before as { message: string }).message).toMatch(
        /already linked to Google through a different Google account/,
      );
      broker.belongsToUser.mockRejectedValueOnce(
        new FederatedLinkConflictException('Google'),
      );
      expect(
        (await handlers.social(realm, social, input(), alice as never)).kind,
      ).toBe('failed');
    });

    it('fails the step cleanly when LDAP refuses the new account’s entry', async () => {
      broker.resolveFederatedUser.mockRejectedValueOnce(
        new BrokeredUserNotCreatedException(
          new LdapOperationError('write', 'busy (LDAP result 51)', 51),
        ),
      );
      const out = await handlers.social(realm, social, input(), null);
      expect(out).toMatchObject({ kind: 'failed' });
      expect((out as { message: string }).message).toMatch(
        /could not be saved in your organization's directory/,
      );
    });

    it('fails the step cleanly when LDAP refuses the profile the sign-in changes', async () => {
      broker.resolveFederatedUser.mockRejectedValueOnce(
        new BrokeredProfileNotSavedException(),
      );
      const before = await handlers.social(realm, social, input(), null);
      expect(before).toMatchObject({ kind: 'failed' });
      expect((before as { message: string }).message).toMatch(
        /could not be saved in your organization's directory/,
      );
      broker.belongsToUser.mockRejectedValueOnce(
        new BrokeredProfileNotSavedException(),
      );
      expect(
        (await handlers.social(realm, social, input(), alice as never)).kind,
      ).toBe('failed');
    });

    it('takes a SAML identity the ACS verified, without an OAuth code', async () => {
      broker.resolveFederatedUser.mockResolvedValue({
        id: 'u-alice',
        enabled: true,
      });
      const verified = {
        idp: { alias: 'google' },
        external: { sub: 'name-id' },
      };
      const out = await handlers.social(
        realm,
        social,
        input({ code: undefined, verified }),
        null,
      );
      expect(out).toMatchObject({ kind: 'passed', userId: 'u-alice' });
      expect(broker.fetchExternalIdentity).not.toHaveBeenCalled();
      expect(
        (
          await handlers.social(
            realm,
            social,
            input({
              code: undefined,
              verified: { ...verified, idp: { alias: 'other' } },
            }),
            null,
          )
        ).kind,
      ).toBe('failed');
    });
  });

  describe('password', () => {
    it('passes with the password methods', async () => {
      const out = await handlers.password(
        realm,
        pw,
        { username: 'alice', password: 'x' },
        null,
        'ip',
      );
      expect(out).toMatchObject({
        kind: 'passed',
        userId: 'u-alice',
        amr: ['pwd'],
      });
    });

    it('refuses another username than the pinned user before checking any password', async () => {
      const out = await handlers.password(
        realm,
        pw,
        { username: 'mallory', password: 'x' },
        alice as never,
        'ip',
      );
      expect(out).toEqual({ kind: 'user_mismatch' });
      expect(login.validateCredentials).not.toHaveBeenCalled();
    });

    it('reports a locked account as locked, a wrong password as failed', async () => {
      login.validateCredentials.mockRejectedValueOnce(
        new UnauthorizedException(
          'Account is temporarily locked. Please try again later.',
        ),
      );
      expect(
        (
          await handlers.password(
            realm,
            pw,
            { username: 'alice', password: 'x' },
            null,
            'ip',
          )
        ).kind,
      ).toBe('locked');
      login.validateCredentials.mockRejectedValueOnce(
        new UnauthorizedException('Invalid credentials'),
      );
      expect(
        (
          await handlers.password(
            realm,
            pw,
            { username: 'alice', password: 'x' },
            null,
            'ip',
          )
        ).kind,
      ).toBe('failed');
    });

    it('lets other errors through (never a fallback)', async () => {
      login.validateCredentials.mockRejectedValueOnce(new Error('db down'));
      await expect(
        handlers.password(
          realm,
          pw,
          { username: 'alice', password: 'x' },
          null,
          'ip',
        ),
      ).rejects.toThrow('db down');
    });

    it('an ldap step needs a directory user of the configured provider', async () => {
      expect(
        (
          await handlers.password(
            realm,
            ldap,
            { username: 'alice', password: 'x' },
            null,
            'ip',
          )
        ).kind,
      ).toBe('failed');
      login.validateCredentials.mockResolvedValue({
        ...alice,
        federationLink: 'other',
      });
      expect(
        (
          await handlers.password(
            realm,
            ldap,
            { username: 'alice', password: 'x' },
            null,
            'ip',
          )
        ).kind,
      ).toBe('failed');
      login.validateCredentials.mockResolvedValue({
        ...alice,
        federationLink: 'corp',
      });
      expect(
        (
          await handlers.password(
            realm,
            ldap,
            { username: 'alice', password: 'x' },
            null,
            'ip',
          )
        ).kind,
      ).toBe('passed');
    });
  });

  describe('totp', () => {
    it('binds a texted code to the transaction and reports the factor', async () => {
      verifier.verify.mockResolvedValue({ ok: true, factor: 'sms' });
      const out = await handlers.totp(
        realm,
        'u-alice',
        { smsCode: '1' },
        'txn-1',
        'ip',
        'app',
      );
      expect(verifier.verify).toHaveBeenCalledWith(
        realm,
        'u-alice',
        { code: undefined, recoveryCode: undefined, smsCode: '1' },
        'txn-1',
        'ip',
        'app',
      );
      expect(out).toEqual({
        kind: 'passed',
        userId: 'u-alice',
        amr: ['sms'],
        factor: 'sms',
      });
    });

    it('preserves the recovery factor separately from its otp AMR', async () => {
      verifier.verify.mockResolvedValue({ ok: true, factor: 'recovery' });
      const out = await handlers.totp(
        realm,
        'u-alice',
        { recoveryCode: 'r-1' },
        'txn-1',
        'ip',
        'app',
      );
      expect(out).toEqual({
        kind: 'passed',
        userId: 'u-alice',
        amr: ['otp'],
        factor: 'recovery',
      });
    });

    it('maps the rate limit to locked and a wrong code to failed', async () => {
      verifier.verify.mockResolvedValueOnce({
        ok: false,
        reason: 'rate_limited',
      });
      expect(
        (await handlers.totp(realm, 'u', { code: '1' }, 't', 'ip')).kind,
      ).toBe('locked');
      verifier.verify.mockResolvedValueOnce({
        ok: false,
        reason: 'invalid',
        tooManyAttempts: false,
      });
      expect(
        (await handlers.totp(realm, 'u', { code: '1' }, 't', 'ip')).kind,
      ).toBe('failed');
    });
  });

  describe('webauthn', () => {
    it('passes the binding and the identified user to the verifier', async () => {
      webAuthn.verifyAuthentication.mockResolvedValue({ user: alice });
      const out = await handlers.webauthn(
        realm,
        { response: {} as never, binding: 'b' },
        'u-alice',
        '203.0.113.9',
      );
      expect(webAuthn.verifyAuthentication).toHaveBeenCalledWith(
        realm,
        {},
        'b',
        expect.any(Function),
        'u-alice',
      );
      expect(login.assertIpNotLocked).toHaveBeenCalledWith(
        realm,
        '203.0.113.9',
      );
      expect(out).toMatchObject({ kind: 'passed', amr: ['hwk'] });
    });

    it('refuses a blocked IP with the generic answer, before the assertion is looked at', async () => {
      login.assertIpNotLocked.mockRejectedValue(
        new UnauthorizedException('Invalid credentials'),
      );
      const out = await handlers.webauthn(
        realm,
        { response: {} as never, binding: 'b' },
        null,
        '203.0.113.9',
      );
      expect(out).toEqual({ kind: 'failed', message: 'Invalid credentials' });
      expect(webAuthn.verifyAuthentication).not.toHaveBeenCalled();
    });

    it('refuses a brute-force-locked account as locked, once the passkey is proven', async () => {
      const locked = { ...alice, lockedUntil: new Date(Date.now() + 60_000) };
      login.assertAccountNotLocked.mockImplementation(() => {
        throw new UnauthorizedException(
          'Account is temporarily locked. Please try again later.',
        );
      });
      // The verifier runs the check on the passkey's owner after the
      // signature and before the passkey counts as used.
      webAuthn.verifyAuthentication.mockImplementation(
        async (
          _realm: unknown,
          _response: unknown,
          _binding: unknown,
          assertAllowed: (user: unknown) => void,
        ) => {
          assertAllowed(locked);
          return { user: locked };
        },
      );
      const out = await handlers.webauthn(
        realm,
        { response: {} as never, binding: 'b' },
        null,
        'ip',
      );
      expect(out).toEqual({
        kind: 'locked',
        message: 'Account is temporarily locked. Please try again later.',
      });
      expect(login.assertAccountNotLocked).toHaveBeenCalledWith(realm, locked);
    });

    it('maps another user’s passkey to user_mismatch', async () => {
      webAuthn.verifyAuthentication.mockRejectedValue(
        new PasskeyUserMismatchError(),
      );
      expect(
        (
          await handlers.webauthn(
            realm,
            { response: {} as never, binding: 'b' },
            'u',
            'ip',
          )
        ).kind,
      ).toBe('user_mismatch');
    });

    it('maps a bad assertion to failed and a counter rollback to locked', async () => {
      webAuthn.verifyAuthentication.mockRejectedValueOnce(
        new NotFoundException('Passkey not found'),
      );
      expect(
        (
          await handlers.webauthn(
            realm,
            { response: {} as never, binding: 'b' },
            null,
            'ip',
          )
        ).kind,
      ).toBe('failed');
      webAuthn.verifyAuthentication.mockRejectedValueOnce(
        new BadRequestException('Counter rollback detected'),
      );
      expect(
        (
          await handlers.webauthn(
            realm,
            { response: {} as never, binding: 'b' },
            null,
            'ip',
          )
        ).kind,
      ).toBe('locked');
    });

    it('fails without a challenge handle', async () => {
      expect(
        (
          await handlers.webauthn(
            realm,
            { response: {} as never, binding: undefined },
            null,
            'ip',
          )
        ).kind,
      ).toBe('failed');
      expect(webAuthn.verifyAuthentication).not.toHaveBeenCalled();
    });
  });
});
