import { Logger } from '@nestjs/common';
import { ConsentService, type ConsentRequest } from './consent.service.js';
import {
  categoryScopes,
  checkRememberedConsent,
  portalChoices,
  withoutDeclinedScopes,
} from './consent-preferences.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';

describe('ConsentService', () => {
  let service: ConsentService;
  let logout: { notifySessionsEnded: jest.Mock };
  let prisma: MockPrismaService;
  let crypto: {
    generateSecret: jest.Mock;
    sha256: jest.Mock;
    verifyPassword: jest.Mock;
    hashPassword: jest.Mock;
  };

  const realmId = 'realm-1';
  const userId = 'user-1';
  const clientId = 'client-1';

  const mockConsentRequest: ConsentRequest = {
    userId: 'user-1',
    clientId: 'client-1',
    clientName: 'My App',
    realmName: 'test-realm',
    scopes: ['openid', 'profile'],
    oauthParams: {
      client_id: 'my-app',
      redirect_uri: 'https://app.example.com/callback',
    },
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    crypto = {
      generateSecret: jest.fn().mockReturnValue('raw-token-123'),
      sha256: jest.fn().mockReturnValue('hashed-token-123'),
      verifyPassword: jest.fn(),
      hashPassword: jest.fn(),
    };
    // No categories configured by default → recordConsentHistory tags nothing.
    prisma.consentCategory.findMany.mockResolvedValue([]);
    prisma.userConsentHistory.findMany.mockResolvedValue([]);
    prisma.$transaction.mockImplementation(async (fn) => fn(prisma));
    logout = { notifySessionsEnded: jest.fn() };
    service = new ConsentService(prisma as any, crypto as any, logout as never);
  });

  // ─── consentedScopes ─────────────────────────────────────────────

  describe('category preferences', () => {
    const category = {
      id: 'category',
      key: 'marketing',
      displayName: 'Marketing',
      scopes: ['profile'],
      configurableByUser: true,
      showInAccountPortal: true,
      policies: [
        { id: 'version', version: '1', publishedAt: new Date('2025-02-01') },
      ],
    };
    const consent = {
      userId,
      clientId,
      scopes: ['openid', 'profile'],
      updatedAt: new Date('2025-01-01'),
    };
    beforeEach(() => {
      prisma.consentCategory.findMany.mockResolvedValue([category]);
      prisma.userConsent.findUnique.mockResolvedValue(consent);
      prisma.userConsentHistory.findMany.mockResolvedValue([]);
    });

    async function approve(
      realm: string,
      request: ConsentRequest,
      body: Record<string, unknown>,
    ) {
      const approval = await service.approveRequest(realm, request, body);
      if (approval?.approvedScopes.length) {
        const afterCommit = await approval.recordConsent(
          prisma as never,
          'my-app',
        );
        afterCommit?.();
      } else if (approval && request.scopes.length) {
        await approval.recordRefusal();
      }
      return approval?.approvedScopes ?? null;
    }

    function useLatestGrant() {
      const latest =
        prisma.userConsentHistory.create.mock.calls.at(-1)![0].data;
      prisma.userConsent.findUnique.mockResolvedValue({
        ...consent,
        scopes: latest.scopes,
      });
      prisma.userConsentHistory.findMany.mockResolvedValue([latest]);
      return latest.metadata;
    }

    it('accepts the whole legacy form and records every applicable policy', async () => {
      prisma.consentCategory.findMany.mockResolvedValue([
        category,
        { ...category, id: 'basic', scopes: ['openid'], policies: [] },
      ]);
      expect(await approve(realmId, mockConsentRequest, {})).toEqual(
        consent.scopes,
      );
      expect(useLatestGrant()).toMatchObject({
        policyVersions: { category: '1', basic: null },
        policyIds: { category: 'version', basic: null },
        declinedCategories: {},
      });
      expect(
        await service.consentedScopes(
          userId,
          clientId,
          consent.scopes,
          realmId,
        ),
      ).toEqual(consent.scopes);
    });

    it('stores effective defaults for subsequent checks while excluding declined defaults', async () => {
      const request = {
        ...mockConsentRequest,
        scopes: ['openid', 'web-origins', 'profile'],
        oauthParams: { ...mockConsentRequest.oauthParams, scope: 'openid' },
      };
      await approve(realmId, request, { policy_snapshot: 'hashed-token-123' });
      const metadata = useLatestGrant();
      expect(metadata.declinedCategories.category.scopes).toEqual(['profile']);
      expect(prisma.userConsent.upsert.mock.calls[0][0].update.scopes).toEqual([
        'openid',
        'web-origins',
      ]);
      expect(
        await service.consentedScopes(
          userId,
          clientId,
          ['openid'],
          realmId,
          request.scopes,
        ),
      ).toEqual(['openid', 'web-origins']);
    });

    it('accepts an empty snapshot only when there are no choices', async () => {
      const body = { policy_snapshot: '' };
      expect(await approve(realmId, mockConsentRequest, body)).toBeNull();
      prisma.consentCategory.findMany.mockResolvedValue([]);
      expect(await approve(realmId, mockConsentRequest, body)).toEqual(
        consent.scopes,
      );
      expect(
        await approve(realmId, mockConsentRequest, {
          ...body,
          consent_categories: 'invented',
        }),
      ).toBeNull();
      expect(prisma.userConsent.upsert).toHaveBeenCalledTimes(1);
    });

    it('accepts posted required IDs without accepting an unchecked optional category', async () => {
      prisma.consentCategory.findMany.mockResolvedValue([
        category,
        { ...category, id: 'basic', scopes: ['openid'], required: true },
      ]);
      expect(
        await approve(realmId, mockConsentRequest, {
          policy_snapshot: 'hashed-token-123',
          consent_categories: 'basic',
        }),
      ).toEqual(['openid']);
      expect(
        await approve(realmId, mockConsentRequest, {
          policy_snapshot: 'hashed-token-123',
          consent_categories: ['basic', category.id],
        }),
      ).toEqual(consent.scopes);
    });

    it('records unchecked categories separately from accepted versions', async () => {
      await expect(
        approve(realmId, mockConsentRequest, {
          policy_snapshot: 'hashed-token-123',
        }),
      ).resolves.toEqual(['openid']);
      expect(prisma.userConsent.upsert.mock.calls[0][0].update.scopes).toEqual([
        'openid',
      ]);
      expect(useLatestGrant()).toMatchObject({
        policyVersions: {},
        declinedCategories: { category: { version: '1', policyId: 'version' } },
      });
      expect(
        await service.authorizationDeclines(realmId, userId, clientId),
      ).toEqual({
        excluded: new Set(['profile']),
        required: new Set(['openid']),
        conflicts: new Set(),
      });
      await expect(
        approve(realmId, mockConsentRequest, {
          policy_snapshot: 'hashed-token-123',
          consent_categories: 'category',
        }),
      ).resolves.toEqual(['openid', 'profile']);
      expect(
        prisma.userConsentHistory.create.mock.calls[1][0].data,
      ).toMatchObject({
        policyVersion: '1',
        metadata: { policyVersions: { category: '1' }, declinedCategories: {} },
      });
    });
    it('keeps other sessions on first consent, repeated refusals and policy re-consent', async () => {
      prisma.userConsent.findUnique.mockResolvedValue(null);
      const decline = async () => {
        expect(
          await approve(realmId, mockConsentRequest, {
            policy_snapshot: 'hashed-token-123',
          }),
        ).toEqual(['openid']);
        return useLatestGrant();
      };
      await decline();
      await decline();
      prisma.consentCategory.findMany.mockResolvedValue([
        { ...category, policies: [{ id: 'new', version: '2' }] },
      ]);
      const latest = await decline();
      expect(latest.declinedCategories.category.version).toBe('2');
      expect(prisma.userConsentHistory.create).toHaveBeenCalledTimes(3);
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
      expect(logout.notifySessionsEnded).not.toHaveBeenCalled();
    });

    it('revokes once for a newly declined grant and never for an unrelated omitted scope', async () => {
      const body = { policy_snapshot: 'hashed-token-123' };
      prisma.userConsent.findUnique.mockResolvedValue({
        ...consent,
        scopes: ['openid', 'email'],
      });
      await approve(realmId, mockConsentRequest, body);
      useLatestGrant();
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      await approve(realmId, mockConsentRequest, {
        ...body,
        consent_categories: category.id,
      });
      useLatestGrant();
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      await approve(realmId, mockConsentRequest, body);
      useLatestGrant();
      await approve(realmId, mockConsentRequest, body);
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(logout.notifySessionsEnded).toHaveBeenCalledTimes(1);
    });

    it.each(['organization:acme', 'organization:*'])(
      'reads %s as a single organization permission, including the key fallback',
      async (alias) => {
        const scopes = [alias, 'profile', 'organization', alias];
        expect(categoryScopes({ key: 'other', scopes })).toEqual([
          'organization',
          'profile',
        ]);
        expect(categoryScopes({ key: alias, scopes: [] })).toEqual([
          'organization',
        ]);
        prisma.consentCategory.findMany.mockResolvedValue([
          { ...category, scopes: [alias] },
          { ...category, key: 'other', scopes: ['email'] },
        ]);
        expect(
          await service.resolveCategoryKeys(realmId, ['organization:beta']),
        ).toEqual(['marketing']);
      },
    );

    describe.each([true, false])('requireConsent=%s', (requireConsent) => {
      const plain = 'organization';
      const alias = 'organization:acme';
      const wildcard = 'organization:*';
      const forms = [plain, alias, 'organization:beta', wildcard];

      async function silent(scope: string) {
        const effective = [...new Set(['openid', scope, plain])];
        const declines = requireConsent
          ? undefined
          : await service.authorizationDeclines(realmId, userId, clientId);
        if (!requireConsent && !declines) return effective;
        const { approved } = await checkRememberedConsent(
          service,
          { checkTargets: async () => ({ scope: 'openid' }) } as never,
          {
            realm: { id: realmId } as never,
            client: { id: clientId, requireConsent } as never,
            userId,
            params: { scope: 'openid ' + scope, prompt: 'none' },
            resolved: effective.join(' '),
            force: false,
            declines,
          },
        );
        return approved;
      }

      async function expectRefused() {
        for (const scope of forms) {
          expect(await silent(scope)).toEqual(['openid']);
        }
        expect(
          await withoutDeclinedScopes(
            prisma as never,
            realmId,
            userId,
            clientId,
            ['openid', ...forms],
          ),
        ).toEqual(['openid']);
      }

      it.each([alias, wildcard])(
        'refuses %s with a plain default, approves, then refuses again',
        async (mapping) => {
          prisma.userConsent.findUnique.mockResolvedValue(null);
          prisma.consentCategory.findMany.mockResolvedValue([
            { ...category, scopes: [mapping] },
          ]);
          const request = {
            ...mockConsentRequest,
            scopes: ['openid', alias, plain],
          };
          const body = { policy_snapshot: 'hashed-token-123' };
          expect(await approve(realmId, request, body)).toEqual(['openid']);
          useLatestGrant();
          await expectRefused();
          expect(
            await approve(realmId, request, {
              ...body,
              consent_categories: category.id,
            }),
          ).toEqual(request.scopes);
          expect(useLatestGrant().declinedCategories).toEqual({});
          expect(await silent(alias)).toEqual(request.scopes);
          expect(await silent(plain)).toEqual(['openid', plain]);
          expect(await silent(wildcard)).toEqual(
            requireConsent ? null : ['openid', wildcard, plain],
          );
          expect(
            await approve(
              realmId,
              { ...request, scopes: ['openid', wildcard, plain] },
              body,
            ),
          ).toEqual(['openid']);
          useLatestGrant();
          await expectRefused();
          expect(logout.notifySessionsEnded).toHaveBeenCalledTimes(1);
        },
      );

      it('honors a saved alias refusal even if a plain default survived in the old grant', async () => {
        prisma.consentCategory.findMany.mockResolvedValue([
          { ...category, scopes: [alias] },
        ]);
        prisma.userConsent.findUnique.mockResolvedValue({
          ...consent,
          scopes: ['openid', plain],
        });
        prisma.userConsentHistory.findMany.mockResolvedValue([
          {
            action: 'granted',
            metadata: {
              policyVersions: {},
              declinedCategories: {
                category: {
                  version: '1',
                  policyId: 'version',
                  scopes: [alias],
                },
              },
            },
          },
        ]);
        await expectRefused();
        expect(prisma.userConsent.upsert).not.toHaveBeenCalled();
        expect(prisma.userConsentHistory.create).not.toHaveBeenCalled();
      });
    });

    it('withdraws every organization form from a saved alias grant in the portal', async () => {
      prisma.consentCategory.findMany.mockResolvedValue([
        { ...category, scopes: ['organization:acme'] },
      ]);
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      Object.assign(prisma.userConsent, {
        findFirst: jest.fn().mockResolvedValue({
          ...consent,
          id: 'old',
          scopes: [
            ...consent.scopes,
            'organization',
            'organization:acme',
            'organization:*',
          ],
        }),
        updateMany,
      });
      expect(
        await service.withdrawCategory(
          realmId,
          userId,
          clientId,
          category.id,
          {},
        ),
      ).toBe('Marketing');
      expect(updateMany.mock.calls[0][0].data.scopes).toEqual(consent.scopes);
    });

    const refuseAll = (scope: string) =>
      approve(
        realmId,
        { ...mockConsentRequest, scopes: [scope] },
        {
          policy_snapshot: 'hashed-token-123',
        },
      );

    it('remembers failed requests without a grant, applies current mappings and resets on full revocation', async () => {
      prisma.userConsent.findUnique.mockResolvedValue(null);
      const mail = { ...category, id: 'mail', key: 'mail', scopes: ['email'] };
      prisma.consentCategory.findMany.mockResolvedValue([category, mail]);
      const read = (requested: string[], effective = requested) =>
        service.consentedScopes(
          userId,
          clientId,
          requested,
          realmId,
          effective,
        );
      for (const scope of ['profile', 'email']) {
        expect(await refuseAll(scope)).toEqual([]);
        const latest =
          prisma.userConsentHistory.create.mock.calls.at(-1)![0].data;
        expect(latest).toMatchObject({
          action: 'updated',
          scopes: [],
        });
        expect(latest.policyVersion).toBeUndefined();
        expect(Object.keys(latest.metadata)).toEqual(['declinedCategories']);
        prisma.userConsentHistory.findMany.mockResolvedValue([latest]);
        // Without a grant a client that requires consent always asks again.
        expect(await read([scope])).toBeNull();
      }
      expect(prisma.userConsent.upsert).not.toHaveBeenCalled();
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(logout.notifySessionsEnded).not.toHaveBeenCalled();
      expect(await read([])).toBeNull();
      expect(await read(['openid', 'email'])).toBeNull();
      expect(await read(['email'], ['email', 'groups'])).toBeNull();
      prisma.consentCategory.findMany.mockResolvedValue([
        { ...category, scopes: ['profile', 'phone'] },
        mail,
      ]);
      expect(
        (await service.authorizationDeclines(realmId, userId, clientId))
          ?.excluded,
      ).toEqual(new Set(['profile', 'phone', 'email']));
      prisma.consentCategory.findMany.mockResolvedValueOnce([
        { ...category, policies: [{ id: 'v2', version: '2' }] },
      ]);
      expect(await read(['profile'])).toBeNull();
      await service.revokeConsent(realmId, userId, clientId);
      const revoked =
        prisma.userConsentHistory.create.mock.calls.at(-1)![0].data;
      expect(revoked).toMatchObject({ action: 'revoked', scopes: [] });
      prisma.userConsentHistory.findMany.mockResolvedValue([revoked]);
      expect(await read(['profile'])).toBeNull();
      expect(
        await service.authorizationDeclines(realmId, userId, clientId),
      ).toBeUndefined();
    });

    it.each(['browser', 'device'])(
      'preserves refusal history through the first unrelated %s grant',
      async (source) => {
        prisma.userConsent.findUnique.mockResolvedValue(null);
        await refuseAll('profile');
        const history = prisma.userConsentHistory.create.mock.calls[0][0].data;
        prisma.userConsentHistory.findMany.mockResolvedValue([history]);
        if (source === 'device') {
          await service.grantConsent(realmId, userId, clientId, ['openid']);
        } else {
          await approve(
            realmId,
            { ...mockConsentRequest, scopes: ['openid'] },
            {},
          );
        }
        const metadata = useLatestGrant();
        expect(metadata.declinedCategories).toEqual(
          history.metadata.declinedCategories,
        );
        expect(metadata.acceptedAt).toBeUndefined();
        expect(
          await service.consentedScopes(
            userId,
            clientId,
            consent.scopes,
            realmId,
          ),
        ).toEqual(['openid']);
        await approve(realmId, mockConsentRequest, {
          policy_snapshot: 'hashed-token-123',
          consent_categories: category.id,
        });
        expect(useLatestGrant().declinedCategories).toEqual({});
      },
    );

    it.each([
      ['openid organization:other', true],
      ['organization:*', true],
      ['openid organization', true],
      ['openid phone', true],
      ['openid phone:read', false],
      [null, false],
    ] as const)(
      'checks live refresh scopes (%s) on a failed first authorization',
      async (scope, matches) => {
        prisma.userConsent.findUnique.mockResolvedValue(null);
        prisma.consentCategory.findMany.mockResolvedValue([
          { ...category, scopes: ['organization:acme', 'phone'] },
        ]);
        prisma.refreshToken.findMany.mockResolvedValue([{ scope }]);
        prisma.$queryRaw.mockResolvedValue([{ id: 'ended' }]);
        prisma.$transaction.mockImplementation(async (run) => {
          const result = await run(prisma);
          expect(logout.notifySessionsEnded).not.toHaveBeenCalled();
          return result;
        });
        expect(await refuseAll('organization:acme')).toEqual([]);
        expect(prisma.refreshToken.findMany).toHaveBeenCalledWith({
          where: {
            clientId: 'my-app',
            revoked: false,
            expiresAt: { gt: expect.any(Date) },
            session: {
              userId,
              user: { realmId },
              expiresAt: { gt: expect.any(Date) },
            },
          },
          select: { scope: true },
        });
        expect(prisma.refreshToken.updateMany).toHaveBeenCalledTimes(
          Number(matches),
        );
        expect(prisma.$queryRaw).toHaveBeenCalledTimes(Number(matches));
        expect(logout.notifySessionsEnded).toHaveBeenCalledTimes(
          Number(matches),
        );
        if (matches)
          expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
            where: {
              clientId: 'my-app',
              session: { userId, user: { realmId } },
            },
            data: { revoked: true, rotatedAt: null },
          });
      },
    );

    it.each([1, 2, 3])(
      'rereads the grant in a fresh transaction after %i lost updates',
      async (conflicts) => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => {});
        const updateMany = jest.fn().mockResolvedValue({ count: 1 });
        Object.assign(prisma.userConsent, { updateMany });
        for (let i = 0; i < conflicts; i++)
          updateMany.mockResolvedValueOnce({ count: 0 });
        let attempts = 0;
        prisma.$transaction.mockImplementation(async (run) => {
          attempts++;
          prisma.userConsent.findUnique.mockResolvedValueOnce({
            ...consent,
            id: 'grant',
            client: { clientId: 'my-app' },
            updatedAt: new Date(attempts),
            scopes: ['profile', 'kept-' + attempts],
          });
          const result = await run(prisma);
          expect(logout.notifySessionsEnded).not.toHaveBeenCalled();
          return result;
        });
        try {
          expect(await refuseAll('profile')).toEqual([]);
          expect(attempts).toBe(Math.min(conflicts + 1, 3));
          expect(updateMany).toHaveBeenLastCalledWith({
            where: { id: 'grant', updatedAt: new Date(attempts) },
            data: { scopes: ['kept-' + attempts] },
          });
          const committed = conflicts === 3 ? 0 : 1;
          expect(prisma.userConsentHistory.create).toHaveBeenCalledTimes(
            committed,
          );
          expect(prisma.refreshToken.updateMany).toHaveBeenCalledTimes(
            committed,
          );
          expect(logout.notifySessionsEnded).toHaveBeenCalledTimes(committed);
          expect(warn.mock.calls).toEqual(
            committed
              ? []
              : [['Consent withdrawal conflicted on all three attempts']],
          );
        } finally {
          warn.mockRestore();
        }
      },
    );

    it('records a refusal of the entire previous grant once, without issuing a code or forgetting the refusal', async () => {
      const request = { ...mockConsentRequest, scopes: ['profile'] };
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      Object.assign(prisma.userConsent, { updateMany });
      const refuse = () =>
        approve(realmId, request, {
          policy_snapshot: 'hashed-token-123',
        });
      prisma.userConsent.findUnique.mockResolvedValueOnce({
        ...consent,
        id: 'grant',
        scopes: request.scopes,
        client: { clientId: 'my-app' },
      });
      expect(await refuse()).toEqual([]);
      expect(updateMany).toHaveBeenCalledWith({
        where: { id: 'grant', updatedAt: consent.updatedAt },
        data: { scopes: [] },
      });
      expect(useLatestGrant().declinedCategories).toEqual({
        category: { version: '1', policyId: 'version', scopes: ['profile'] },
      });
      expect(await refuse()).toEqual([]);
      expect(prisma.userConsentHistory.create).toHaveBeenCalledTimes(1);
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(logout.notifySessionsEnded).toHaveBeenCalledTimes(1);
      expect(prisma.authorizationCode.create).not.toHaveBeenCalled();
    });

    it('reuses a refusal for explicit and default scopes until a fresh policy or category needs a decision', async () => {
      await approve(realmId, mockConsentRequest, {
        policy_snapshot: 'hashed-token-123',
      });
      useLatestGrant();
      for (const scopes of [consent.scopes, ['openid']]) {
        expect(
          await service.consentedScopes(
            userId,
            clientId,
            scopes,
            realmId,
            consent.scopes,
          ),
        ).toEqual(['openid']);
      }
      for (const categories of [
        [{ ...category, required: true }],
        [{ ...category, policies: [{ id: 'new', version: '1' }] }],
        [{ ...category, policies: [{ id: 'version', version: '2' }] }],
        [category, { ...category, id: 'new', policies: [] }],
        [
          category,
          { ...category, id: 'shared', scopes: ['openid'], policies: [] },
        ],
      ]) {
        prisma.consentCategory.findMany.mockResolvedValueOnce(categories);
        expect(
          await service.consentedScopes(
            userId,
            clientId,
            consent.scopes,
            realmId,
          ),
        ).toBeNull();
      }
      expect(
        await service.consentedScopes(
          userId,
          clientId,
          [...consent.scopes, 'email'],
          realmId,
        ),
      ).toBeNull();
    });

    it('retains the browser grant, versions and refusals through device approval', async () => {
      const scopes = [...consent.scopes, 'email'];
      prisma.consentCategory.findMany.mockResolvedValue([
        category,
        { ...category, id: 'mail', key: 'mail', scopes: ['email'] },
      ]);
      await approve(
        realmId,
        { ...mockConsentRequest, scopes },
        {
          policy_snapshot: 'hashed-token-123',
          consent_categories: 'mail',
        },
      );
      const browser = useLatestGrant();
      await service.grantConsent(realmId, userId, clientId, ['openid']);
      const device = useLatestGrant();
      expect(device.declinedCategories).toEqual(browser.declinedCategories);
      expect(device.policyVersions).toEqual({ mail: '1' });
      expect(
        await service.consentedScopes(userId, clientId, scopes, realmId),
      ).toEqual(['openid', 'email']);
    });

    it('preserves policy versions and the original date on device approval without declines', async () => {
      await approve(realmId, mockConsentRequest, {
        policy_snapshot: 'hashed-token-123',
        consent_categories: category.id,
      });
      useLatestGrant();
      await service.grantConsent(realmId, userId, clientId, consent.scopes);
      const device = useLatestGrant();
      expect(device).toMatchObject({
        policyVersions: { category: '1' },
        policyIds: { category: 'version' },
        acceptedAt: consent.updatedAt.toISOString(),
        declinedCategories: {},
      });
      const resume = () =>
        service.consentedScopes(userId, clientId, consent.scopes, realmId);
      expect(await resume()).toEqual(consent.scopes);
      prisma.consentCategory.findMany.mockResolvedValue([
        { ...category, policies: [{ id: 'later', version: '2' }] },
      ]);
      expect(await resume()).toBeNull();
      await approve(realmId, mockConsentRequest, {
        policy_snapshot: 'hashed-token-123',
        consent_categories: category.id,
      });
      useLatestGrant();
      expect(await resume()).toEqual(consent.scopes);
    });

    it('does not move a 1.6.1 consent date past a publication when approving a device', async () => {
      await service.grantConsent(realmId, userId, clientId, ['profile']);
      const latest = useLatestGrant();
      expect(latest.acceptedAt).toBe(consent.updatedAt.toISOString());
      expect(latest).not.toHaveProperty('policyVersions');
      // As in 1.6.1, the last device grant replaces scopes when there are no refusals.
      expect(prisma.userConsent.upsert.mock.calls[0][0].update.scopes).toEqual([
        'profile',
      ]);
      prisma.userConsent.findUnique.mockResolvedValue({
        scopes: ['profile'],
        updatedAt: new Date('2025-04-01'),
      });
      expect(
        await service.consentedScopes(userId, clientId, ['profile'], realmId),
      ).toBeNull();
    });

    it('keeps versionless refusals through unrelated requests until approval, publication or revocation', async () => {
      prisma.consentCategory.findMany.mockResolvedValue([
        { ...category, policies: [] },
      ]);
      await approve(realmId, mockConsentRequest, {
        policy_snapshot: 'hashed-token-123',
      });
      useLatestGrant();
      await approve(
        realmId,
        { ...mockConsentRequest, scopes: ['openid', 'email'] },
        {},
      );
      expect(useLatestGrant().declinedCategories).toEqual({
        category: { version: null, policyId: null, scopes: ['profile'] },
      });
      const read = () =>
        service.consentedScopes(userId, clientId, consent.scopes, realmId);
      expect(await read()).toEqual(['openid']);
      prisma.consentCategory.findMany.mockResolvedValueOnce([category]);
      expect(await read()).toBeNull();
      await approve(realmId, mockConsentRequest, {
        policy_snapshot: 'hashed-token-123',
        consent_categories: 'category',
      });
      expect(useLatestGrant().declinedCategories).toEqual({});
      expect(
        await service.authorizationDeclines(realmId, userId, clientId),
      ).toBeUndefined();
      expect(await read()).toEqual(consent.scopes);
      prisma.userConsent.findUnique.mockResolvedValue(null);
      prisma.userConsentHistory.findMany.mockResolvedValue([
        { action: 'revoked' },
      ]);
      expect(
        await service.authorizationDeclines(realmId, userId, clientId),
      ).toBeUndefined();
      expect(await read()).toBeNull();
    });

    it('refuses a stale form or an invented category without recording consent', async () => {
      expect(
        await approve(realmId, mockConsentRequest, {
          policy_snapshot: 'old',
        }),
      ).toBeNull();
      expect(
        await approve(realmId, mockConsentRequest, {
          policy_snapshot: 'hashed-token-123',
          consent_categories: ['other'],
        }),
      ).toBeNull();
      expect(
        await approve(realmId, mockConsentRequest, {
          consent_categories: 'category',
        }),
      ).toBeNull();
      expect(prisma.userConsent.upsert).not.toHaveBeenCalled();
    });
    it('uses the key fallback and keeps mandatory and non-configurable categories locked', async () => {
      prisma.consentCategory.findMany.mockResolvedValue([
        { ...category, scopes: [], key: 'profile', required: true },
        {
          ...category,
          id: 'second',
          scopes: ['email'],
          configurableByUser: false,
        },
      ]);
      const request = {
        ...mockConsentRequest,
        scopes: ['openid', 'profile', 'email'],
      };
      expect(
        await approve(realmId, request, {
          policy_snapshot: 'hashed-token-123',
        }),
      ).toEqual(request.scopes);
    });
    it('preserves independent versions for multiple categories and checks only requested scopes', async () => {
      prisma.consentCategory.findMany.mockResolvedValue([
        category,
        {
          ...category,
          id: 'two',
          scopes: ['email'],
          policies: [{ version: 'A' }],
        },
      ]);
      const scopes = ['openid', 'profile', 'email'];
      await approve(
        realmId,
        { ...mockConsentRequest, scopes },
        {
          policy_snapshot: 'hashed-token-123',
          consent_categories: ['category', 'two'],
        },
      );
      const latest = prisma.userConsentHistory.create.mock.calls[0][0].data;
      expect(latest.metadata.policyVersions).toEqual({
        category: '1',
        two: 'A',
      });
      prisma.userConsentHistory.findMany.mockResolvedValue([latest]);
      prisma.userConsent.findUnique.mockResolvedValue({ ...consent, scopes });
      expect(
        await service.consentedScopes(userId, clientId, scopes, realmId),
      ).toEqual(scopes);
      prisma.consentCategory.findMany.mockResolvedValue([
        { ...category, policies: [{ version: '2' }] },
      ]);
      expect(
        await service.consentedScopes(
          userId,
          clientId,
          ['openid', 'email'],
          realmId,
        ),
      ).toEqual(['openid', 'email']);
      expect(
        await service.consentedScopes(userId, clientId, scopes, realmId),
      ).toBeNull();
    });
    it('preserves implicit defaults on 1.6.1 grants and prompts for a missing explicit scope', async () => {
      prisma.userConsent.findUnique.mockResolvedValue({
        scopes: ['openid'],
        updatedAt: new Date('2026-01-01'),
      });
      expect(
        await service.consentedScopes(
          userId,
          clientId,
          ['openid'],
          realmId,
          consent.scopes,
        ),
      ).toEqual(consent.scopes);
      expect(
        await service.consentedScopes(
          userId,
          clientId,
          consent.scopes,
          realmId,
        ),
      ).toBeNull();
    });
    it('asks about a policy published after consent, including for an implicit default', async () => {
      prisma.userConsent.findUnique.mockResolvedValue({
        ...consent,
        updatedAt: new Date('2026-01-01'),
      });
      expect(
        await service.consentedScopes(
          userId,
          clientId,
          consent.scopes,
          realmId,
        ),
      ).toEqual(consent.scopes);
      prisma.userConsent.findUnique.mockResolvedValue(consent);
      expect(
        await service.consentedScopes(
          userId,
          clientId,
          consent.scopes,
          realmId,
        ),
      ).toBeNull();
      prisma.userConsent.findUnique.mockResolvedValue({
        ...consent,
        scopes: ['openid'],
      });
      prisma.userConsentHistory.findMany.mockResolvedValue([
        { metadata: { policyVersions: {} } },
      ]);
      expect(
        await service.consentedScopes(
          userId,
          clientId,
          ['openid'],
          realmId,
          consent.scopes,
        ),
      ).toBeNull();
    });
    it('requires every matching optional category and keeps a repeated refusal unchanged', async () => {
      prisma.consentCategory.findMany.mockResolvedValue([
        category,
        { ...category, id: 'other' },
      ]);
      const body = {
        policy_snapshot: 'hashed-token-123',
        consent_categories: 'category',
      };
      expect(await approve(realmId, mockConsentRequest, body)).toEqual([
        'openid',
      ]);
      const previous = useLatestGrant();
      expect(
        await approve(
          realmId,
          { ...mockConsentRequest, scopes: ['profile'] },
          body,
        ),
      ).toEqual([]);
      expect(prisma.userConsent.upsert).toHaveBeenCalledTimes(1);
      expect(Object.keys(previous.declinedCategories)).toEqual(['other']);
      expect(
        await service.consentedScopes(
          userId,
          clientId,
          consent.scopes,
          realmId,
        ),
      ).toEqual(['openid']);
    });

    it.each([{ required: true }, { configurableByUser: false }])(
      'locks overlapping choices on the form and accepts omitted IDs with %j',
      async (flags) => {
        prisma.consentCategory.findMany.mockResolvedValue([
          category,
          { ...category, id: 'locked', key: 'profile', scopes: [], ...flags },
          { ...category, id: 'separate', scopes: ['email'] },
        ]);
        const request = {
          ...mockConsentRequest,
          scopes: ['openid', 'profile', 'email'],
        };
        const { choices, snapshot } = await service.preferences(
          realmId,
          request,
        );
        expect(choices.map((c) => c.required)).toEqual([true, true, false]);
        expect(portalChoices(choices).map((c) => c.removable)).toEqual([
          false,
          false,
          true,
        ]);
        expect(
          await approve(realmId, request, { policy_snapshot: snapshot }),
        ).toEqual(consent.scopes);
        const latest = useLatestGrant();
        expect(latest.policyVersions).toEqual({ category: '1', locked: '1' });
        expect(Object.keys(latest.declinedCategories)).toEqual(['separate']);
        expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      },
    );

    it.each(['device', 'browser'])(
      'ignores a deleted category and drops it on the next %s grant',
      async (source) => {
        await approve(realmId, mockConsentRequest, {
          policy_snapshot: 'hashed-token-123',
        });
        expect(useLatestGrant().declinedCategories.category.scopes).toEqual([
          'profile',
        ]);
        prisma.consentCategory.findMany.mockResolvedValue([]);
        expect(
          await service.authorizationDeclines(realmId, userId, clientId),
        ).toBeUndefined();
        // An implicit default is available again. An explicit missing scope
        // still follows the normal 1.6.1 consent check.
        expect(
          await service.consentedScopes(
            userId,
            clientId,
            ['openid'],
            realmId,
            consent.scopes,
          ),
        ).toEqual(consent.scopes);
        expect(
          await service.consentedScopes(
            userId,
            clientId,
            consent.scopes,
            realmId,
          ),
        ).toBeNull();
        if (source === 'device') {
          await service.grantConsent(realmId, userId, clientId, consent.scopes);
        } else {
          await approve(realmId, mockConsentRequest, {});
        }
        expect(useLatestGrant().declinedCategories).toEqual({});
      },
    );

    it.each(['device', 'browser'])(
      'keeps a disabled refusal across a %s grant and enforces it again when enabled',
      async (source) => {
        await approve(realmId, mockConsentRequest, {
          policy_snapshot: 'hashed-token-123',
        });
        const original = useLatestGrant();
        prisma.consentCategory.findMany.mockImplementation(({ where }) =>
          Promise.resolve(
            where.enabled ? [] : [{ ...category, enabled: false }],
          ),
        );
        const read = () =>
          service.authorizationDeclines(realmId, userId, clientId);
        expect(await read()).toBeUndefined();
        if (source === 'device') {
          await service.grantConsent(realmId, userId, clientId, ['profile']);
          expect(
            prisma.userConsent.upsert.mock.calls.at(-1)![0].update.scopes,
          ).toEqual(['profile']);
        } else {
          await approve(realmId, mockConsentRequest, {});
        }
        expect(useLatestGrant().declinedCategories).toEqual(
          original.declinedCategories,
        );
        expect(await read()).toBeUndefined();
        prisma.consentCategory.findMany.mockResolvedValue([category]);
        expect((await read())?.excluded).toEqual(new Set(['profile']));
      },
    );

    it('prompts once after a declined scope moves to a required category and honors the approval at exchange', async () => {
      const request = { ...mockConsentRequest, scopes: ['openid', 'email'] };
      prisma.consentCategory.findMany.mockResolvedValue([
        { ...category, scopes: ['email'] },
      ]);
      await approve(realmId, request, { policy_snapshot: 'hashed-token-123' });
      useLatestGrant();
      prisma.consentCategory.findMany.mockResolvedValue([
        category,
        { ...category, id: 'required', required: true, scopes: ['email'] },
      ]);
      const resume = () =>
        service.consentedScopes(userId, clientId, request.scopes, realmId);
      expect(await resume()).toBeNull();
      expect(
        (await service.authorizationDeclines(realmId, userId, clientId))
          ?.excluded,
      ).toEqual(new Set(['profile']));
      expect(
        await approve(realmId, request, {
          policy_snapshot: 'hashed-token-123',
        }),
      ).toEqual(request.scopes);
      const metadata = useLatestGrant();
      expect(metadata.declinedCategories.category.scopes).not.toContain(
        'email',
      );
      expect(await resume()).toEqual(request.scopes);
      expect(
        await withoutDeclinedScopes(
          prisma as never,
          realmId,
          userId,
          clientId,
          [...request.scopes, 'profile'],
        ),
      ).toEqual(request.scopes);
    });

    it.each([
      { mapping: ['profile', 'email'], granted: 'profile', refused: 'email' },
      {
        mapping: ['organization'],
        granted: 'organization:acme',
        refused: 'organization:other',
      },
    ])(
      'clears only $granted when the form grants it under another category',
      async ({ mapping, granted, refused }) => {
        const original = { ...category, scopes: mapping };
        const request = {
          ...mockConsentRequest,
          scopes: ['openid', granted, refused],
        };
        prisma.consentCategory.findMany.mockResolvedValue([original]);
        await approve(realmId, request, {
          policy_snapshot: 'hashed-token-123',
        });
        useLatestGrant();
        const other = { ...category, id: 'new', scopes: [granted] };
        prisma.consentCategory.findMany.mockImplementation(({ where }) =>
          Promise.resolve(
            where.enabled ? [other] : [other, { ...original, enabled: false }],
          ),
        );
        const approved = ['openid', granted];
        await approve(
          realmId,
          { ...request, scopes: approved },
          {
            policy_snapshot: 'hashed-token-123',
            consent_categories: 'new',
          },
        );
        useLatestGrant();
        prisma.consentCategory.findMany.mockResolvedValue([original, other]);
        expect(
          await service.consentedScopes(
            userId,
            clientId,
            request.scopes,
            realmId,
          ),
        ).toEqual(approved);
        expect(
          await withoutDeclinedScopes(
            prisma as never,
            realmId,
            userId,
            clientId,
            request.scopes,
          ),
        ).toEqual(approved);
      },
    );

    it('asks once about a newly enabled category matching a scope already granted on the new screen', async () => {
      prisma.consentCategory.findMany.mockResolvedValue([]);
      await approve(realmId, mockConsentRequest, {});
      useLatestGrant();
      prisma.consentCategory.findMany.mockResolvedValue([
        { ...category, policies: [] },
      ]);
      const resume = () =>
        service.consentedScopes(userId, clientId, consent.scopes, realmId);
      expect(await resume()).toBeNull();
      await approve(realmId, mockConsentRequest, {
        policy_snapshot: 'hashed-token-123',
        consent_categories: category.id,
      });
      useLatestGrant();
      expect(await resume()).toEqual(consent.scopes);
    });

    it('only checks policy changes affecting this request, including a reused version label', async () => {
      prisma.userConsentHistory.findMany.mockResolvedValue([
        {
          metadata: {
            policyIds: { category: 'earlier' },
            policyVersions: { category: '1' },
          },
        },
      ]);
      expect(
        await service.consentedScopes(userId, clientId, ['openid'], realmId),
      ).toEqual(['openid']);
      expect(
        await service.consentedScopes(
          userId,
          clientId,
          consent.scopes,
          realmId,
        ),
      ).toBeNull();
      prisma.consentCategory.findMany.mockResolvedValue([
        { ...category, scopes: ['organization'] },
      ]);
      const { choices } = await service.preferences(realmId, {
        ...mockConsentRequest,
        scopes: ['organization:acme'],
      });
      expect(choices[0].scopes).toEqual(['organization:acme']);
    });

    it('keeps the other categories, implicit defaults and original consent date on a 1.6.1 withdrawal', async () => {
      const scopes = ['openid', 'profile', 'email'];
      const contact = {
        ...category,
        id: 'email',
        key: 'email',
        scopes: ['email'],
        policies: [],
      };
      prisma.consentCategory.findMany.mockResolvedValue([category, contact]);
      Object.assign(prisma.userConsent, {
        findFirst: jest
          .fn()
          .mockResolvedValue({ ...consent, id: 'legacy', scopes }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      });
      prisma.userConsentHistory.findMany.mockResolvedValue([
        {
          action: 'granted',
          metadata: { categoryKeys: ['marketing', 'email'] },
        },
      ]);
      expect(
        await service.withdrawCategory(
          realmId,
          userId,
          clientId,
          category.id,
          {},
        ),
      ).toBe('Marketing');
      const metadata = useLatestGrant();
      expect(metadata).not.toHaveProperty('policyVersions');
      expect(metadata).not.toHaveProperty('policyIds');
      expect(metadata.acceptedAt).toBe(consent.updatedAt.toISOString());
      const resume = () =>
        service.consentedScopes(userId, clientId, scopes, realmId, [
          ...scopes,
          'groups',
        ]);
      expect(await resume()).toEqual(['openid', 'email', 'groups']);
      prisma.consentCategory.findMany.mockResolvedValue([
        category,
        { ...contact, policies: category.policies },
      ]);
      expect(await resume()).toBeNull();
    });

    it('cannot withdraw a category twice or record a withdrawal after a concurrent change', async () => {
      const updateMany = jest.fn().mockResolvedValue({ count: 0 });
      Object.assign(prisma.userConsent, {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({ ...consent, scopes: ['openid'] })
          .mockResolvedValueOnce(consent),
        updateMany,
      });
      const withdraw = () =>
        service.withdrawCategory(realmId, userId, clientId, category.id, {});
      expect(await withdraw()).toBe(false);
      expect(updateMany).not.toHaveBeenCalled();
      expect(await withdraw()).toBe(false);
      expect(updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.userConsentHistory.create).not.toHaveBeenCalled();
    });

    it('rejects hidden or locked withdrawals and keeps disabled refusals but drops deleted ones on withdrawal', async () => {
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      Object.assign(prisma.userConsent, {
        findFirst: jest.fn().mockResolvedValue({ ...consent, id: 'row' }),
        updateMany,
      });
      prisma.userConsentHistory.findMany.mockResolvedValue([
        {
          metadata: {
            policyVersions: { category: '1' },
            policyIds: { category: 'version' },
            declinedCategories: {
              earlier: { policyId: null, version: null },
              deleted: { policyId: null, version: null, scopes: ['email'] },
            },
          },
        },
      ]);
      for (const flags of [
        { showInAccountPortal: false },
        { configurableByUser: false },
        { required: true },
      ]) {
        prisma.consentCategory.findMany.mockResolvedValueOnce([
          { ...category, ...flags },
        ]);
        expect(
          await service.withdrawCategory(
            realmId,
            userId,
            clientId,
            category.id,
            {},
          ),
        ).toBe(false);
      }
      expect(updateMany).not.toHaveBeenCalled();
      const earlier = { ...category, id: 'earlier', scopes: ['reports'] };
      prisma.consentCategory.findMany.mockImplementation(({ where }) =>
        Promise.resolve(
          where.enabled ? [category] : [{ ...earlier, enabled: false }],
        ),
      );
      expect(
        await service.withdrawCategory(
          realmId,
          userId,
          clientId,
          category.id,
          {},
        ),
      ).toBe('Marketing');
      expect(updateMany).toHaveBeenCalledWith({
        where: { id: 'row', updatedAt: consent.updatedAt },
        data: { scopes: ['openid'] },
      });
      const updated = useLatestGrant();
      expect(updated.policyVersions).toEqual({});
      expect(updated.policyIds).toEqual({});
      expect(updated.declinedCategories).toEqual({
        earlier: { policyId: null, version: null },
        category: { policyId: 'version', version: '1', scopes: ['profile'] },
      });
      prisma.consentCategory.findMany.mockResolvedValue([category, earlier]);
      expect(
        (await service.authorizationDeclines(realmId, userId, clientId))
          ?.excluded,
      ).toEqual(new Set(['profile', 'reports']));
      expect(
        await service.consentedScopes(
          userId,
          clientId,
          consent.scopes,
          realmId,
        ),
      ).toEqual(['openid']);
    });
  });

  describe('consentedScopes', () => {
    it('should return null when no consent record exists', async () => {
      prisma.userConsent.findUnique.mockResolvedValue(null);

      const result = await service.consentedScopes(
        userId,
        clientId,
        ['openid', 'profile'],
        realmId,
      );

      expect(result).toBeNull();
      expect(prisma.userConsent.findUnique).toHaveBeenCalledWith({
        where: { userId_clientId: { userId, clientId } },
        select: { scopes: true, updatedAt: true },
      });
    });

    it('should return the approved scopes when all requested scopes are covered', async () => {
      prisma.userConsent.findUnique.mockResolvedValue({
        userId,
        clientId,
        scopes: ['openid', 'profile', 'email'],
      });

      const result = await service.consentedScopes(
        userId,
        clientId,
        ['openid', 'profile'],
        realmId,
      );

      expect(result).toEqual(['openid', 'profile']);
    });

    it('should return null when some requested scopes are missing', async () => {
      prisma.userConsent.findUnique.mockResolvedValue({
        userId,
        clientId,
        scopes: ['openid'],
      });

      const result = await service.consentedScopes(
        userId,
        clientId,
        ['openid', 'profile'],
        realmId,
      );

      expect(result).toBeNull();
    });

    it('should return the approved scopes when requested scopes match exactly', async () => {
      prisma.userConsent.findUnique.mockResolvedValue({
        userId,
        clientId,
        scopes: ['openid', 'profile'],
      });

      const result = await service.consentedScopes(
        userId,
        clientId,
        ['openid', 'profile'],
        realmId,
      );

      expect(result).toEqual(['openid', 'profile']);
    });

    it('should return the approved scopes when no scopes are requested', async () => {
      prisma.userConsent.findUnique.mockResolvedValue({
        userId,
        clientId,
        scopes: ['openid'],
      });

      const result = await service.consentedScopes(
        userId,
        clientId,
        [],
        realmId,
      );

      expect(result).toEqual([]);
    });
  });

  // ─── grantConsent ───────────────────────────────────────────

  describe('grantConsent', () => {
    it('should upsert consent with the given scopes', async () => {
      const scopes = ['openid', 'profile'];
      const expected = { userId, clientId, scopes };
      prisma.userConsent.upsert.mockResolvedValue(expected);

      const result = await service.grantConsent(
        realmId,
        userId,
        clientId,
        scopes,
      );

      expect(result).toEqual(expected);
      expect(prisma.userConsent.upsert).toHaveBeenCalledWith({
        where: { userId_clientId: { userId, clientId } },
        create: { userId, clientId, scopes },
        update: { scopes },
      });
    });

    it('should handle empty scopes array', async () => {
      prisma.userConsent.upsert.mockResolvedValue({
        userId,
        clientId,
        scopes: [],
      });

      await service.grantConsent(realmId, userId, clientId, []);

      expect(prisma.userConsent.upsert).toHaveBeenCalledWith({
        where: { userId_clientId: { userId, clientId } },
        create: { userId, clientId, scopes: [] },
        update: { scopes: [] },
      });
    });
  });

  // ─── resolveCategoryKeys + tagging ──────────────────────────

  describe('category tagging', () => {
    it('resolveCategoryKeys queries enabled categories by scope/key fallback', async () => {
      prisma.consentCategory.findMany.mockResolvedValue([
        { key: 'marketing', scopes: ['profile'] },
        { key: 'profile', scopes: [] },
        { key: 'openid', scopes: ['email'] },
      ]);

      const keys = await service.resolveCategoryKeys(realmId, [
        'openid',
        'profile',
      ]);

      expect(keys).toEqual(['marketing', 'profile']);
      expect(prisma.consentCategory.findMany).toHaveBeenCalledWith({
        where: { realmId, enabled: true },
        select: { key: true, scopes: true },
        orderBy: { key: 'asc' },
      });
    });

    it('returns no keys for an empty scope list (no query)', async () => {
      const keys = await service.resolveCategoryKeys(realmId, []);
      expect(keys).toEqual([]);
      expect(prisma.consentCategory.findMany).not.toHaveBeenCalled();
    });

    it('grantConsent tags history with the resolved categoryKeys', async () => {
      prisma.userConsent.findUnique.mockResolvedValue(null);
      prisma.userConsent.upsert.mockResolvedValue({
        userId,
        clientId,
        scopes: ['profile'],
      });
      prisma.consentCategory.findMany.mockResolvedValue([
        { key: 'profile', scopes: [] },
      ]);

      await service.grantConsent(realmId, userId, clientId, ['profile']);

      expect(prisma.userConsentHistory.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'granted',
            metadata: { categoryKeys: ['profile'] },
          }),
        }),
      );
    });

    it('grantConsent records JsonNull metadata when no category matches', async () => {
      prisma.userConsent.findUnique.mockResolvedValue(null);
      prisma.userConsent.upsert.mockResolvedValue({
        userId,
        clientId,
        scopes: ['openid'],
      });
      prisma.consentCategory.findMany.mockResolvedValue([]);

      await service.grantConsent(realmId, userId, clientId, ['openid']);

      const arg = prisma.userConsentHistory.create.mock.calls[0][0];
      expect(arg.data.metadata).toBeDefined();
      expect(arg.data.metadata).not.toEqual(
        expect.objectContaining({ categoryKeys: expect.anything() }),
      );
    });
  });

  // ─── revokeConsent ──────────────────────────────────────────

  describe('revokeConsent', () => {
    it('should deleteMany for the user-client pair', async () => {
      prisma.userConsent.deleteMany.mockResolvedValue({ count: 1 });

      await service.revokeConsent(realmId, userId, clientId);

      expect(prisma.userConsent.deleteMany).toHaveBeenCalledWith({
        where: { userId, clientId },
      });
    });

    it('should succeed even when no consent exists', async () => {
      prisma.userConsent.deleteMany.mockResolvedValue({ count: 0 });

      await expect(
        service.revokeConsent(realmId, userId, clientId),
      ).resolves.toBeUndefined();
    });
  });

  // ─── storeConsentRequest ────────────────────────────────────

  describe('storeConsentRequest', () => {
    it('should create a pending action and return the raw token', async () => {
      prisma.pendingAction.create.mockResolvedValue({});

      const result = await service.storeConsentRequest(mockConsentRequest);

      expect(result).toBe('raw-token-123');
      expect(crypto.generateSecret).toHaveBeenCalledWith(16);
      expect(crypto.sha256).toHaveBeenCalledWith('raw-token-123');
      expect(prisma.pendingAction.create).toHaveBeenCalledWith({
        data: {
          tokenHash: 'hashed-token-123',
          type: 'consent_request',
          data: mockConsentRequest,
          expiresAt: expect.any(Date),
        },
      });
    });

    it('should set expiry to approximately 10 minutes in the future', async () => {
      prisma.pendingAction.create.mockResolvedValue({});

      await service.storeConsentRequest(mockConsentRequest);

      const createCall = prisma.pendingAction.create.mock.calls[0][0];
      const expiresAt = createCall.data.expiresAt as Date;
      const expectedExpiry = Date.now() + 10 * 60 * 1000;
      expect(Math.abs(expiresAt.getTime() - expectedExpiry)).toBeLessThan(1000);
    });
  });

  // ─── getConsentRequest ──────────────────────────────────────

  describe('getConsentRequest', () => {
    it('should return undefined when no pending action is found', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue(null);

      const result = await service.getConsentRequest(
        'some-token',
        mockConsentRequest.realmName,
        mockConsentRequest.userId,
      );

      expect(result).toBeUndefined();
      expect(crypto.sha256).toHaveBeenCalledWith('some-token');
      expect(prisma.pendingAction.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: 'hashed-token-123' },
      });
    });

    it('should return undefined when action type is not consent_request', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue({
        id: 'action-1',
        tokenHash: 'hashed-token-123',
        type: 'password_reset',
        data: mockConsentRequest,
        expiresAt: new Date(Date.now() + 60_000),
      });

      const result = await service.getConsentRequest(
        'some-token',
        mockConsentRequest.realmName,
        mockConsentRequest.userId,
      );

      expect(result).toBeUndefined();
      expect(prisma.pendingAction.delete).not.toHaveBeenCalled();
    });

    it('ignores expired requests when rendering', async () => {
      const expiredDate = new Date(Date.now() - 60_000);
      prisma.pendingAction.findUnique.mockResolvedValue({
        id: 'action-1',
        tokenHash: 'hashed-token-123',
        type: 'consent_request',
        data: mockConsentRequest,
        expiresAt: expiredDate,
      });
      prisma.pendingAction.delete.mockResolvedValue({});

      const result = await service.getConsentRequest(
        'some-token',
        mockConsentRequest.realmName,
        mockConsentRequest.userId,
      );

      expect(result).toBeUndefined();
      expect(prisma.pendingAction.deleteMany).not.toHaveBeenCalled();
    });

    it('returns the same request on repeated reads without writing', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue({
        id: 'action-1',
        type: 'consent_request',
        data: mockConsentRequest,
        expiresAt: new Date(Date.now() + 60_000),
      });
      for (let i = 0; i < 2; i++) {
        await expect(
          service.getConsentRequest(
            'token',
            mockConsentRequest.realmName,
            mockConsentRequest.userId,
          ),
        ).resolves.toEqual(mockConsentRequest);
      }
      expect(prisma.pendingAction.delete).not.toHaveBeenCalled();
      expect(prisma.pendingAction.deleteMany).not.toHaveBeenCalled();
    });

    it('rejects a different user on read or decision without consuming the request', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue({
        id: 'action-42',
        type: 'consent_request',
        data: mockConsentRequest,
        expiresAt: new Date(Date.now() + 60_000),
      });
      for (const consume of [false, true]) {
        await expect(
          service.getConsentRequest(
            'token',
            mockConsentRequest.realmName,
            'different-user',
            consume,
          ),
        ).resolves.toBeUndefined();
      }
      expect(prisma.pendingAction.deleteMany).not.toHaveBeenCalled();
    });

    it('returns the request only to the decision that deletes it', async () => {
      prisma.pendingAction.findUnique.mockResolvedValue({
        id: 'action-42',
        type: 'consent_request',
        data: mockConsentRequest,
        expiresAt: new Date(Date.now() + 60_000),
      });
      prisma.pendingAction.deleteMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });

      const decide = () =>
        service.getConsentRequest(
          'token',
          mockConsentRequest.realmName,
          mockConsentRequest.userId,
          true,
        );
      await expect(Promise.all([decide(), decide()])).resolves.toEqual([
        mockConsentRequest,
        undefined,
      ]);
      expect(prisma.pendingAction.deleteMany).toHaveBeenCalledWith({
        where: {
          id: 'action-42',
          type: 'consent_request',
          expiresAt: { gt: expect.any(Date) },
        },
      });
    });
  });

  // ─── cleanupExpiredConsentRequests ──────────────────────────

  describe('cleanupExpiredConsentRequests', () => {
    it('should delete expired consent_request actions', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 3 });

      await service.cleanupExpiredConsentRequests();

      expect(prisma.pendingAction.deleteMany).toHaveBeenCalledWith({
        where: {
          type: 'consent_request',
          expiresAt: { lt: expect.any(Date) },
        },
      });
    });

    it('should handle zero expired records gracefully', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 0 });

      await expect(
        service.cleanupExpiredConsentRequests(),
      ).resolves.toBeUndefined();
    });

    it('should use current time as the expiry threshold', async () => {
      prisma.pendingAction.deleteMany.mockResolvedValue({ count: 0 });

      const before = Date.now();
      await service.cleanupExpiredConsentRequests();
      const after = Date.now();

      const deleteCall = prisma.pendingAction.deleteMany.mock.calls[0][0];
      const threshold = deleteCall.where.expiresAt.lt as Date;
      expect(threshold.getTime()).toBeGreaterThanOrEqual(before);
      expect(threshold.getTime()).toBeLessThanOrEqual(after);
    });
  });
});
