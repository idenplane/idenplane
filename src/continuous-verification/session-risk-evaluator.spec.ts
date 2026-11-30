import {
  SessionEvaluationJob,
  SessionRiskEvaluator,
} from './session-risk-evaluator.js';

const NOW = new Date('2026-01-15T12:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const MIN_MS = 60 * 1000;

const LAST_IP = '198.51.100.1';
const CURRENT_IP = '203.0.113.9';

describe('SessionRiskEvaluator', () => {
  let evaluator: SessionRiskEvaluator;
  let prisma: any;
  let devicePostureService: { isDeviceTrusted: jest.Mock };
  let networkContextService: { captureNetworkContext: jest.Mock };
  let biometricsService: { getBehavioralSummary: jest.Mock };
  let policyService: { findAllPolicies: jest.Mock };
  let travelService: { lookupCoords: jest.Mock; lookupLocation: jest.Mock };

  const existingProfile = {
    id: 'prof-1',
    sessionId: 'sess-1',
    riskScore: 12,
    riskLevel: 'LOW',
    trustScore: 80,
    lastEvaluatedAt: new Date(NOW.getTime() - 2 * HOUR_MS),
    createdAt: new Date(NOW.getTime() - 24 * HOUR_MS),
  };

  const cleanNetwork = {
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
    travelService.lookupLocation.mockImplementation(async (ip: string) =>
      ip === LAST_IP ? 'Accra, Ghana' : 'Somewhere, Elsewhere',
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
    devicePostureService = {
      isDeviceTrusted: jest.fn().mockResolvedValue(false),
    };
    networkContextService = {
      captureNetworkContext: jest.fn().mockResolvedValue(cleanNetwork),
    };
    biometricsService = {
      getBehavioralSummary: jest.fn().mockResolvedValue(null),
    };
    policyService = { findAllPolicies: jest.fn().mockResolvedValue([]) };
    travelService = {
      lookupCoords: jest.fn().mockResolvedValue(null),
      lookupLocation: jest.fn().mockResolvedValue(null),
    };

    evaluator = new SessionRiskEvaluator(
      prisma,
      {} as any, // ContinuousRiskAssessmentService is injected but unused
      devicePostureService as any,
      networkContextService as any,
      biometricsService as any,
      policyService as any,
      travelService as any,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('evaluateSession — clean session', () => {
    it('emits only a baseline_monitor signal and scores 0 / LOW / MONITOR', async () => {
      const result = await evaluator.evaluateSession(job());

      expect(result).toEqual({
        sessionId: 'sess-1',
        userId: 'user-1',
        riskScore: 0,
        riskLevel: 'LOW',
        trustScore: 74, // 80 * (1 - 2h*0.05) + 2
        signals: [
          {
            name: 'baseline_monitor',
            score: 0,
            weight: 1,
            reason: 'All signals within normal parameters',
            triggered: false,
          },
        ],
        action: 'MONITOR',
        deviceCompliance: true,
        networkRisk: false,
        behavioralAnomaly: false,
        evaluatedAt: NOW,
        nextEvaluationAt: new Date(NOW.getTime() + 60 * MIN_MS),
      });
    });

    it('skips network capture, device trust and travel lookups without IP / fingerprint', async () => {
      await evaluator.evaluateSession(job());
      expect(
        networkContextService.captureNetworkContext,
      ).not.toHaveBeenCalled();
      expect(devicePostureService.isDeviceTrusted).not.toHaveBeenCalled();
      expect(prisma.loginRiskAssessment.findFirst).not.toHaveBeenCalled();
      expect(travelService.lookupCoords).not.toHaveBeenCalled();
    });

    it('persists the profile with all action flags cleared', async () => {
      await evaluator.evaluateSession(job());

      expect(prisma.sessionRiskProfile.update).toHaveBeenCalledWith({
        where: { id: 'prof-1' },
        data: {
          riskScore: 0,
          riskLevel: 'LOW',
          trustScore: 74,
          stepUpRequired: false,
          stepUpReason: null,
          stepUpNotifiedAt: null,
          stepUpExpiresAt: null,
          terminateSession: false,
          terminationReason: null,
          lastEvaluatedAt: NOW,
          nextEvaluationAt: new Date(NOW.getTime() + 60 * MIN_MS),
        },
      });
    });

    it('persists a NO_ACTION continuous risk event', async () => {
      await evaluator.evaluateSession(
        job({ clientId: 'client-1', reason: 'manual check' }),
      );

      expect(eventData()).toEqual({
        sessionId: 'sess-1',
        realmId: 'realm-1',
        userId: 'user-1',
        clientId: 'client-1',
        evaluationType: 'MANUAL',
        triggerReason: 'manual check',
        riskScoreBefore: 12,
        riskScoreAfter: 0,
        riskLevelBefore: 'LOW',
        riskLevelAfter: 'LOW',
        trustScoreBefore: 80,
        trustScoreAfter: 74,
        signals: [expect.objectContaining({ name: 'baseline_monitor' })],
        policyEvaluations: [],
        action: 'NO_ACTION',
        actionReason: null,
        evaluatedAt: NOW,
      });
    });

    it('defaults clientId and triggerReason to null in the event', async () => {
      await evaluator.evaluateSession(job());
      expect(eventData()).toMatchObject({
        clientId: null,
        triggerReason: null,
      });
    });

    it('creates a new profile when none exists', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue(null);
      prisma.sessionRiskProfile.create.mockResolvedValue({
        id: 'prof-new',
        riskScore: 0,
        riskLevel: 'LOW',
        trustScore: 100,
        lastEvaluatedAt: null,
        createdAt: NOW,
      });

      const result = await evaluator.evaluateSession(job());

      expect(prisma.sessionRiskProfile.findUnique).toHaveBeenCalledWith({
        where: { sessionId: 'sess-1' },
      });
      expect(prisma.sessionRiskProfile.create).toHaveBeenCalledWith({
        data: {
          sessionId: 'sess-1',
          realmId: 'realm-1',
          userId: 'user-1',
          riskScore: 0,
          riskLevel: 'LOW',
          trustScore: 100,
          stepUpRequired: false,
          terminateSession: false,
        },
      });
      // No decay (created now), +2 → clamped to 100
      expect(result.trustScore).toBe(100);
      expect(prisma.sessionRiskProfile.update.mock.calls[0][0].where).toEqual({
        id: 'prof-new',
      });
    });
  });

  describe('device posture signal', () => {
    it.each([
      [
        'NON_COMPLIANT status',
        { complianceStatus: 'NON_COMPLIANT', jailbroken: false },
      ],
      [
        'jailbroken device',
        { complianceStatus: 'COMPLIANT', jailbroken: true },
      ],
    ])(
      'scores a %s 25 (weight 1.5) and reports non-compliance',
      async (_l, record) => {
        prisma.devicePostureRecord.findFirst.mockResolvedValue(record);

        const result = await evaluator.evaluateSession(job());

        expect(result.signals).toEqual([
          {
            name: 'device_posture',
            score: 25,
            weight: 1.5,
            reason: 'Device is non-compliant or jailbroken',
            triggered: true,
          },
        ]);
        expect(result.riskScore).toBe(25);
        expect(result.riskLevel).toBe('LOW');
        expect(result.action).toBe('MONITOR');
        expect(result.deviceCompliance).toBe(false);
      },
    );

    it('scores a compliant trusted device 0 and checks trust with the fingerprint', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        complianceStatus: 'COMPLIANT',
        jailbroken: false,
      });
      devicePostureService.isDeviceTrusted.mockResolvedValue(true);

      const result = await evaluator.evaluateSession(
        job({ deviceFingerprint: 'fp-1' }),
      );

      expect(devicePostureService.isDeviceTrusted).toHaveBeenCalledWith(
        'realm-1',
        'user-1',
        'fp-1',
      );
      expect(result.signals).toEqual([
        expect.objectContaining({
          name: 'device_posture',
          score: 0,
          reason: 'Device is trusted',
          triggered: false,
        }),
      ]);
      expect(result.deviceCompliance).toBe(true);
    });

    it('scores a compliant but untrusted device 5 ("posture unknown")', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        complianceStatus: 'COMPLIANT',
        jailbroken: false,
      });

      const result = await evaluator.evaluateSession(
        job({ deviceFingerprint: 'fp-unknown' }),
      );

      expect(result.signals[0]).toMatchObject({
        score: 5,
        reason: 'Device posture unknown',
        triggered: false,
      });
      expect(result.riskScore).toBe(5);
    });

    it('treats a compliant device without fingerprint as untrusted without asking', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        complianceStatus: null,
        jailbroken: false,
      });
      const result = await evaluator.evaluateSession(job());
      expect(devicePostureService.isDeviceTrusted).not.toHaveBeenCalled();
      expect(result.signals[0].score).toBe(5);
    });

    it('reads the latest posture record for the session', async () => {
      await evaluator.evaluateSession(job());
      expect(prisma.devicePostureRecord.findFirst).toHaveBeenCalledWith({
        where: { sessionId: 'sess-1' },
        orderBy: { reportedAt: 'desc' },
      });
    });
  });

  describe('network context signal', () => {
    it.each([
      ['VPN', { isVpn: true }],
      ['proxy', { isProxy: true }],
      ['TOR', { isTor: true }],
      ['BAD reputation', { ipReputation: 'BAD' }],
      ['SUSPICIOUS reputation', { ipReputation: 'SUSPICIOUS' }],
    ])(
      'flags %s as risky: score 30 hits the alert threshold exactly',
      async (_l, ctx) => {
        networkContextService.captureNetworkContext.mockResolvedValue({
          ...cleanNetwork,
          ...ctx,
        });

        const result = await evaluator.evaluateSession(
          job({ ipAddress: CURRENT_IP }),
        );

        expect(
          networkContextService.captureNetworkContext,
        ).toHaveBeenCalledWith('sess-1', 'realm-1', 'user-1', CURRENT_IP);
        expect(result.signals).toEqual([
          {
            name: 'network_context',
            score: 30,
            weight: 1.25,
            reason: 'Suspicious network context detected',
            triggered: true,
          },
        ]);
        expect(result.networkRisk).toBe(true);
        expect(result.riskScore).toBe(30);
        expect(result.riskLevel).toBe('MEDIUM');
        expect(result.action).toBe('ALERT');
        expect(result.nextEvaluationAt).toEqual(
          new Date(NOW.getTime() + 45 * MIN_MS),
        );
        expect(eventData()).toMatchObject({
          action: 'NOTIFY',
          actionReason: 'Risk action: ALERT',
        });
      },
    );

    it('does not flag a clean network context', async () => {
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.networkRisk).toBe(false);
      expect(result.signals.map((s) => s.name)).toEqual(['baseline_monitor']);
    });
  });

  describe('behavioral biometrics signal', () => {
    const summary = (
      sampleCount: number,
      triggered: boolean,
      score: number,
    ) => ({
      sampleCount,
      riskSignal: { triggered, score },
    });

    it('flags an anomaly with ≥5 samples and a triggered score ≥30', async () => {
      biometricsService.getBehavioralSummary.mockResolvedValue(
        summary(5, true, 30),
      );

      const result = await evaluator.evaluateSession(job());

      expect(biometricsService.getBehavioralSummary).toHaveBeenCalledWith(
        'sess-1',
        'user-1',
        'realm-1',
      );
      expect(result.signals).toEqual([
        {
          name: 'behavioral_biometrics',
          score: 20,
          weight: 1.25,
          reason: 'Behavioral patterns deviate from baseline',
          triggered: true,
        },
      ]);
      expect(result.behavioralAnomaly).toBe(true);
      expect(result.riskScore).toBe(20);
    });

    it.each([
      ['4 samples', summary(4, true, 90)],
      ['score 29', summary(10, true, 29)],
      ['untriggered', summary(10, false, 90)],
    ])('does not flag a summary with %s', async (_l, s) => {
      biometricsService.getBehavioralSummary.mockResolvedValue(s);
      const result = await evaluator.evaluateSession(job());
      expect(result.behavioralAnomaly).toBe(false);
      expect(result.signals[0].name).toBe('baseline_monitor');
    });
  });

  describe('impossible travel signal', () => {
    it('flags > 500 km/h travel with score 40 and the distance in the reason', async () => {
      // 10° of latitude ≈ 1112 km in 1h
      setupTravel(10);

      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );

      expect(prisma.loginRiskAssessment.findFirst).toHaveBeenCalledWith({
        where: { userId: 'user-1', action: { not: 'BLOCK' } },
        orderBy: { createdAt: 'desc' },
        select: { ipAddress: true, createdAt: true },
      });
      expect(result.signals).toEqual([
        {
          name: 'impossible_travel',
          score: 40,
          weight: 2,
          reason: 'Impossible travel detected: 1112 km at abnormal speed',
          triggered: true,
        },
      ]);
      expect(result.riskScore).toBe(40);
      expect(result.action).toBe('ALERT');
    });

    it('does not flag plausible travel speed', async () => {
      // 4° ≈ 445 km in 1h → 445 km/h
      setupTravel(4);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.signals.map((s) => s.name)).toEqual(['baseline_monitor']);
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
      travelService.lookupCoords.mockResolvedValue(null);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(travelService.lookupCoords).toHaveBeenCalledTimes(1);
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

    it('still flags travel when the previous location name is unknown', async () => {
      setupTravel(10);
      travelService.lookupLocation.mockResolvedValue(null);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.signals[0].name).toBe('impossible_travel');
    });

    it('flags a large jump with zero elapsed time', async () => {
      setupTravel(10, 0);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.signals.map((s) => s.name)).toContain('impossible_travel');
    });
  });

  describe('signal aggregation', () => {
    it('averages all four triggered signals by weight (never reaching step-up alone)', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        complianceStatus: 'NON_COMPLIANT',
        jailbroken: true,
      });
      networkContextService.captureNetworkContext.mockResolvedValue({
        ...cleanNetwork,
        isTor: true,
      });
      biometricsService.getBehavioralSummary.mockResolvedValue({
        sampleCount: 50,
        riskSignal: { triggered: true, score: 100 },
      });
      setupTravel(10);

      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );

      expect(result.signals.map((s) => s.name)).toEqual([
        'device_posture',
        'network_context',
        'behavioral_biometrics',
        'impossible_travel',
      ]);
      // (25*1.5 + 30*1.25 + 20*1.25 + 40*2) / 6 = 30
      expect(result.riskScore).toBe(30);
      expect(result.action).toBe('ALERT');
      expect(result.deviceCompliance).toBe(false);
      expect(result.networkRisk).toBe(true);
      expect(result.behavioralAnomaly).toBe(true);
    });
  });

  describe('policy adjustments and actions', () => {
    const policy = (overrides: Record<string, unknown> = {}) => ({
      id: 'p1',
      name: 'network-policy',
      enabled: true,
      conditions: { signal: 'network_context' },
      riskScoreContribution: 20,
      ...overrides,
    });

    beforeEach(() => {
      networkContextService.captureNetworkContext.mockResolvedValue({
        ...cleanNetwork,
        isVpn: true,
      });
    });

    it('loads policies for the realm', async () => {
      await evaluator.evaluateSession(job({ ipAddress: CURRENT_IP }));
      expect(policyService.findAllPolicies).toHaveBeenCalledWith({
        id: 'realm-1',
      });
    });

    it('STEP_UP at exactly the default threshold (30 + 20 = 50)', async () => {
      policyService.findAllPolicies.mockResolvedValue([policy()]);

      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );

      expect(result.riskScore).toBe(50);
      expect(result.riskLevel).toBe('MEDIUM');
      expect(result.action).toBe('STEP_UP');
      expect(result.nextEvaluationAt).toEqual(
        new Date(NOW.getTime() + 15 * MIN_MS),
      );
      const data = updateData();
      expect(data).toMatchObject({
        riskScore: 50,
        stepUpRequired: true,
        stepUpReason: 'Risk threshold exceeded',
        stepUpExpiresAt: new Date(NOW.getTime() + 15 * MIN_MS),
        terminateSession: false,
        terminationReason: null,
      });
      expect(data).not.toHaveProperty('stepUpNotifiedAt');
      expect(eventData()).toMatchObject({
        riskScoreAfter: 50,
        action: 'STEP_UP_REQUIRED',
        actionReason: 'Risk action: STEP_UP',
      });
    });

    it('stays ALERT one point below the step-up threshold', async () => {
      policyService.findAllPolicies.mockResolvedValue([
        policy({ riskScoreContribution: 19 }),
      ]);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.riskScore).toBe(49);
      expect(result.action).toBe('ALERT');
    });

    it('TERMINATE at the default block threshold and drops trust by 30', async () => {
      policyService.findAllPolicies.mockResolvedValue([
        policy({ riskScoreContribution: 50 }),
      ]);

      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );

      expect(result.riskScore).toBe(80);
      expect(result.riskLevel).toBe('CRITICAL');
      expect(result.action).toBe('TERMINATE');
      // 80 * 0.9 - 30
      expect(result.trustScore).toBe(42);
      expect(result.nextEvaluationAt).toEqual(
        new Date(NOW.getTime() + 5 * MIN_MS),
      );
      expect(updateData()).toMatchObject({
        stepUpRequired: false,
        stepUpNotifiedAt: null,
        terminateSession: true,
        terminationReason: 'Critical risk detected',
      });
      expect(eventData()).toMatchObject({
        riskLevelAfter: 'CRITICAL',
        action: 'TERMINATE_SESSION',
      });
    });

    it('sums contributions from several matching policies and caps at 100', async () => {
      policyService.findAllPolicies.mockResolvedValue([
        policy({ riskScoreContribution: 40 }),
        policy({ id: 'p2', name: 'second', riskScoreContribution: 40 }),
      ]);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.riskScore).toBe(100);
    });

    it('ignores disabled policies', async () => {
      policyService.findAllPolicies.mockResolvedValue([
        policy({ enabled: false, riskScoreContribution: 70 }),
      ]);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.riskScore).toBe(30);
    });

    it('ignores policies keyed on a signal that did not trigger', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        complianceStatus: 'COMPLIANT',
        jailbroken: false,
      });
      policyService.findAllPolicies.mockResolvedValue([
        policy({ conditions: { signal: 'device_posture' } }),
      ]);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      // (5*1.5 + 30*1.25) / 2.75 = 16.36 → 16, no policy contribution
      expect(result.riskScore).toBe(16);
    });

    it.each([
      ['null conditions', null],
      ['conditions without a signal key', { all: [] }],
      ['non-object conditions', 'network_context'],
    ])('ignores policies with %s', async (_l, conditions) => {
      policyService.findAllPolicies.mockResolvedValue([
        policy({ conditions, riskScoreContribution: 70 }),
      ]);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.riskScore).toBe(30);
    });

    it('applies realm-configured thresholds', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        riskThresholdStepUp: 25,
        riskThresholdBlock: 90,
      });
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(prisma.realm.findUnique).toHaveBeenCalledWith({
        where: { id: 'realm-1' },
        select: { riskThresholdStepUp: true, riskThresholdBlock: true },
      });
      expect(result.action).toBe('STEP_UP');
    });

    it('falls back to the default block threshold when the realm leaves it null', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        riskThresholdStepUp: null,
        riskThresholdBlock: null,
      });
      policyService.findAllPolicies.mockResolvedValue([
        policy({ riskScoreContribution: 49 }),
      ]);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.riskScore).toBe(79);
      expect(result.action).toBe('STEP_UP');
    });

    it('schedules HIGH risk without step-up for 30 minutes', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        riskThresholdStepUp: 95,
        riskThresholdBlock: 99,
      });
      policyService.findAllPolicies.mockResolvedValue([
        policy({ riskScoreContribution: 30 }),
      ]);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.riskLevel).toBe('HIGH');
      expect(result.action).toBe('ALERT');
      expect(result.trustScore).toBe(57); // 72 - 15
      expect(result.nextEvaluationAt).toEqual(
        new Date(NOW.getTime() + 30 * MIN_MS),
      );
    });

    it('schedules CRITICAL risk without termination for 10 minutes', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        riskThresholdStepUp: 95,
        riskThresholdBlock: 99,
      });
      policyService.findAllPolicies.mockResolvedValue([
        policy({ riskScoreContribution: 50 }),
      ]);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.riskLevel).toBe('CRITICAL');
      expect(result.action).toBe('ALERT');
      expect(result.nextEvaluationAt).toEqual(
        new Date(NOW.getTime() + 10 * MIN_MS),
      );
    });
  });

  describe('trust score', () => {
    it('caps time decay at 50%', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...existingProfile,
        lastEvaluatedAt: new Date(NOW.getTime() - 48 * HOUR_MS),
      });
      // 80 * 0.5 + 2
      expect((await evaluator.evaluateSession(job())).trustScore).toBe(42);
    });

    it('falls back to createdAt when the profile was never evaluated', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...existingProfile,
        lastEvaluatedAt: null,
        createdAt: new Date(NOW.getTime() - 4 * HOUR_MS),
      });
      // 80 * 0.8 + 2
      expect((await evaluator.evaluateSession(job())).trustScore).toBe(66);
    });

    it('never goes below 0', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...existingProfile,
        trustScore: 5,
      });
      networkContextService.captureNetworkContext.mockResolvedValue({
        ...cleanNetwork,
        isTor: true,
      });
      policyService.findAllPolicies.mockResolvedValue([
        {
          enabled: true,
          name: 'p',
          conditions: { signal: 'network_context' },
          riskScoreContribution: 60,
        },
      ]);
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.trustScore).toBe(0);
    });

    it('applies -5 for MEDIUM risk', async () => {
      networkContextService.captureNetworkContext.mockResolvedValue({
        ...cleanNetwork,
        isProxy: true,
      });
      const result = await evaluator.evaluateSession(
        job({ ipAddress: CURRENT_IP }),
      );
      expect(result.trustScore).toBe(67); // 72 - 5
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
        evaluationType: 'EVENT',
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
        evaluationType: 'EVENT',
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
