import type { Realm } from '@prisma/client';
import { ConsentService } from '../consent/consent.service.js';
import {
  DEVICE_VERIFICATION_TYPE,
  DeviceVerificationService,
  type LoadedVerification,
} from './device-verification.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';
import { ACR_MFA, ACR_PASSWORD, ACR_WEBAUTHN } from '../authn-core/acr.js';

describe('DeviceVerificationService', () => {
  const realm = { id: 'realm-1', name: 'test-realm' } as Realm;
  const client = {
    id: 'client-db-id',
    realmId: 'realm-1',
    clientId: 'tv-app',
    name: 'TV App',
    enabled: true,
    requireConsent: false,
    requiredAcr: null as string | null,
    authFlowId: null,
  };
  const user = { id: 'user-1', username: 'alice', enabled: true };

  let prisma: MockPrismaService;
  let crypto: { sha256: jest.Mock };
  let loginService: {
    validateLoginSession: jest.Mock;
    findLoginSession: jest.Mock;
  };
  let stepUp: { getLoginSessionAcr: jest.Mock; getRiskRequiredAcr: jest.Mock };
  let mfa: { isMfaRequired: jest.Mock };
  let consent: { writeGrant: jest.Mock };
  let flowRuntime: { resolveBinding: jest.Mock; ssoRequiredAcr: jest.Mock };
  let service: DeviceVerificationService;

  const device = (overrides: Record<string, unknown> = {}) => ({
    id: 'dc-1',
    deviceCode: 'dev-code',
    userCode: 'ABCD-EFGH',
    clientId: client.id,
    realmId: realm.id,
    scope: 'openid profile',
    userId: null,
    approved: false,
    denied: false,
    interval: 5,
    lastPolledAt: null,
    expiresAt: new Date(Date.now() + 300_000),
    createdAt: new Date(),
    ...overrides,
  });

  const verification = (
    data: Partial<LoadedVerification['data']> = {},
    clientOverrides: Record<string, unknown> = {},
  ): LoadedVerification =>
    ({
      pendingId: 'pending-1',
      data: { realmId: realm.id, deviceCodeId: 'dc-1', ...data },
      device: device(),
      client: { ...client, ...clientOverrides },
    }) as unknown as LoadedVerification;

  const session = (overrides: Record<string, unknown> = {}) => ({
    id: 'ls-1',
    userId: user.id,
    satisfiedAcr: ACR_PASSWORD,
    amr: ['pwd'],
    createdAt: new Date(Date.now() - 60_000),
    ...overrides,
  });

  beforeEach(() => {
    prisma = createMockPrismaService();
    prisma.$transaction.mockImplementation(async (run) => run(prisma));
    crypto = {
      sha256: jest.fn((v: string) => `sha256(${v})`),
    };
    loginService = {
      validateLoginSession: jest.fn().mockResolvedValue(user),
      findLoginSession: jest.fn().mockResolvedValue(session()),
    };
    stepUp = {
      getLoginSessionAcr: jest
        .fn()
        .mockImplementation((s: { satisfiedAcr: string }) =>
          Promise.resolve(s.satisfiedAcr),
        ),
      getRiskRequiredAcr: jest.fn().mockResolvedValue(null),
    };
    mfa = { isMfaRequired: jest.fn().mockResolvedValue(false) };
    consent = { writeGrant: jest.fn().mockResolvedValue({}) };
    flowRuntime = {
      resolveBinding: jest.fn().mockResolvedValue({ kind: 'legacy' }),
      ssoRequiredAcr: jest.fn(),
    };
    service = new DeviceVerificationService(
      prisma as any,
      crypto as any,
      loginService as any,
      stepUp as any,
      mfa as any,
      consent as any,
      flowRuntime as any,
    );
  });

  describe('normalizeUserCode', () => {
    it.each([
      ['ABCD-EFGH', 'ABCD-EFGH'],
      ['abcd-efgh', 'ABCD-EFGH'],
      ['abcdefgh', 'ABCD-EFGH'],
      [' AB CD EF GH ', 'ABCD-EFGH'],
    ])('reads %p as %p', (input, expected) => {
      expect(DeviceVerificationService.normalizeUserCode(input)).toBe(expected);
    });

    it.each([[''], ['ABCD-EFG'], ['ABCD-EFGHI'], ['ABCD-EFG1'], [42], [null]])(
      'refuses %p',
      (input) => {
        expect(DeviceVerificationService.normalizeUserCode(input)).toBeNull();
      },
    );
  });

  describe('start', () => {
    it('stores the verification server-side and gives the browser an opaque handle only', async () => {
      const dc = device();
      prisma.deviceCode.findUnique.mockResolvedValue(dc as any);
      prisma.client.findUnique.mockResolvedValue(client as any);

      const result = await service.start(realm, 'abcd efgh');

      expect(result).toEqual({
        kind: 'ok',
        handle: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        expiresAt: dc.expiresAt,
      });
      const { handle } = result as { handle: string };
      expect(prisma.deviceCode.findUnique).toHaveBeenCalledWith({
        where: { userCode: 'ABCD-EFGH' },
      });
      expect(prisma.pendingAction.create).toHaveBeenCalledWith({
        data: {
          tokenHash: `sha256(${handle})`,
          type: DEVICE_VERIFICATION_TYPE,
          data: { realmId: realm.id, deviceCodeId: 'dc-1' },
          expiresAt: dc.expiresAt,
        },
      });
    });

    it('refuses a malformed code without a lookup', async () => {
      await expect(service.start(realm, 'not a code')).resolves.toEqual({
        kind: 'invalid',
      });
      expect(prisma.deviceCode.findUnique).not.toHaveBeenCalled();
    });

    it.each([
      ['unknown', null, 'invalid'],
      ['of another realm', { realmId: 'other' }, 'invalid'],
      ['expired', { expiresAt: new Date(Date.now() - 1) }, 'expired'],
      ['approved', { approved: true }, 'used'],
      ['denied', { denied: true }, 'used'],
    ])('answers a code that is %s with %p', async (_, overrides, kind) => {
      prisma.deviceCode.findUnique.mockResolvedValue(
        overrides === null ? null : (device(overrides) as any),
      );
      prisma.client.findUnique.mockResolvedValue(client as any);
      await expect(service.start(realm, 'ABCD-EFGH')).resolves.toEqual({
        kind,
      });
      expect(prisma.pendingAction.create).not.toHaveBeenCalled();
    });

    it('treats the code of a disabled client as invalid', async () => {
      prisma.deviceCode.findUnique.mockResolvedValue(device() as any);
      prisma.client.findUnique.mockResolvedValue({
        ...client,
        enabled: false,
      } as any);
      await expect(service.start(realm, 'ABCD-EFGH')).resolves.toEqual({
        kind: 'invalid',
      });
    });
  });

  describe('load', () => {
    const pendingRow = (overrides: Record<string, unknown> = {}) => ({
      id: 'pending-1',
      tokenHash: 'sha256(opaque-handle)',
      type: DEVICE_VERIFICATION_TYPE,
      data: { realmId: realm.id, deviceCodeId: 'dc-1' },
      expiresAt: new Date(Date.now() + 300_000),
      ...overrides,
    });

    it('is missing without a handle, or for a handle of another kind or realm', async () => {
      await expect(service.load(realm, undefined)).resolves.toEqual({
        kind: 'missing',
      });
      prisma.pendingAction.findUnique.mockResolvedValue(
        pendingRow({ type: 'consent_request' }) as any,
      );
      await expect(service.load(realm, 'opaque-handle')).resolves.toEqual({
        kind: 'missing',
      });
      prisma.pendingAction.findUnique.mockResolvedValue(
        pendingRow({ data: { realmId: 'other', deviceCodeId: 'dc-1' } }) as any,
      );
      await expect(service.load(realm, 'opaque-handle')).resolves.toEqual({
        kind: 'missing',
      });
    });

    it('loads the code and its client', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue(pendingRow() as any);
      prisma.deviceCode.findUnique.mockResolvedValue(device() as any);
      prisma.client.findUnique.mockResolvedValue(client as any);
      const loaded = await service.load(realm, 'opaque-handle');
      expect(loaded).toMatchObject({
        pendingId: 'pending-1',
        device: { id: 'dc-1' },
        client: { clientId: 'tv-app' },
      });
    });

    it('ends the verification of a code that expired or was decided meanwhile', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue(pendingRow() as any);
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });
      prisma.deviceCode.findUnique.mockResolvedValue(
        device({ expiresAt: new Date(Date.now() - 1) }) as any,
      );
      await expect(service.load(realm, 'opaque-handle')).resolves.toEqual({
        kind: 'expired',
      });
      expect(prisma.pendingAction.deleteMany).toHaveBeenCalledWith({
        where: { id: 'pending-1', type: DEVICE_VERIFICATION_TYPE },
      });

      prisma.deviceCode.findUnique.mockResolvedValue(
        device({ denied: true }) as any,
      );
      await expect(service.load(realm, 'opaque-handle')).resolves.toEqual({
        kind: 'used',
      });
    });
  });

  describe('evaluateSession', () => {
    it('sends a browser without a session to the login page', async () => {
      await expect(
        service.evaluateSession(realm, verification(), undefined),
      ).resolves.toEqual({ kind: 'login' });
      loginService.validateLoginSession.mockResolvedValue(null);
      await expect(
        service.evaluateSession(realm, verification(), 'sso-token'),
      ).resolves.toEqual({ kind: 'login' });
    });

    it('reuses a valid session, with the acr, amr and sign-in time it carries', async () => {
      const ls = session({ satisfiedAcr: ACR_MFA, amr: ['pwd', 'otp'] });
      loginService.findLoginSession.mockResolvedValue(ls);
      await expect(
        service.evaluateSession(realm, verification(), 'sso-token'),
      ).resolves.toEqual({
        kind: 'ok',
        user,
        context: { acr: ACR_MFA, amr: ['pwd', 'otp'], authTime: ls.createdAt },
      });
    });

    it('derives the amr when a step-up raised the session', async () => {
      loginService.findLoginSession.mockResolvedValue(session());
      stepUp.getLoginSessionAcr.mockResolvedValue(ACR_MFA);
      const decision = await service.evaluateSession(
        realm,
        verification(),
        'sso-token',
      );
      expect(decision).toMatchObject({
        kind: 'ok',
        context: { acr: ACR_MFA, amr: ['pwd', 'otp'] },
      });
    });

    it('signs a user with a second factor in again when the session lacks it, and refuses after that fresh sign-in', async () => {
      mfa.isMfaRequired.mockResolvedValue(true);
      await expect(
        service.evaluateSession(realm, verification(), 'sso-token'),
      ).resolves.toEqual({ kind: 'login' });

      // The session was created after the verification sent the user to
      // the login page, and it is still password-only.
      const requested = new Date(Date.now() - 30_000);
      loginService.findLoginSession.mockResolvedValue(
        session({ createdAt: new Date() }),
      );
      await expect(
        service.evaluateSession(
          realm,
          verification({ loginRequestedAt: requested.toISOString() }),
          'sso-token',
        ),
      ).resolves.toEqual({ kind: 'insufficient', user });
    });

    it.each([
      ['the client', { requiredAcr: ACR_WEBAUTHN }, null, null],
      ['a risk step-up', {}, ACR_MFA, null],
      ['the custom flow', {}, null, ACR_MFA],
    ])(
      'holds the session to what %s requires',
      async (_, clientOverrides, riskAcr, flowAcr) => {
        stepUp.getRiskRequiredAcr.mockResolvedValue(riskAcr);
        if (flowAcr) {
          flowRuntime.resolveBinding.mockResolvedValue({
            kind: 'bound',
            flow: { id: 'flow-1' },
          });
          flowRuntime.ssoRequiredAcr.mockResolvedValue(flowAcr);
        }
        await expect(
          service.evaluateSession(
            realm,
            verification({}, clientOverrides),
            'sso-token',
          ),
        ).resolves.toEqual({ kind: 'login' });
      },
    );

    it('refuses everyone when the client flow binding is misconfigured', async () => {
      flowRuntime.resolveBinding.mockResolvedValue({ kind: 'misconfigured' });
      await expect(
        service.evaluateSession(realm, verification(), 'sso-token'),
      ).resolves.toEqual({ kind: 'misconfigured' });
    });

    it('after "use another account", an older session does not count', async () => {
      const requested = new Date();
      loginService.findLoginSession.mockResolvedValue(
        session({ createdAt: new Date(requested.getTime() - 1000) }),
      );
      await expect(
        service.evaluateSession(
          realm,
          verification({
            switchAccount: true,
            loginRequestedAt: requested.toISOString(),
          }),
          'sso-token',
        ),
      ).resolves.toEqual({ kind: 'login' });

      loginService.findLoginSession.mockResolvedValue(
        session({ createdAt: new Date(requested.getTime() + 1000) }),
      );
      await expect(
        service.evaluateSession(
          realm,
          verification({
            switchAccount: true,
            loginRequestedAt: requested.toISOString(),
          }),
          'sso-token',
        ),
      ).resolves.toMatchObject({ kind: 'ok' });
    });
  });

  describe('decide', () => {
    const context = {
      acr: ACR_MFA,
      amr: ['pwd', 'otp'],
      authTime: new Date(),
    };

    it('approves once, for the user, recording how they signed in', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });
      await expect(
        service.decide(realm, verification(), user as any, true, context),
      ).resolves.toBe(true);
      expect(prisma.deviceCode.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'dc-1',
          realmId: realm.id,
          approved: false,
          denied: false,
          expiresAt: { gt: expect.any(Date) },
        },
        data: {
          approved: true,
          userId: user.id,
          satisfiedAcr: ACR_MFA,
          amr: ['pwd', 'otp'],
          authTime: context.authTime,
        },
      });
      expect(consent.writeGrant).not.toHaveBeenCalled();
    });

    it('remembers the consent of a client that requires consent', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });
      await service.decide(
        realm,
        verification({}, { requireConsent: true }),
        user as any,
        true,
        context,
      );
      expect(consent.writeGrant).toHaveBeenCalledWith(
        prisma,
        realm.id,
        user.id,
        client.id,
        ['openid', 'profile'],
        {
          previous: {
            entry: null,
            excluded: new Set(),
            required: new Set(),
            conflicts: new Set(),
          },
        },
      );
    });

    it('rolls back the device, handle and grant when history fails, allowing a clean retry', async () => {
      const realConsent = new ConsentService(
        prisma as never,
        {} as never,
        {} as never,
      );
      consent.writeGrant.mockImplementation(
        realConsent.writeGrant.bind(realConsent),
      );
      const tx = createMockPrismaService();
      const pending = verification({}, { requireConsent: true });
      tx.pendingAction.deleteMany.mockResolvedValue({ count: 1 });
      tx.userConsent.findUnique.mockResolvedValue({
        scopes: ['openid', 'profile'],
        updatedAt: new Date('2025-01-01'),
      });
      tx.userConsentHistory.findMany.mockResolvedValue([
        {
          action: 'granted',
          metadata: { policyVersions: { profile: '1' } },
        },
      ]);
      tx.consentCategory.findMany.mockResolvedValue([]);
      tx.userConsentHistory.create.mockRejectedValueOnce(
        new Error('history failed'),
      );
      const commit = jest.fn();
      prisma.$transaction.mockImplementation(async (run) => {
        const result = await run(tx);
        commit();
        return result;
      });
      const decide = () =>
        service.decide(realm, pending, user as never, true, context);
      await expect(decide()).rejects.toThrow('history failed');
      expect(commit).not.toHaveBeenCalled();
      expect(prisma.deviceCode.updateMany).not.toHaveBeenCalled();
      expect(prisma.pendingAction.deleteMany).not.toHaveBeenCalled();
      expect(prisma.userConsent.upsert).not.toHaveBeenCalled();
      expect(tx.pendingAction.deleteMany).toHaveBeenCalledTimes(1);
      expect(tx.deviceCode.updateMany).toHaveBeenCalledTimes(1);
      expect(tx.userConsent.upsert).toHaveBeenCalledTimes(1);
      expect(tx.userConsentHistory.findMany).toHaveBeenCalledTimes(1);
      await expect(decide()).resolves.toBe(true);
      expect(commit).toHaveBeenCalledTimes(1);
      expect(
        tx.userConsentHistory.create.mock.calls[1][0].data.metadata,
      ).toMatchObject({
        policyVersions: { profile: '1' },
        acceptedAt: '2025-01-01T00:00:00.000Z',
      });
    });

    it.each(['deleted', 'disabled', 'required'])(
      'approves the original device scope after a category change (%s)',
      async (kind) => {
        prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });
        prisma.userConsentHistory.findMany.mockResolvedValue([
          {
            action: 'updated',
            metadata: {
              declinedCategories: { profile: { scopes: ['profile'] } },
            },
          },
        ]);
        prisma.consentCategory.findMany.mockResolvedValue(
          kind === 'deleted'
            ? []
            : [
                {
                  id: 'profile',
                  key: 'profile',
                  scopes: [],
                  enabled: kind !== 'disabled',
                },
                ...(kind === 'required'
                  ? [
                      {
                        id: 'locked',
                        key: 'locked',
                        scopes: ['profile'],
                        required: true,
                      },
                    ]
                  : []),
              ],
        );
        const pending = verification({}, { requireConsent: true });
        pending.device.scope = 'profile';
        expect(
          await service.decide(realm, pending, user as never, true, context),
        ).toBe(true);
        const { data } = prisma.deviceCode.updateMany.mock.calls[0][0];
        expect(data.approved).toBe(true);
        expect(data).not.toHaveProperty('scope');
        expect(consent.writeGrant.mock.calls[0][4]).toEqual(['profile']);
      },
    );

    it.each([true, false])(
      'removes declined scopes before device approval with requireConsent=%s',
      async (requireConsent) => {
        prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });
        prisma.userConsentHistory.findMany.mockResolvedValue([
          {
            action: 'updated',
            metadata: {
              declinedCategories: {
                profile: { version: null, policyId: null },
              },
            },
          },
        ]);
        prisma.consentCategory.findMany.mockResolvedValue([
          { id: 'profile', key: 'profile', scopes: [] },
        ]);
        const pending = verification({}, { requireConsent });
        expect(
          await service.decide(realm, pending, user as never, true, context),
        ).toBe(true);
        expect(
          prisma.deviceCode.updateMany.mock.calls[0][0].data,
        ).toMatchObject({
          approved: true,
          scope: 'openid',
        });
        if (requireConsent)
          expect(consent.writeGrant).toHaveBeenCalledWith(
            prisma,
            realm.id,
            user.id,
            client.id,
            ['openid'],
            expect.objectContaining({ previous: expect.anything() }),
          );
        else expect(consent.writeGrant).not.toHaveBeenCalled();
      },
    );

    it('denies a device that requested only a declined scope', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });
      prisma.userConsentHistory.findMany.mockResolvedValue([
        {
          action: 'updated',
          metadata: {
            declinedCategories: { profile: { scopes: ['profile'] } },
          },
        },
      ]);
      prisma.consentCategory.findMany.mockResolvedValue([
        { id: 'profile', key: 'profile', scopes: [] },
      ]);
      const pending = verification({}, { requireConsent: true });
      pending.device.scope = 'profile';
      expect(
        await service.decide(realm, pending, user as never, true, context),
      ).toBe('denied');
      expect(prisma.deviceCode.updateMany.mock.calls[0][0].data).toEqual({
        denied: true,
        userId: user.id,
      });
      expect(consent.writeGrant).not.toHaveBeenCalled();
    });

    it('denies for the user', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });
      await service.decide(realm, verification(), user as any, false, context);
      expect(prisma.deviceCode.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { denied: true, userId: user.id } }),
      );
      expect(consent.writeGrant).not.toHaveBeenCalled();
      expect(prisma.userConsentHistory.findMany).not.toHaveBeenCalled();
    });

    it('decides nothing when the handle was already used', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 0 });
      await expect(
        service.decide(realm, verification(), user as any, true, context),
      ).resolves.toBe(false);
      expect(prisma.deviceCode.updateMany).not.toHaveBeenCalled();
    });

    it('reports a code another request decided first', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });
      prisma.deviceCode.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        service.decide(realm, verification(), user as any, true, context),
      ).resolves.toBe(false);
    });
  });

  it('refuse denies the device without a user', async () => {
    prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });
    await service.refuse(realm, verification());
    expect(prisma.deviceCode.updateMany).toHaveBeenCalledWith({
      where: { id: 'dc-1', realmId: realm.id, approved: false, denied: false },
      data: { denied: true },
    });
  });
});
