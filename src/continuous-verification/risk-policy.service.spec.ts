import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Realm } from '@prisma/client';
import { RiskPolicyService } from './risk-policy.service.js';

const realm = { id: 'realm-1', name: 'acme' } as Realm;
const CACHE_KEY = 'risk-policies:realm-1';

describe('RiskPolicyService', () => {
  let service: RiskPolicyService;
  let prisma: any;
  const assessment = { previewSignals: jest.fn() };
  const conditions = { signal: 'network_context' } as const;
  let cache: {
    getCachedRealmConfig: jest.Mock;
    cacheRealmConfig: jest.Mock;
    invalidateRealmCache: jest.Mock;
  };

  const existingPolicy = {
    id: 'p-1',
    realmId: 'realm-1',
    name: 'tor',
    conditions,
  };

  beforeEach(() => {
    assessment.previewSignals.mockReset();
    prisma = {
      session: { findFirst: jest.fn() },
      sessionRiskProfile: {
        findFirst: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
      },
      continuousRiskEvent: { create: jest.fn() },
      continuousRiskPolicy: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest
          .fn()
          .mockImplementation(({ data }) =>
            Promise.resolve({ id: 'p-new', ...data }),
          ),
        update: jest
          .fn()
          .mockImplementation(({ where, data }) =>
            Promise.resolve({ ...existingPolicy, id: where.id, ...data }),
          ),
        delete: jest.fn().mockResolvedValue({}),
      },
    };
    cache = {
      getCachedRealmConfig: jest.fn().mockResolvedValue(null),
      cacheRealmConfig: jest.fn().mockResolvedValue(undefined),
      invalidateRealmCache: jest.fn().mockResolvedValue(undefined),
    };
    service = new RiskPolicyService(prisma, cache as any, assessment as any);
  });

  describe('createPolicy', () => {
    it('creates a realm-wide policy with defaults and invalidates the cache', async () => {
      const policy = await service.createPolicy(realm, {
        name: 'tor',
        conditions,
      });

      expect(prisma.continuousRiskPolicy.findFirst).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', clientId: null, name: 'tor' },
      });
      expect(prisma.continuousRiskPolicy.create).toHaveBeenCalledWith({
        data: {
          realmId: 'realm-1',
          clientId: null,
          name: 'tor',
          description: undefined,
          enabled: true,
          priority: 0,
          conditions,
          action: 'NO_ACTION',
          actionData: undefined,
          riskScoreContribution: 0,
          cooldownSeconds: 300,
        },
      });
      expect(policy.id).toBe('p-new');
      expect(cache.invalidateRealmCache).toHaveBeenCalledWith(CACHE_KEY);
    });

    it('keeps explicit values, including enabled=false and priority 0', async () => {
      await service.createPolicy(realm, {
        name: 'strict',
        clientId: 'client-1',
        description: 'd',
        enabled: false,
        priority: 9,
        conditions: { any: [conditions] },
        action: 'TERMINATE',
        actionData: { notify: true },
        riskScoreContribution: 40,
        cooldownSeconds: 0,
      });

      expect(prisma.continuousRiskPolicy.findFirst).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', clientId: 'client-1', name: 'strict' },
      });
      expect(prisma.continuousRiskPolicy.create.mock.calls[0][0].data).toEqual(
        expect.objectContaining({
          clientId: 'client-1',
          enabled: false,
          priority: 9,
          action: 'TERMINATE',
          actionData: { notify: true },
          riskScoreContribution: 40,
          cooldownSeconds: 0,
        }),
      );
    });

    it('rejects a duplicate name with Conflict and writes nothing', async () => {
      prisma.continuousRiskPolicy.findFirst.mockResolvedValue(existingPolicy);

      await expect(
        service.createPolicy(realm, { name: 'tor', conditions }),
      ).rejects.toThrow(
        new ConflictException(
          "Continuous risk policy 'tor' already exists in this realm",
        ),
      );
      expect(prisma.continuousRiskPolicy.create).not.toHaveBeenCalled();
      expect(cache.invalidateRealmCache).not.toHaveBeenCalled();
    });
  });

  describe('validation', () => {
    it.each([
      {},
      null,
      { all: [] },
      { signal: 'missing' },
      { any: [conditions, {}] },
    ])(
      'rejects %j on create and update with a field message and no writes',
      async (invalid) => {
        prisma.continuousRiskPolicy.findFirst.mockResolvedValue(existingPolicy);
        const dto = { name: 'tor', conditions: invalid as any };
        for (const result of [
          service.createPolicy(realm, dto),
          service.updatePolicy(realm, 'p-1', dto),
        ]) {
          await expect(result).rejects.toMatchObject({
            status: 400,
            message: expect.stringMatching(/^conditions/),
          });
        }
        expect(prisma.continuousRiskPolicy.create).not.toHaveBeenCalled();
        expect(prisma.continuousRiskPolicy.update).not.toHaveBeenCalled();
        expect(cache.invalidateRealmCache).not.toHaveBeenCalled();
      },
    );

    it('requires repair before editing or enabling a legacy row but permits disabling it', async () => {
      prisma.continuousRiskPolicy.findFirst.mockResolvedValue({
        ...existingPolicy,
        conditions: {},
      });
      await expect(
        service.createPolicy(realm, { name: 'x' } as any),
      ).rejects.toThrow('conditions');
      await expect(
        service.updatePolicy(realm, 'p-1', { priority: 1 }),
      ).rejects.toThrow('conditions');
      await expect(service.togglePolicy(realm, 'p-1', true)).rejects.toThrow(
        'conditions',
      );
      await expect(service.reorderPolicy(realm, 'p-1', 1)).rejects.toThrow(
        'conditions',
      );
      await service.togglePolicy(realm, 'p-1', false);
      await service.updatePolicy(realm, 'p-1', { conditions });
      expect(prisma.continuousRiskPolicy.update).toHaveBeenLastCalledWith({
        where: { id: 'p-1' },
        data: expect.objectContaining({ conditions }),
      });
    });

    it.each([
      { action: 'EMAIL' },
      { cooldownSeconds: -1 },
      { riskScoreContribution: 0.5 },
      { riskScoreContribution: 101 },
      { riskScoreContribution: -1 },
      { enabled: 'false' },
      { name: ' ' },
      { clientId: '' },
      { priority: 2147483648 },
      { description: {} },
      { actionData: [] },
      { actionData: 'anything' },
    ])('rejects invalid policy values %j', async (fields) => {
      await expect(
        service.createPolicy(realm, {
          name: 'test',
          conditions,
          ...fields,
        } as any),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('testPolicy', () => {
    it('runs a draft without looking up or changing any policy or session', async () => {
      const result = await service.testPolicy(realm, {
        conditions: { any: [conditions, { signal: 'device_posture' }] },
        signals: ['network_context'],
      });
      expect(result).toEqual({
        matched: true,
        inScope: true,
        tree: {
          operator: 'any',
          matched: true,
          children: [
            { ...conditions, matched: true },
            { signal: 'device_posture', matched: false },
          ],
        },
      });
      expect(prisma.session.findFirst).not.toHaveBeenCalled();
      expect(prisma.continuousRiskPolicy.findFirst).not.toHaveBeenCalled();
      expect(assessment.previewSignals).not.toHaveBeenCalled();
    });

    it.each([
      ['app', true],
      ['other', false],
    ])(
      'checks enrolled client %s and realm for a saved policy',
      async (clientId, inScope) => {
        prisma.continuousRiskPolicy.findFirst.mockResolvedValue({
          ...existingPolicy,
          clientId,
        });
        prisma.session.findFirst.mockResolvedValue({
          userId: 'u',
          clientId: null,
        });
        prisma.sessionRiskProfile.findFirst.mockResolvedValue({
          clientId: 'app',
        });
        assessment.previewSignals.mockResolvedValue([
          { name: 'network_context', triggered: true },
        ]);
        const result = await service.testPolicy(realm, {
          policyId: 'p-1',
          sessionId: 's',
        });
        expect(prisma.session.findFirst.mock.calls[0][0].where).toEqual({
          id: 's',
          user: { realmId: realm.id },
        });
        expect(
          prisma.continuousRiskPolicy.findFirst.mock.calls[0][0].where,
        ).toEqual({ id: 'p-1', realmId: realm.id });
        expect(result).toEqual({
          inScope,
          matched: inScope,
          tree: { ...conditions, matched: true },
        });
        expect(prisma.sessionRiskProfile.update).not.toHaveBeenCalled();
        expect(prisma.sessionRiskProfile.create).not.toHaveBeenCalled();
        expect(prisma.continuousRiskEvent.create).not.toHaveBeenCalled();
        expect(prisma.continuousRiskPolicy.update).not.toHaveBeenCalled();
      },
    );

    it('keeps invalid saved JSON inert', async () => {
      prisma.continuousRiskPolicy.findFirst.mockResolvedValue({
        conditions: {},
      });
      await expect(
        service.testPolicy(realm, { policyId: 'old', signals: [] }),
      ).resolves.toMatchObject({ matched: false, tree: null });
    });

    it('does not read signals of sessions or policies outside the realm', async () => {
      await expect(
        service.testPolicy(realm, { conditions, sessionId: 'foreign' }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.testPolicy(realm, { policyId: 'foreign', signals: [] }),
      ).rejects.toThrow(NotFoundException);
      expect(assessment.previewSignals).not.toHaveBeenCalled();
    });

    it.each([
      {},
      { policyId: 'p', conditions, signals: [] },
      { conditions },
      { conditions, signals: [], sessionId: 's' },
      { conditions: {}, signals: [] },
      { policyId: 'p', clientId: 'override', signals: [] },
      { conditions, signals: ['unknown'] },
      { conditions, signals: ['network_context', 'network_context'] },
      { conditions, signals: null },
      { conditions, clientId: 1, signals: [] },
      { conditions, sessionId: '' },
    ])('rejects ambiguous or invalid input %j', async (dto) => {
      await expect(service.testPolicy(realm, dto as any)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('findAllPolicies', () => {
    it('lists the realm policies by priority, then age', async () => {
      const rows = [
        existingPolicy,
        { ...existingPolicy, id: 'legacy', conditions: {} },
      ];
      prisma.continuousRiskPolicy.findMany.mockResolvedValue(rows);

      await expect(service.findAllPolicies(realm)).resolves.toEqual([
        { ...rows[0], neverMatches: false },
        { ...rows[1], neverMatches: true },
      ]);
      expect(prisma.continuousRiskPolicy.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
      });
    });
  });

  describe('findPolicyById', () => {
    it('returns the policy of the realm', async () => {
      prisma.continuousRiskPolicy.findFirst.mockResolvedValue(existingPolicy);
      await expect(service.findPolicyById(realm, 'p-1')).resolves.toBe(
        existingPolicy,
      );
      expect(prisma.continuousRiskPolicy.findFirst).toHaveBeenCalledWith({
        where: { id: 'p-1', realmId: 'realm-1' },
      });
    });

    it('throws NotFound for a policy of another realm', async () => {
      await expect(service.findPolicyById(realm, 'p-x')).rejects.toThrow(
        new NotFoundException("Continuous risk policy 'p-x' not found"),
      );
    });
  });

  describe('mutations of a missing policy', () => {
    it.each([
      [
        'updatePolicy',
        (s: RiskPolicyService) => s.updatePolicy(realm, 'p-x', {}),
      ],
      ['deletePolicy', (s: RiskPolicyService) => s.deletePolicy(realm, 'p-x')],
      [
        'togglePolicy',
        (s: RiskPolicyService) => s.togglePolicy(realm, 'p-x', true),
      ],
      [
        'reorderPolicy',
        (s: RiskPolicyService) => s.reorderPolicy(realm, 'p-x', 3),
      ],
    ])('%s throws NotFound and writes nothing', async (_, call) => {
      await expect(call(service)).rejects.toThrow(NotFoundException);
      expect(prisma.continuousRiskPolicy.update).not.toHaveBeenCalled();
      expect(prisma.continuousRiskPolicy.delete).not.toHaveBeenCalled();
      expect(cache.invalidateRealmCache).not.toHaveBeenCalled();
    });
  });

  describe('with an existing policy', () => {
    beforeEach(() => {
      prisma.continuousRiskPolicy.findFirst.mockResolvedValue(existingPolicy);
    });

    it('updatePolicy writes the given fields and invalidates the cache', async () => {
      prisma.continuousRiskPolicy.findFirst
        .mockResolvedValueOnce(existingPolicy) // the policy itself
        .mockResolvedValueOnce(null); // the new name is free
      const result = await service.updatePolicy(realm, 'p-1', {
        name: 'renamed',
        clientId: null,
        actionData: null,
        priority: 2,
      });

      expect(prisma.continuousRiskPolicy.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: {
          name: 'renamed',
          description: undefined,
          enabled: undefined,
          priority: 2,
          clientId: null,
          conditions: undefined,
          action: undefined,
          actionData: Prisma.DbNull,
          riskScoreContribution: undefined,
          cooldownSeconds: undefined,
        },
      });
      expect(prisma.continuousRiskPolicy.findFirst).toHaveBeenLastCalledWith({
        where: {
          realmId: 'realm-1',
          clientId: null,
          name: 'renamed',
          NOT: { id: 'p-1' },
        },
      });
      expect(result.name).toBe('renamed');
      expect(cache.invalidateRealmCache).toHaveBeenCalledWith(CACHE_KEY);
    });

    it('updatePolicy skips the name check when neither name nor client changes', async () => {
      await service.updatePolicy(realm, 'p-1', { priority: 3 });
      expect(prisma.continuousRiskPolicy.findFirst).toHaveBeenCalledTimes(1);
    });

    it('updatePolicy rejects renaming onto an existing name with Conflict', async () => {
      prisma.continuousRiskPolicy.findFirst
        .mockResolvedValueOnce(existingPolicy) // the policy itself
        .mockResolvedValueOnce({ id: 'p-2', name: 'other' }); // name taken

      await expect(
        service.updatePolicy(realm, 'p-1', { name: 'other' }),
      ).rejects.toThrow(ConflictException);
    });

    it('deletePolicy deletes by id and invalidates the cache', async () => {
      await expect(service.deletePolicy(realm, 'p-1')).resolves.toBeUndefined();
      expect(prisma.continuousRiskPolicy.delete).toHaveBeenCalledWith({
        where: { id: 'p-1' },
      });
      expect(cache.invalidateRealmCache).toHaveBeenCalledWith(CACHE_KEY);
    });

    it.each([true, false])('togglePolicy sets enabled=%s', async (enabled) => {
      const result = await service.togglePolicy(realm, 'p-1', enabled);
      expect(prisma.continuousRiskPolicy.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: { enabled },
      });
      expect(result.enabled).toBe(enabled);
      expect(cache.invalidateRealmCache).toHaveBeenCalledWith(CACHE_KEY);
    });

    it('also checks types on the individual toggle and reorder routes', async () => {
      await expect(
        service.togglePolicy(realm, 'p-1', 'true' as any),
      ).rejects.toThrow('enabled');
      await expect(
        service.reorderPolicy(realm, 'p-1', undefined as any),
      ).rejects.toThrow('priority');
      await expect(service.reorderPolicy(realm, 'p-1', 0.1)).rejects.toThrow(
        'priority',
      );
      expect(prisma.continuousRiskPolicy.update).not.toHaveBeenCalled();
    });

    it('reorderPolicy sets the new priority', async () => {
      const result = await service.reorderPolicy(realm, 'p-1', -5);
      expect(prisma.continuousRiskPolicy.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: { priority: -5 },
      });
      expect(result.priority).toBe(-5);
      expect(cache.invalidateRealmCache).toHaveBeenCalledWith(CACHE_KEY);
    });
  });

  // getCachedPolicies is private and currently unused; covered here so the
  // cache key it reads matches the one the mutations invalidate.
  describe('getCachedPolicies (private)', () => {
    const getCached = (realmId: string) =>
      (service as any).getCachedPolicies(realmId) as Promise<unknown[]>;

    it('returns the cached list without querying the DB', async () => {
      const cached = [existingPolicy];
      cache.getCachedRealmConfig.mockResolvedValue(cached);

      await expect(getCached('realm-1')).resolves.toBe(cached);
      expect(cache.getCachedRealmConfig).toHaveBeenCalledWith(CACHE_KEY);
      expect(prisma.continuousRiskPolicy.findMany).not.toHaveBeenCalled();
    });

    it('loads and caches the list for 60 s on a miss', async () => {
      const rows = [existingPolicy];
      prisma.continuousRiskPolicy.findMany.mockResolvedValue(rows);

      await expect(getCached('realm-1')).resolves.toBe(rows);
      expect(prisma.continuousRiskPolicy.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
      });
      expect(cache.cacheRealmConfig).toHaveBeenCalledWith(CACHE_KEY, rows, 60);
    });
  });
});
