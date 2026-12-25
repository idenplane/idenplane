import { ConsentService, type ConsentRequest } from './consent.service.js';
import { portalChoices, withoutDeclinedScopes } from './consent-preferences.js';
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
    oauthParams: { redirect_uri: 'https://app.example.com/callback' },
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

    it('records a refusal of the entire previous grant once, without issuing a code or forgetting the refusal', async () => {
      const request = { ...mockConsentRequest, scopes: ['profile'] };
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      Object.assign(prisma.userConsent, { updateMany });
      const refuse = () =>
        approve(realmId, request, {
          policy_snapshot: 'hashed-token-123',
        });
      prisma.userConsent.findUnique.mockResolvedValueOnce(null);
      expect(await refuse()).toEqual([]);
      expect(prisma.userConsentHistory.create).not.toHaveBeenCalled();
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
        { key: 'marketing' },
        { key: 'profile' },
      ]);

      const keys = await service.resolveCategoryKeys(realmId, [
        'openid',
        'profile',
      ]);

      expect(keys).toEqual(['marketing', 'profile']);
      expect(prisma.consentCategory.findMany).toHaveBeenCalledWith({
        where: {
          realmId,
          enabled: true,
          OR: [
            { scopes: { hasSome: ['openid', 'profile'] } },
            {
              AND: [
                { scopes: { isEmpty: true } },
                { key: { in: ['openid', 'profile'] } },
              ],
            },
          ],
        },
        select: { key: true },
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
      prisma.consentCategory.findMany.mockResolvedValue([{ key: 'profile' }]);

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
