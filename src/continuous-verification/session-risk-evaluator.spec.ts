import { BehavioralBiometricsService } from './behavioral-biometrics.service.js';
import { ContinuousRiskAssessmentService } from './continuous-risk.service.js';
import { ContinuousVerificationScheduler } from './continuous-verification.scheduler.js';
import { DevicePostureService } from './device-posture.service.js';
import { NetworkContextService } from './network-context.service.js';
import {
  SessionEvaluationJob,
  SessionRiskEvaluator,
} from './session-risk-evaluator.js';

const NOW = new Date('2026-01-15T12:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;

const LAST_IP = '198.51.100.1';
const CURRENT_IP = '203.0.113.9';

describe('SessionRiskEvaluator', () => {
  let evaluator: SessionRiskEvaluator;
  let assessment: ContinuousRiskAssessmentService;
  let prisma: any;
  let networkContextService: { captureNetworkContext: jest.Mock };
  let travelService: { lookupCoords: jest.Mock };

  const existingProfile = {
    id: 'prof-1',
    sessionId: 'sess-1',
    clientId: null,
    riskScore: 12,
    riskLevel: 'LOW',
    trustScore: 80,
    lastEvaluatedAt: new Date(NOW.getTime() - 2 * HOUR_MS),
    createdAt: new Date(NOW.getTime() - 24 * HOUR_MS),
  };

  const cleanNetwork = {
    ipAddress: CURRENT_IP,
    isVpn: false,
    isProxy: false,
    isTor: false,
    ipReputation: 'GOOD',
  };

  const job = (
    overrides: Partial<SessionEvaluationJob> = {},
  ): SessionEvaluationJob => ({
    sessionId: 'sess-1',
    userId: 'user-1',
    realmId: 'realm-1',
    trigger: 'MANUAL',
    ...overrides,
  });

  const updateData = () =>
    prisma.sessionRiskProfile.update.mock.calls[0][0].data;
  const eventData = () =>
    prisma.continuousRiskEvent.create.mock.calls[0][0].data;

  /** Configures a last-known login 1h ago and a current location `latDeg` north of it. */
  const setupTravel = (latDeg: number, lastLoginAgoMs = HOUR_MS) => {
    prisma.loginRiskAssessment.findFirst.mockResolvedValue({
      ipAddress: LAST_IP,
      createdAt: new Date(NOW.getTime() - lastLoginAgoMs),
    });
    travelService.lookupCoords.mockImplementation(async (ip: string) =>
      ip === LAST_IP ? { lat: 0, lon: 0 } : { lat: latDeg, lon: 0 },
    );
  };

  beforeEach(() => {
    jest.useFakeTimers({
      now: NOW,
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
    });

    prisma = {
      session: { findUnique: jest.fn() },
      sessionRiskProfile: {
        findUnique: jest.fn().mockResolvedValue(existingProfile),
        create: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
      realm: { findUnique: jest.fn().mockResolvedValue(null) },
      devicePostureRecord: { findFirst: jest.fn().mockResolvedValue(null) },
      loginRiskAssessment: { findFirst: jest.fn().mockResolvedValue(null) },
      continuousRiskEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    prisma.behavioralBiometricProfile = {
      findUnique: jest.fn().mockResolvedValue(null),
    };
    prisma.behavioralSample = { findMany: jest.fn().mockResolvedValue([]) };
    prisma.continuousRiskPolicy = { findMany: jest.fn().mockResolvedValue([]) };
    prisma.networkContextRecord = {
      findFirst: jest.fn().mockResolvedValue(null),
    };
    const network = new NetworkContextService(prisma);
    networkContextService = {
      captureNetworkContext: jest.fn().mockResolvedValue(cleanNetwork),
    };
    network.captureNetworkContext = networkContextService.captureNetworkContext;
    travelService = { lookupCoords: jest.fn().mockResolvedValue(null) };
    assessment = new ContinuousRiskAssessmentService(
      prisma,
      network,
      new BehavioralBiometricsService(prisma),
      travelService as any,
      new DevicePostureService(prisma),
    );
    evaluator = new SessionRiskEvaluator(prisma, assessment);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each(['SCHEDULED', 'MANUAL'] as const)(
    'uses the same client, nested conditions, actions and audit trail for %s',
    async (trigger) => {
      const profile = {
        ...existingProfile,
        realmId: 'realm-1',
        clientId: 'app',
      };
      prisma.sessionRiskProfile.findUnique.mockResolvedValue(profile);
      prisma.sessionRiskProfile.findMany = jest
        .fn()
        .mockResolvedValue([profile]);
      prisma.session.findUnique.mockResolvedValue({
        id: 'sess-1',
        userId: 'user-1',
        clientId: null,
        ipAddress: CURRENT_IP,
        realmId: '',
        user: { realmId: 'realm-1' },
      });
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        jailbroken: true,
      });
      networkContextService.captureNetworkContext.mockResolvedValue({
        ...cleanNetwork,
        isProxy: true,
      });
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        {
          id: 'p',
          name: 'risk',
          cooldownSeconds: 60,
          conditions: {
            all: [
              { signal: 'device_posture' },
              { any: [{ signal: 'network_context' }] },
            ],
          },
          action: 'TERMINATE',
          riskScoreContribution: 2,
        },
        {
          id: 'cooling',
          name: 'cooling',
          cooldownSeconds: 10000,
          conditions: { signal: 'device_posture' },
          action: 'STEP_UP',
          riskScoreContribution: 100,
        },
      ]);
      if (trigger === 'SCHEDULED') {
        const scheduler = new ContinuousVerificationScheduler(
          prisma,
          assessment,
          {} as any,
          {} as any,
          { isLeader: () => true } as any,
        );
        await scheduler.evaluateActiveSessions();
      } else {
        const result = await evaluator.evaluateSessionNow(
          'sess-1',
          'manual',
          trigger,
        );
        expect(result).toMatchObject({
          deviceCompliance: false,
          networkRisk: true,
          behavioralAnomaly: false,
          action: 'TERMINATE',
          evaluatedAt: NOW,
          nextEvaluationAt: updateData().nextEvaluationAt,
        });
      }
      expect(prisma.continuousRiskPolicy.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          enabled: true,
          OR: [{ clientId: 'app' }, { clientId: null }],
        },
        orderBy: { priority: 'desc' },
      });
      expect(updateData().terminateSession).toBe(true);
      expect(eventData()).toMatchObject({
        evaluationType: trigger,
        clientId: 'app',
        action: 'TERMINATE_SESSION',
        riskScoreAfter: 32,
        policyEvaluations: [
          { policyId: 'p', fired: true, riskScoreContribution: 2 },
          { policyId: 'cooling', fired: false, riskScoreContribution: 0 },
        ],
      });
    },
  );

  it('runs a manual assessment without network data and persists the full signal list', async () => {
    const result = await evaluator.evaluateSession(job());
    expect(result).toMatchObject({
      action: 'MONITOR',
      riskScore: 0,
      trustScore: 74,
      deviceCompliance: true,
      networkRisk: false,
      behavioralAnomaly: false,
    });
    expect(eventData()).toMatchObject({
      evaluationType: 'MANUAL',
      action: 'NO_ACTION',
      signals: result.signals,
      policyEvaluations: [],
    });
    expect(networkContextService.captureNetworkContext).not.toHaveBeenCalled();
    expect(travelService.lookupCoords).not.toHaveBeenCalled();
  });

  describe('impossible travel signal', () => {
    it('flags > 500 km/h travel with score 40 and the distance in the reason', async () => {
      // 10° of latitude ≈ 1112 km in 1h
      setupTravel(10);

      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );

      expect(prisma.loginRiskAssessment.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          userId: 'user-1',
          action: { not: 'BLOCK' },
        },
        orderBy: { createdAt: 'desc' },
        select: { ipAddress: true, createdAt: true },
      });
      expect(result.signals).toContainEqual({
        name: 'impossible_travel',
        score: 40,
        weight: 2,
        reason: 'Impossible travel detected: 1112 km at abnormal speed',
        triggered: true,
      });
      expect(result.riskScore).toBe(40);
      expect(result.action).toBe('ALERT');
    });

    it('does not flag plausible travel speed', async () => {
      // 4° ≈ 445 km in 1h → 445 km/h
      setupTravel(4);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.signals.map((s) => s.name)).not.toContain(
        'impossible_travel',
      );
    });

    it('does not flag the same distance over a longer period', async () => {
      setupTravel(10, 3 * HOUR_MS); // ~371 km/h
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.riskScore).toBe(0);
    });

    it('skips the check when there is no previous login', async () => {
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(travelService.lookupCoords).not.toHaveBeenCalled();
      expect(result.riskScore).toBe(0);
    });

    it('skips the check when the previous login has no IP', async () => {
      prisma.loginRiskAssessment.findFirst.mockResolvedValue({
        ipAddress: null,
        createdAt: NOW,
      });
      await evaluator.evaluateSession(job({ ipAddress: CURRENT_IP }));
      expect(travelService.lookupCoords).not.toHaveBeenCalled();
    });

    it('skips the check when the previous IP cannot be geolocated', async () => {
      setupTravel(10);
      travelService.lookupCoords.mockImplementation(async (ip: string) =>
        ip === CURRENT_IP ? { lat: 10, lon: 0 } : null,
      );
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(travelService.lookupCoords).toHaveBeenCalledWith(LAST_IP);
      expect(result.riskScore).toBe(0);
    });

    it('skips the check when the current IP cannot be geolocated', async () => {
      setupTravel(10);
      travelService.lookupCoords.mockImplementation(async (ip: string) =>
        ip === LAST_IP ? { lat: 0, lon: 0 } : null,
      );
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(travelService.lookupCoords).toHaveBeenCalledWith(CURRENT_IP);
      expect(result.riskScore).toBe(0);
    });

    it('flags a large jump with zero elapsed time', async () => {
      setupTravel(10, 0);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.signals.map((s) => s.name)).toContain('impossible_travel');
    });
  });

  describe('evaluateSessionsBatch', () => {
    const session = (id: string) => ({
      id,
      userId: `user-${id}`,
      realmId: 'realm-1',
      clientId: 'client-1',
      ipAddress: null,
      userAgent: 'UA',
    });

    it('evaluates every found session with the given trigger and reason', async () => {
      prisma.session.findUnique.mockImplementation(async ({ where }: any) =>
        session(where.id),
      );

      const stats = await evaluator.evaluateSessionsBatch(
        ['a', 'b'],
        'EVENT',
        'bulk',
      );

      expect(stats).toEqual({ total: 2, evaluated: 2, errors: 0 });
      expect(prisma.session.findUnique).toHaveBeenCalledWith({
        where: { id: 'a' },
        select: {
          id: true,
          userId: true,
          realmId: true,
          clientId: true,
          ipAddress: true,
          userAgent: true,
          user: { select: { realmId: true } },
        },
      });
      expect(prisma.continuousRiskEvent.create).toHaveBeenCalledTimes(2);
      expect(eventData()).toMatchObject({
        sessionId: 'a',
        userId: 'user-a',
        clientId: 'client-1',
        evaluationType: 'EVENT_DRIVEN',
        triggerReason: 'bulk',
      });
    });

    it('defaults the trigger to SCHEDULED', async () => {
      prisma.session.findUnique.mockResolvedValue(session('a'));
      await evaluator.evaluateSessionsBatch(['a']);
      expect(eventData()).toMatchObject({
        evaluationType: 'SCHEDULED',
        triggerReason: null,
      });
    });

    it('skips missing sessions without counting them as errors', async () => {
      prisma.session.findUnique.mockResolvedValue(null);
      const stats = await evaluator.evaluateSessionsBatch(['gone']);
      expect(stats).toEqual({ total: 1, evaluated: 0, errors: 0 });
      expect(prisma.sessionRiskProfile.update).not.toHaveBeenCalled();
    });

    it('counts failures and continues with the remaining sessions', async () => {
      prisma.session.findUnique.mockImplementation(async ({ where }: any) =>
        session(where.id),
      );
      prisma.sessionRiskProfile.update
        .mockRejectedValueOnce(new Error('db down'))
        .mockResolvedValue({});
      prisma.session.findUnique.mockImplementationOnce(async () => {
        throw 'string failure';
      });

      const stats = await evaluator.evaluateSessionsBatch(['x', 'y', 'z']);

      // x: findUnique throws a non-Error; y: update rejects; z: ok
      expect(stats).toEqual({ total: 3, evaluated: 1, errors: 2 });
    });

    it('returns zero counts for an empty batch', async () => {
      expect(await evaluator.evaluateSessionsBatch([])).toEqual({
        total: 0,
        evaluated: 0,
        errors: 0,
      });
    });
  });

  describe('evaluateSessionNow', () => {
    it('throws when the session does not exist', async () => {
      prisma.session.findUnique.mockResolvedValue(null);
      await expect(evaluator.evaluateSessionNow('nope')).rejects.toThrow(
        'Session not found: nope',
      );
      expect(prisma.sessionRiskProfile.findUnique).not.toHaveBeenCalled();
    });

    it('evaluates with an EVENT trigger and the session details', async () => {
      prisma.session.findUnique.mockResolvedValue({
        id: 'sess-9',
        userId: 'user-9',
        realmId: 'realm-1',
        clientId: null,
        ipAddress: CURRENT_IP,
        userAgent: 'UA',
      });

      const result = await evaluator.evaluateSessionNow('sess-9', 'post-login');

      expect(result.sessionId).toBe('sess-9');
      expect(result.userId).toBe('user-9');
      expect(networkContextService.captureNetworkContext).toHaveBeenCalledWith(
        'sess-9',
        'realm-1',
        'user-9',
        CURRENT_IP,
      );
      expect(eventData()).toMatchObject({
        evaluationType: 'EVENT_DRIVEN',
        triggerReason: 'post-login',
      });
    });

    it("takes the realm from the session's user (the grants leave sessions.realm_id empty)", async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue(null);
      prisma.sessionRiskProfile.create.mockResolvedValue(existingProfile);
      prisma.session.findUnique.mockResolvedValue({
        id: 'sess-9',
        userId: 'user-9',
        realmId: '',
        clientId: null,
        ipAddress: null,
        userAgent: 'UA',
        user: { realmId: 'realm-1' },
      });

      await evaluator.evaluateSessionNow('sess-9');

      expect(prisma.sessionRiskProfile.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          sessionId: 'sess-9',
          realmId: 'realm-1',
          userId: 'user-9',
        }),
      });
      expect(eventData()).toMatchObject({ realmId: 'realm-1' });
    });
  });
});
