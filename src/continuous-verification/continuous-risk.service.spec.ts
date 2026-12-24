import { BehavioralBiometricsService } from './behavioral-biometrics.service.js';
import { DevicePostureService } from './device-posture.service.js';
import { Prisma } from '@prisma/client';
import {
  ContinuousRiskAssessmentService,
  ContinuousSessionContext,
} from './continuous-risk.service.js';
import {
  NetworkContextService,
  type NetworkContextRecord,
} from './network-context.service.js';

const NOW = new Date('2026-01-15T12:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const MIN_MS = 60 * 1000;

/** A captured network context with nothing remarkable about it. */
const networkRecord = (
  overrides: Partial<NetworkContextRecord> = {},
): NetworkContextRecord => ({
  id: 'net-1',
  ipAddress: '203.0.113.5',
  geoCountry: null,
  geoCity: null,
  geoLatitude: null,
  geoLongitude: null,
  asn: null,
  isp: null,
  networkType: null,
  ispCategory: null,
  isVpn: false,
  isProxy: false,
  isTor: false,
  connectionType: null,
  ipReputation: 'UNKNOWN',
  geoVelocity: null,
  isDatacenter: false,
  geoChanged: false,
  capturedAt: NOW,
  ...overrides,
});

describe('ContinuousRiskAssessmentService', () => {
  let service: ContinuousRiskAssessmentService;
  let prisma: any;
  const travel = { lookupCoords: jest.fn() };
  let networkContext: {
    getLastNetworkContext: jest.Mock;
    captureNetworkContext: jest.Mock;
  };

  const existingProfile = {
    id: 'prof-1',
    sessionId: 'sess-1',
    realmId: 'realm-1',
    userId: 'user-1',
    riskScore: 10,
    riskLevel: 'LOW',
    trustScore: 80,
    lastEvaluatedAt: new Date(NOW.getTime() - 2 * HOUR_MS),
    createdAt: new Date(NOW.getTime() - 24 * HOUR_MS),
  };

  const compliantPosture = {
    osVersion: '14.2',
    osBuild: '23C64',
    securityPatchLevel: null,
    lastUpdateDate: new Date(NOW.getTime() - 24 * HOUR_MS),
    diskEncrypted: true,
    antivirusEnabled: true,
    firewallEnabled: true,
    screenLockEnabled: true,
    managedDevice: true,
    jailbroken: false,
    complianceStatus: 'COMPLIANT',
  };

  const ctx = (
    overrides: Partial<ContinuousSessionContext> = {},
  ): ContinuousSessionContext => ({
    sessionId: 'sess-1',
    userId: 'user-1',
    realmId: 'realm-1',
    timestamp: NOW,
    ...overrides,
  });

  const policy = (overrides: Record<string, unknown> = {}) => ({
    id: 'pol-1',
    name: 'device-policy',
    conditions: { signal: 'device_posture' },
    action: 'NO_ACTION',
    riskScoreContribution: 25,
    cooldownSeconds: 0,
    ...overrides,
  });

  const updateData = () =>
    prisma.sessionRiskProfile.update.mock.calls[0][0].data;
  const eventData = () =>
    prisma.continuousRiskEvent.create.mock.calls[0][0].data;

  beforeEach(() => {
    jest.useFakeTimers({
      now: NOW,
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
    });

    travel.lookupCoords.mockReset();
    prisma = {
      loginRiskAssessment: { findFirst: jest.fn().mockResolvedValue(null) },
      networkContextRecord: { findFirst: jest.fn().mockResolvedValue(null) },
      sessionRiskProfile: {
        findUnique: jest.fn().mockResolvedValue(existingProfile),
        create: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
      realm: { findUnique: jest.fn().mockResolvedValue(null) },
      devicePostureRecord: {
        findFirst: jest.fn().mockResolvedValue(compliantPosture),
        create: jest.fn().mockResolvedValue({}),
      },
      behavioralBiometricProfile: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      behavioralSample: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
      },
      continuousRiskPolicy: { findMany: jest.fn().mockResolvedValue([]) },
      continuousRiskEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    // The real mapping to NetworkContextData (toNetworkContextData); the
    // database reads and the geo-IP capture are mocked.
    const realNetworkContext = new NetworkContextService({} as any);
    networkContext = {
      getLastNetworkContext: jest.fn().mockResolvedValue(null),
      captureNetworkContext: jest
        .fn()
        .mockImplementation(async (_s: string, _r: string, _u: string, ip) =>
          networkRecord({ ipAddress: ip }),
        ),
    };

    service = new ContinuousRiskAssessmentService(
      prisma,
      {
        ...networkContext,
        toNetworkContextData: (record: NetworkContextRecord) =>
          realNetworkContext.toNetworkContextData(record),
      } as any,
      new BehavioralBiometricsService(prisma),
      travel as any,
      new DevicePostureService(prisma),
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('assessContinuousRisk — baseline (clean session)', () => {
    it('scores a clean session 0 / LOW / MONITOR', async () => {
      const result = await service.assessContinuousRisk(ctx());

      expect(result.riskScore).toBe(0);
      expect(result.riskLevel).toBe('LOW');
      expect(result.action).toBe('MONITOR');
      expect(result.signals.map((s) => s.name)).toEqual([
        'device_posture',
        'network_context',
        'behavioral_biometrics',
      ]);
      expect(result.devicePostureSignal.triggered).toBe(false);
      expect(result.networkContextSignal.triggered).toBe(false);
      expect(result.behavioralSignal.reason).toBe(
        'Insufficient behavioral baseline data',
      );
    });

    it('decays trust by 5%/hour and adds +2 for LOW', async () => {
      // 2h → decay 0.1 → 80*0.9 + 2 = 74
      const result = await service.assessContinuousRisk(ctx());
      expect(result.trustScore).toBe(74);
    });

    it('persists the profile update with no step-up / termination flags', async () => {
      await service.assessContinuousRisk(ctx());

      expect(prisma.sessionRiskProfile.update).toHaveBeenCalledWith({
        where: { id: 'prof-1' },
        data: expect.objectContaining({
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
        }),
      });
    });

    it('persists a NO_ACTION risk event with before/after values', async () => {
      await service.assessContinuousRisk(ctx());

      expect(prisma.continuousRiskEvent.create).toHaveBeenCalledTimes(1);
      expect(eventData()).toEqual({
        sessionId: 'sess-1',
        realmId: 'realm-1',
        userId: 'user-1',
        clientId: null,
        evaluationType: 'PERIODIC',
        triggerReason: null,
        riskScoreBefore: 10,
        riskScoreAfter: 0,
        riskLevelBefore: 'LOW',
        riskLevelAfter: 'LOW',
        trustScoreBefore: 80,
        trustScoreAfter: 74,
        signals: expect.any(Array),
        policyEvaluations: [],
        action: 'NO_ACTION',
        actionReason: null,
        evaluatedAt: NOW,
      });
      expect(eventData().signals).toHaveLength(3);
    });

    it('passes evaluation type, trigger reason and clientId through to the event', async () => {
      await service.assessContinuousRisk(
        ctx({ clientId: 'client-1' }),
        'EVENT_DRIVEN',
        'login',
      );
      expect(eventData()).toMatchObject({
        clientId: 'client-1',
        evaluationType: 'EVENT_DRIVEN',
        triggerReason: 'login',
      });
    });

    it('queries the realm thresholds and the latest posture record', async () => {
      await service.assessContinuousRisk(ctx());
      expect(prisma.realm.findUnique).toHaveBeenCalledWith({
        where: { id: 'realm-1' },
        select: { riskThresholdStepUp: true, riskThresholdBlock: true },
      });
      expect(prisma.devicePostureRecord.findFirst).toHaveBeenCalledWith({
        where: { sessionId: 'sess-1' },
        orderBy: { reportedAt: 'desc' },
      });
      expect(prisma.behavioralSample.findMany).toHaveBeenCalledWith({
        where: { sessionId: 'sess-1' },
        orderBy: { collectedAt: 'desc' },
        take: 10,
      });
    });

    it('loads realm-wide and client-specific enabled policies', async () => {
      await service.assessContinuousRisk(ctx({ clientId: 'client-1' }));
      expect(prisma.continuousRiskPolicy.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          enabled: true,
          OR: [{ clientId: 'client-1' }, { clientId: null }],
        },
        orderBy: { priority: 'desc' },
      });
    });

    it('uses clientId null for both OR branches when no client is given', async () => {
      await service.assessContinuousRisk(ctx());
      expect(
        prisma.continuousRiskPolicy.findMany.mock.calls[0][0].where.OR,
      ).toEqual([{ clientId: null }, { clientId: null }]);
    });
  });

  describe('profile creation', () => {
    it('creates a fresh profile when none exists and decays from createdAt', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue(null);
      prisma.sessionRiskProfile.create.mockResolvedValue({
        id: 'prof-new',
        riskScore: 0,
        riskLevel: 'LOW',
        trustScore: 100,
        lastEvaluatedAt: null,
        createdAt: new Date(NOW.getTime() - HOUR_MS),
      });

      const result = await service.assessContinuousRisk(ctx());

      expect(prisma.sessionRiskProfile.create).toHaveBeenCalledWith({
        data: {
          sessionId: 'sess-1',
          realmId: 'realm-1',
          userId: 'user-1',
          clientId: null,
          riskScore: 0,
          riskLevel: 'LOW',
          trustScore: 100,
          stepUpRequired: false,
          terminateSession: false,
        },
      });
      // 1h → decay 0.05 → 95 + 2
      expect(result.trustScore).toBe(97);
      expect(prisma.sessionRiskProfile.update.mock.calls[0][0].where).toEqual({
        id: 'prof-new',
      });
    });

    it('does not create a profile when one exists', async () => {
      await service.assessContinuousRisk(ctx());
      expect(prisma.sessionRiskProfile.create).not.toHaveBeenCalled();
    });
  });

  describe('device posture signal', () => {
    // A browser session without the SDK reports no posture. It used to be
    // scored as an unencrypted device (25, weight 2 → 13 for every session).
    it('treats a missing posture record as unknown: no risk points', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue(null);

      const result = await service.assessContinuousRisk(ctx());

      expect(result.devicePostureSignal).toEqual({
        name: 'device_posture',
        score: 0,
        weight: 0,
        reason: 'Device posture unknown: none reported',
        triggered: false,
        unknown: true,
      });
      expect(result.riskScore).toBe(0);
      expect(result.action).toBe('MONITOR');
      // No made-up posture snapshot is stored.
      expect(updateData().devicePosture).toBe(Prisma.DbNull);
      // The event still says which signal was unknown.
      expect(eventData().signals[0]).toMatchObject({
        name: 'device_posture',
        unknown: true,
      });
    });

    it('does not dilute the other signals when the posture is unknown', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue(null);
      networkContext.getLastNetworkContext.mockResolvedValue(
        networkRecord({ isTor: true }),
      );

      const result = await service.assessContinuousRisk(
        ctx({ ipAddress: '203.0.113.5' }),
      );

      expect(result.devicePostureSignal.weight).toBe(0);
      expect(result.riskScore).toBe(30);
      expect(result.action).toBe('ALERT');
    });

    it('does not fire a device_posture policy when no posture was reported', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue(null);
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ riskScoreContribution: 60 }),
      ]);

      const result = await service.assessContinuousRisk(ctx());

      expect(eventData().policyEvaluations[0].fired).toBe(false);
      expect(result.riskScore).toBe(0);
      expect(result.action).toBe('MONITOR');
    });

    it('still scores a reported posture without disk encryption and fires the policy', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        ...compliantPosture,
        diskEncrypted: false,
      });
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([policy()]);

      const result = await service.assessContinuousRisk(ctx());

      expect(result.devicePostureSignal).toMatchObject({
        score: 25,
        weight: 2,
        reason: 'Disk encryption not enabled',
        triggered: true,
      });
      // (25*2 + 0 + 0) / 4 = 12.5 → 13, + 25 from the policy
      expect(result.riskScore).toBe(38);
      expect(eventData().policyEvaluations[0].fired).toBe(true);
      expect(updateData().devicePosture).toMatchObject({
        encryptedDisk: false,
      });
    });

    it.each([true, false])(
      'checks device trust (%s) without firing a policy for a compliant posture',
      async (trusted) => {
        prisma.userLoginProfile = {
          findUnique: jest
            .fn()
            .mockResolvedValue({
              knownDevices: [{ fingerprint: 'fp', trusted }],
            }),
        };
        prisma.devicePostureRecord.findFirst.mockResolvedValue({
          ...compliantPosture,
          deviceFingerprint: 'fp',
        });
        prisma.continuousRiskPolicy.findMany.mockResolvedValue([
          policy({ action: 'TERMINATE' }),
        ]);
        const result = await service.assessContinuousRisk(ctx());
        expect(result.riskScore).toBe(trusted ? 0 : 5);
        expect(result.action).toBe('MONITOR');
        expect(result.devicePostureSignal.triggered).toBe(false);
        expect(eventData().policyEvaluations[0].fired).toBe(false);
      },
    );

    it('a jailbroken device alone is diluted to 28 (MONITOR)', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        ...compliantPosture,
        jailbroken: true,
      });

      const result = await service.assessContinuousRisk(ctx());

      expect(result.devicePostureSignal.score).toBe(50);
      // (50*2.5) / 4.5 = 27.78 → 28
      expect(result.riskScore).toBe(28);
      expect(result.action).toBe('MONITOR');
      expect(updateData().devicePosture.jailbreakRoot).toBe(true);
    });

    it('uses securityPatchLevel as the last-scan date when present', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        ...compliantPosture,
        securityPatchLevel: '2025-01-01',
      });

      const result = await service.assessContinuousRisk(ctx());

      expect(result.devicePostureSignal).toMatchObject({
        score: 10,
        reason: 'Security scan outdated (379 days ago)',
      });
      expect(updateData().devicePosture).toMatchObject({
        patchLevel: '2025-01-01',
        lastSecurityScan: new Date('2025-01-01'),
      });
      // 10 / 3 = 3.33 → 3
      expect(result.riskScore).toBe(3);
    });

    it('falls back to lastUpdateDate when securityPatchLevel is absent', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        ...compliantPosture,
        lastUpdateDate: new Date(NOW.getTime() - 30 * 24 * HOUR_MS),
      });
      const result = await service.assessContinuousRisk(ctx());
      expect(result.devicePostureSignal.reason).toBe(
        'Security scan outdated (30 days ago)',
      );
    });

    it('maps null booleans on the record to false (fails open → flagged)', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        ...compliantPosture,
        antivirusEnabled: null,
      });
      const result = await service.assessContinuousRisk(ctx());
      expect(result.devicePostureSignal.reason).toBe('Antivirus not active');
    });

    it('defaults a null complianceStatus to UNKNOWN', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        ...compliantPosture,
        complianceStatus: null,
      });
      await service.assessContinuousRisk(ctx());
      expect(updateData().devicePosture.complianceStatus).toBe('UNKNOWN');
    });
  });

  describe('network context', () => {
    it.each([
      { isVpn: true },
      { isProxy: true },
      { isTor: true },
      { ipReputation: 'BAD' },
      { ipReputation: 'SUSPICIOUS' },
    ])('retains the manual network alert for %j', async (flags) => {
      networkContext.getLastNetworkContext.mockResolvedValue(
        networkRecord(flags),
      );
      const result = await service.assessContinuousRisk(ctx());
      expect(result.networkContextSignal.triggered).toBe(true);
      expect(result.action).toBe('ALERT');
    });

    it('captures nothing when there is no IP and nothing was captured', async () => {
      await service.assessContinuousRisk(ctx());
      expect(networkContext.captureNetworkContext).not.toHaveBeenCalled();
      expect(updateData().networkContext).toMatchObject({
        ipAddress: null,
        asnReputation: 'NEUTRAL',
        country: null,
      });
    });

    it('reuses the context captured at sign-in, without a new lookup', async () => {
      networkContext.getLastNetworkContext.mockResolvedValue(
        networkRecord({
          geoCountry: 'Germany',
          geoCity: 'Berlin',
          geoLatitude: 52.5,
          geoLongitude: 13.4,
          isp: 'Example ISP',
          asn: 'AS64500',
          ipReputation: 'GOOD',
        }),
      );

      const result = await service.assessContinuousRisk(
        ctx({ ipAddress: '203.0.113.5' }),
      );

      expect(networkContext.getLastNetworkContext).toHaveBeenCalledWith(
        'sess-1',
      );
      expect(networkContext.captureNetworkContext).not.toHaveBeenCalled();
      expect(updateData().networkContext).toEqual({
        ipAddress: '203.0.113.5',
        isp: 'Example ISP',
        asn: 'AS64500',
        vpnDetected: false,
        proxyDetected: false,
        torExitNode: false,
        datacenter: false,
        asnReputation: 'TRUSTED',
        country: 'Germany',
        city: 'Berlin',
        latitude: 52.5,
        longitude: 13.4,
      });
      expect(result.networkContextSignal.score).toBe(0);
    });

    it('scores the VPN, proxy and Tor flags of the capture (no longer always false)', async () => {
      networkContext.getLastNetworkContext.mockResolvedValue(
        networkRecord({
          isTor: true,
          isProxy: true,
          isVpn: true,
          ipReputation: 'SUSPICIOUS',
        }),
      );

      const result = await service.assessContinuousRisk(
        ctx({ ipAddress: '203.0.113.5' }),
      );

      expect(updateData().networkContext).toMatchObject({
        vpnDetected: true,
        proxyDetected: true,
        torExitNode: true,
        asnReputation: 'SUSPICIOUS',
      });
      expect(result.networkContextSignal.triggered).toBe(true);
      expect(result.networkContextSignal.score).toBeGreaterThan(0);
      expect(result.networkContextSignal.reason).toContain('TOR exit node');
    });

    it('captures the context of a session that has none yet', async () => {
      await service.assessContinuousRisk(ctx({ ipAddress: '10.0.0.1' }));

      expect(networkContext.captureNetworkContext).toHaveBeenCalledWith(
        'sess-1',
        'realm-1',
        'user-1',
        '10.0.0.1',
      );
      expect(updateData().networkContext).toMatchObject({
        ipAddress: '10.0.0.1',
        country: null,
        city: null,
        latitude: null,
        longitude: null,
      });
    });
  });

  describe('behavioral biometrics', () => {
    const profile = {
      userId: 'user-1',
      avgTypingSpeed: 5, // chars / second
      avgPointerSpeed: 100,
      typingVariance: 50,
      interactionFrequency: 20,
      avgSessionDuration: 1800,
      sampleCount: 10,
    };

    it('records all-null current data when there are no samples', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(profile);
      const result = await service.assessContinuousRisk(ctx());
      expect(updateData().behavioralSignals).toEqual({
        typingSpeed: null,
        mouseMovementAvgSpeed: null,
        mouseMovementVariance: null,
        scrollSpeedAvg: null,
        clickFrequency: null,
        errorRateTyping: null,
        sessionDuration: null,
        idleTimeAvg: null,
      });
      expect(result.behavioralSignal.triggered).toBe(false);
      expect(prisma.behavioralBiometricProfile.findUnique).toHaveBeenCalledWith(
        { where: { userId: 'user-1' } },
      );
    });

    it('uses the first sample of the whole session when the latest window is full', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(profile);
      prisma.behavioralSample.findMany.mockResolvedValue(
        Array(10).fill({
          interactionType: 'pointer',
          collectedAt: NOW,
          velocity: 100,
        }),
      );
      prisma.behavioralSample.findFirst.mockResolvedValue({
        collectedAt: new Date(NOW.getTime() - 30 * MIN_MS),
      });
      await service.assessContinuousRisk(ctx());
      expect(updateData().behavioralSignals.sessionDuration).toBe(30);
    });

    it('averages pointer velocity and flags deviation from the baseline pointer speed', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue({
        ...profile,
        avgSessionDuration: 0,
      });
      prisma.behavioralSample.findMany.mockResolvedValue([
        { interactionType: 'pointer', collectedAt: NOW, velocity: 250 },
        { interactionType: 'pointer', collectedAt: NOW, velocity: 350 },
        { interactionType: 'pointer', collectedAt: NOW, velocity: null },
        { interactionType: 'scroll', collectedAt: NOW, velocity: 9999 },
      ]);

      const result = await service.assessContinuousRisk(ctx());

      // Missing velocity is unknown. Speed and variance both deviate.
      expect(updateData().behavioralSignals.mouseMovementAvgSpeed).toBe(300);
      expect(updateData().behavioralSignals.typingSpeed).toBeNull();
      expect(result.behavioralSignal).toMatchObject({
        score: 35,
        weight: 1.25,
        triggered: true,
      });
      expect(updateData().behavioralSignals.scrollSpeedAvg).toBeCloseTo(9.999);
      expect(result.riskScore).toBe(20);
    });

    it('derives typing speed in chars/minute from characters over time', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(profile);
      prisma.behavioralSample.findMany.mockResolvedValue([
        {
          interactionType: 'typing',
          collectedAt: NOW,
          burstLength: 200,
          duration: 40_000,
        },
        {
          interactionType: 'typing',
          collectedAt: NOW,
          burstLength: 100,
          duration: 20_000,
        },
        // no character count: its time is not counted either
        {
          interactionType: 'typing',
          collectedAt: NOW,
          burstLength: null,
          duration: 20_000,
        },
      ]);
      await service.assessContinuousRisk(ctx());
      // 300 chars over 60 s = 300 chars/min
      expect(updateData().behavioralSignals.typingSpeed).toBe(300);
    });

    it('ignores the characters of samples recorded without a duration', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(profile);
      prisma.behavioralSample.findMany.mockResolvedValue([
        {
          interactionType: 'typing',
          collectedAt: NOW,
          burstLength: 300,
          duration: 60_000,
        },
        {
          interactionType: 'typing',
          collectedAt: NOW,
          burstLength: 900,
          duration: null,
        },
      ]);
      await service.assessContinuousRisk(ctx());
      expect(updateData().behavioralSignals.typingSpeed).toBe(300);
    });

    it('has no typing speed when the samples carry no duration', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(profile);
      prisma.behavioralSample.findMany.mockResolvedValue([
        { interactionType: 'typing', collectedAt: NOW, burstLength: 300 },
      ]);
      await service.assessContinuousRisk(ctx());
      expect(updateData().behavioralSignals.typingSpeed).toBeNull();
    });

    it('does not flag a user typing at their baseline rate', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(profile);
      prisma.behavioralSample.findMany.mockResolvedValue([
        // 300 chars typed over 60 s = 300 chars/min = the baseline
        {
          interactionType: 'typing',
          collectedAt: NOW,
          burstLength: 300,
          duration: 60_000,
        },
      ]);
      const result = await service.assessContinuousRisk(ctx());
      expect(result.behavioralSignal.triggered).toBe(false);
    });
  });

  describe('thresholds and actions', () => {
    beforeEach(() => {
      // Jailbroken device → base score 28 (device signal triggered).
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        ...compliantPosture,
        jailbroken: true,
      });
    });

    it('ALERT: 28 + 5 = 33 → MEDIUM, NOTIFY, next eval in 45 min', async () => {
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ riskScoreContribution: 5 }),
      ]);

      const result = await service.assessContinuousRisk(ctx());

      expect(result.riskScore).toBe(33);
      expect(result.riskLevel).toBe('MEDIUM');
      expect(result.action).toBe('ALERT');
      // 80*0.9 - 5 = 67
      expect(result.trustScore).toBe(67);
      expect(updateData()).toMatchObject({
        stepUpRequired: false,
        terminateSession: false,
        nextEvaluationAt: new Date(NOW.getTime() + 45 * MIN_MS),
      });
      expect(eventData()).toMatchObject({
        action: 'NOTIFY',
        actionReason: 'Risk action: ALERT',
        policyEvaluations: [
          {
            policyId: 'pol-1',
            policyName: 'device-policy',
            fired: true,
            action: 'NO_ACTION',
            riskScoreContribution: 5,
            reason: 'Policy device-policy triggered',
          },
        ],
      });
    });

    it('STEP_UP at the default threshold of 50: sets flags and a 15-minute expiry', async () => {
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ riskScoreContribution: 22 }),
      ]);

      const result = await service.assessContinuousRisk(ctx());

      expect(result.riskScore).toBe(50);
      expect(result.action).toBe('STEP_UP');
      const data = updateData();
      expect(data).toMatchObject({
        riskScore: 50,
        riskLevel: 'MEDIUM',
        stepUpRequired: true,
        stepUpReason: 'Risk threshold exceeded',
        stepUpExpiresAt: new Date(NOW.getTime() + 15 * MIN_MS),
        terminateSession: false,
        terminationReason: null,
        nextEvaluationAt: new Date(NOW.getTime() + 15 * MIN_MS),
      });
      // A continuing step-up episode must not reset the notification stamp.
      expect(data).not.toHaveProperty('stepUpNotifiedAt');
      expect(eventData()).toMatchObject({
        action: 'STEP_UP_REQUIRED',
        actionReason: 'Risk action: STEP_UP',
      });
    });

    it('stays ALERT one point below the step-up threshold', async () => {
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ riskScoreContribution: 21 }),
      ]);
      const result = await service.assessContinuousRisk(ctx());
      expect(result.riskScore).toBe(49);
      expect(result.action).toBe('ALERT');
    });

    it('TERMINATE at the default block threshold of 80', async () => {
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ riskScoreContribution: 52 }),
      ]);

      const result = await service.assessContinuousRisk(ctx());

      expect(result.riskScore).toBe(80);
      expect(result.riskLevel).toBe('CRITICAL');
      expect(result.action).toBe('TERMINATE');
      // 80*0.9 - 30 = 42
      expect(result.trustScore).toBe(42);
      expect(updateData()).toMatchObject({
        stepUpRequired: false,
        stepUpReason: null,
        stepUpNotifiedAt: null,
        stepUpExpiresAt: null,
        terminateSession: true,
        terminationReason: 'Critical risk threshold exceeded',
        nextEvaluationAt: new Date(NOW.getTime() + 5 * MIN_MS),
      });
      expect(eventData()).toMatchObject({
        riskLevelAfter: 'CRITICAL',
        action: 'TERMINATE_SESSION',
        actionReason: 'Risk action: TERMINATE',
      });
    });

    it('caps the final score at 100', async () => {
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ riskScoreContribution: 90 }),
        policy({ id: 'pol-2', name: 'second', riskScoreContribution: 90 }),
      ]);
      const result = await service.assessContinuousRisk(ctx());
      expect(result.riskScore).toBe(100);
      expect(eventData().policyEvaluations).toHaveLength(2);
    });

    it('uses realm-configured thresholds when present', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        riskThresholdStepUp: 20,
        riskThresholdBlock: 25,
      });
      const result = await service.assessContinuousRisk(ctx());
      // 28 ≥ block 25
      expect(result.action).toBe('TERMINATE');
    });

    it('schedules HIGH-risk sessions without step-up for 30 minutes', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        riskThresholdStepUp: 90,
        riskThresholdBlock: 95,
      });
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ riskScoreContribution: 35 }),
      ]);
      const result = await service.assessContinuousRisk(ctx());
      expect(result.riskScore).toBe(63);
      expect(result.riskLevel).toBe('HIGH');
      expect(result.action).toBe('ALERT');
      // 80*0.9 - 15 = 57
      expect(result.trustScore).toBe(57);
      expect(updateData().nextEvaluationAt).toEqual(
        new Date(NOW.getTime() + 30 * MIN_MS),
      );
    });

    it('schedules CRITICAL-risk sessions without termination for 10 minutes', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        riskThresholdStepUp: 95,
        riskThresholdBlock: 99,
      });
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ riskScoreContribution: 55 }),
      ]);
      const result = await service.assessContinuousRisk(ctx());
      expect(result.riskScore).toBe(83);
      expect(result.riskLevel).toBe('CRITICAL');
      expect(result.action).toBe('ALERT');
      expect(updateData().nextEvaluationAt).toEqual(
        new Date(NOW.getTime() + 10 * MIN_MS),
      );
    });

    it('marks risk level boundaries 59 → MEDIUM and 60 → HIGH', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        riskThresholdStepUp: 90,
        riskThresholdBlock: 95,
      });
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ riskScoreContribution: 31 }),
      ]);
      expect((await service.assessContinuousRisk(ctx())).riskLevel).toBe(
        'MEDIUM',
      );
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ riskScoreContribution: 32 }),
      ]);
      expect((await service.assessContinuousRisk(ctx())).riskLevel).toBe(
        'HIGH',
      );
    });
  });

  describe('trust score', () => {
    it('caps decay at 50% after 10+ hours', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...existingProfile,
        lastEvaluatedAt: new Date(NOW.getTime() - 20 * HOUR_MS),
      });
      // 80 * 0.5 + 2 = 42
      expect((await service.assessContinuousRisk(ctx())).trustScore).toBe(42);
    });

    it('clamps trust at 100', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...existingProfile,
        trustScore: 100,
        lastEvaluatedAt: NOW,
      });
      expect((await service.assessContinuousRisk(ctx())).trustScore).toBe(100);
    });

    it('clamps trust at 0', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...existingProfile,
        trustScore: 10,
      });
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        ...compliantPosture,
        jailbroken: true,
      });
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ riskScoreContribution: 60 }),
      ]);
      expect((await service.assessContinuousRisk(ctx())).trustScore).toBe(0);
    });
  });

  describe('policy evaluation', () => {
    beforeEach(() => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue({
        ...compliantPosture,
        jailbroken: true,
      });
    });

    it.each([
      ['NO_ACTION', 'MONITOR', 'NO_ACTION'],
      ['NOTIFY', 'ALERT', 'NOTIFY'],
      ['STEP_UP', 'STEP_UP', 'STEP_UP_REQUIRED'],
      ['TERMINATE', 'TERMINATE', 'TERMINATE_SESSION'],
    ])(
      'applies %s even with zero contribution below all thresholds',
      async (action, result, stored) => {
        prisma.continuousRiskPolicy.findMany.mockResolvedValue([
          policy({ action, riskScoreContribution: 0 }),
        ]);
        const assessment = await service.assessContinuousRisk(ctx());
        expect(assessment.action).toBe(result);
        expect(eventData()).toMatchObject({
          action: stored,
          riskScoreAfter: 28,
        });
        expect(updateData()).toMatchObject({
          stepUpRequired: action === 'STEP_UP',
          terminateSession: action === 'TERMINATE',
        });
      },
    );

    it('combines the contributions of all matches and keeps the stronger threshold', async () => {
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ action: 'STEP_UP', riskScoreContribution: 25 }),
        policy({ id: 'other', action: 'NOTIFY', riskScoreContribution: 27 }),
      ]);
      expect(await service.assessContinuousRisk(ctx())).toMatchObject({
        riskScore: 80,
        action: 'TERMINATE',
      });
    });

    it.each(['STEP_UP', 'TERMINATE'])(
      'preserves pending %s during cooldown',
      async (action) => {
        const expiry = new Date(NOW.getTime() + MIN_MS);
        prisma.sessionRiskProfile.findUnique.mockResolvedValue({
          ...existingProfile,
          lastEvaluatedAt: NOW,
          stepUpRequired: action === 'STEP_UP',
          stepUpExpiresAt: expiry,
          terminateSession: action === 'TERMINATE',
        });
        prisma.continuousRiskPolicy.findMany.mockResolvedValue([
          policy({ cooldownSeconds: 60 }),
        ]);
        expect((await service.assessContinuousRisk(ctx())).action).toBe(action);
        expect(updateData().stepUpExpiresAt).toEqual(
          action === 'STEP_UP' ? expiry : null,
        );
      },
    );

    it('preserves the active WebAuthn requirement without extending it on a cooldown check', async () => {
      const expiry = new Date(NOW.getTime() + MIN_MS);
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...existingProfile,
        lastEvaluatedAt: NOW,
        riskScore: 85,
        stepUpRequired: true,
        stepUpExpiresAt: expiry,
        stepUpReason: 'Risk threshold exceeded',
      });
      prisma.realm.findUnique.mockResolvedValue({ riskThresholdBlock: 90 });
      const result = await service.assessContinuousRisk(ctx());
      expect(result).toMatchObject({
        action: 'STEP_UP',
        riskScore: 85,
        nextEvaluationAt: expiry,
      });
      expect(updateData()).toMatchObject({
        riskScore: 85,
        stepUpRequired: true,
        stepUpExpiresAt: expiry,
      });
      expect(eventData().riskScoreAfter).toBe(85);
    });

    it('renews a step-up on a fresh match and releases it after expiry without another match', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...existingProfile,
        stepUpRequired: true,
        stepUpExpiresAt: new Date(NOW.getTime() + MIN_MS),
      });
      prisma.continuousRiskPolicy.findMany.mockResolvedValueOnce([
        policy({ action: 'STEP_UP', riskScoreContribution: 0 }),
      ]);
      await service.assessContinuousRisk(ctx());
      expect(updateData().stepUpExpiresAt).toEqual(
        new Date(NOW.getTime() + 15 * MIN_MS),
      );
      expect(updateData()).not.toHaveProperty('stepUpNotifiedAt');
      const later = ctx({ timestamp: new Date(NOW.getTime() + HOUR_MS) });
      expect((await service.assessContinuousRisk(later)).action).toBe(
        'MONITOR',
      );
      expect(
        prisma.sessionRiskProfile.update.mock.calls[1][0].data,
      ).toMatchObject({
        stepUpRequired: false,
        stepUpNotifiedAt: null,
        stepUpExpiresAt: null,
      });
    });

    it('reads current telemetry in a preview without capturing, looking up IPs or persisting', async () => {
      const context = ctx({ ipAddress: '203.0.113.5' });
      prisma.loginRiskAssessment.findFirst.mockResolvedValue({
        ipAddress: '192.0.2.1',
        createdAt: NOW,
      });
      expect((await service.previewSignals(context))[0].triggered).toBe(true);
      networkContext.getLastNetworkContext.mockResolvedValue(
        networkRecord({
          isProxy: true,
          geoLatitude: 10,
          geoLongitude: 0,
        }),
      );
      prisma.networkContextRecord.findFirst.mockResolvedValue({
        geoLatitude: 0,
        geoLongitude: 0,
      });
      const signals = await service.previewSignals(context);
      expect(signals.filter((s) => s.triggered).map((s) => s.name)).toEqual([
        'device_posture',
        'network_context',
        'impossible_travel',
      ]);
      expect(networkContext.captureNetworkContext).not.toHaveBeenCalled();
      expect(travel.lookupCoords).not.toHaveBeenCalled();
      expect(prisma.sessionRiskProfile.findUnique).not.toHaveBeenCalled();
      expect(prisma.sessionRiskProfile.create).not.toHaveBeenCalled();
      expect(prisma.sessionRiskProfile.update).not.toHaveBeenCalled();
      expect(prisma.continuousRiskEvent.create).not.toHaveBeenCalled();
    });

    it('skips a policy still in cooldown and records it as not fired', async () => {
      // last evaluation 2h ago, cooldown 3h
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ cooldownSeconds: 3 * 3600 }),
      ]);

      const result = await service.assessContinuousRisk(ctx());

      expect(result.riskScore).toBe(28);
      expect(eventData().policyEvaluations).toEqual([
        {
          policyId: 'pol-1',
          policyName: 'device-policy',
          fired: false,
          action: 'NO_ACTION',
          riskScoreContribution: 0,
        },
      ]);
    });

    it('evaluates a policy whose cooldown has elapsed', async () => {
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ cooldownSeconds: 3600 }),
      ]);
      const result = await service.assessContinuousRisk(ctx());
      expect(result.riskScore).toBe(53);
    });

    it('ignores cooldown when the profile has never been evaluated', async () => {
      prisma.sessionRiskProfile.findUnique.mockResolvedValue({
        ...existingProfile,
        lastEvaluatedAt: null,
      });
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ cooldownSeconds: 999_999 }),
      ]);
      const result = await service.assessContinuousRisk(ctx());
      expect(result.riskScore).toBe(53);
    });

    it.each([
      // Only the device signal is triggered here (jailbroken device).
      ['a triggered signal', { signal: 'device_posture' }, true],
      ['an untriggered signal', { signal: 'behavioral_biometrics' }, false],
      [
        'an "any" with one triggered signal',
        { any: [{ signal: 'network_context' }, { signal: 'device_posture' }] },
        true,
      ],
      [
        'an "any" with no triggered signal',
        { any: [{ signal: 'nope' }, { signal: 'network_context' }] },
        false,
      ],
      ['an "any" with no known signals', { any: [{ signal: 'nope' }] }, false],
      [
        'an "all" with one untriggered signal',
        {
          all: [
            { signal: 'device_posture' },
            { signal: 'behavioral_biometrics' },
          ],
        },
        false,
      ],
      [
        'an "all" whose signals all triggered',
        { all: [{ signal: 'device_posture' }, { signal: 'device_posture' }] },
        true,
      ],
      [
        'an "all" with one unknown signal',
        { all: [{ signal: 'device_posture' }, { signal: 'nope' }] },
        false,
      ],
      [
        'nested any-in-all',
        {
          all: [
            {
              any: [
                { signal: 'network_context' },
                { signal: 'device_posture' },
              ],
            },
          ],
        },
        true,
      ],
      ['a missing signal', { signal: 'impossible_travel' }, false],
      ['a legacy empty group', { all: [] }, false],
      [
        'an invalid branch beside a match',
        { any: [{ signal: 'device_posture' }, {}] },
        false,
      ],
      ['a non-string signal', { signal: 42 }, false],
      ['null conditions', null, false],
      ['string conditions', 'device_posture', false],
      ['an empty object', {}, false],
    ])('handles %s', async (_label, conditions, fires) => {
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ conditions }),
      ]);
      const result = await service.assessContinuousRisk(ctx());
      expect(eventData().policyEvaluations[0].fired).toBe(fires);
      expect(result.riskScore).toBe(fires ? 53 : 28);
    });

    it('does not fire a signal policy when that signal is not triggered', async () => {
      prisma.continuousRiskPolicy.findMany.mockResolvedValue([
        policy({ conditions: { signal: 'network_context' } }),
      ]);
      const result = await service.assessContinuousRisk(ctx());
      expect(result.networkContextSignal.triggered).toBe(false);
      expect(eventData().policyEvaluations[0].fired).toBe(false);
    });
  });

  describe('recordDevicePosture', () => {
    it('applies defaults for every omitted field', async () => {
      await service.recordDevicePosture(
        'sess-1',
        'realm-1',
        'user-1',
        'fp',
        {},
      );

      expect(prisma.devicePostureRecord.create).toHaveBeenCalledWith({
        data: {
          sessionId: 'sess-1',
          realmId: 'realm-1',
          userId: 'user-1',
          deviceFingerprint: 'fp',
          osType: null,
          osVersion: null,
          osBuild: null,
          securityPatchLevel: null,
          lastUpdateDate: null,
          diskEncrypted: null,
          encryptionType: null,
          antivirusEnabled: null,
          antivirusName: null,
          firewallEnabled: null,
          screenLockEnabled: false,
          lockTimeoutSeconds: null,
          managedDevice: false,
          mdmEnrollmentId: null,
          jailbroken: false,
          deviceTrustTier: 'UNKNOWN',
          complianceStatus: null,
          complianceDetails: null,
        },
      });
    });

    it('passes every supplied field through unchanged', async () => {
      const posture = {
        osType: 'iOS',
        osVersion: '17.1',
        osBuild: '21B74',
        securityPatchLevel: '2026-01-01',
        lastUpdateDate: new Date('2026-01-02T00:00:00Z'),
        diskEncrypted: true,
        encryptionType: 'FileVault',
        antivirusEnabled: true,
        antivirusName: 'XProtect',
        firewallEnabled: false,
        screenLockEnabled: true,
        lockTimeoutSeconds: 60,
        managedDevice: true,
        mdmEnrollmentId: 'mdm-1',
        jailbroken: true,
        deviceTrustTier: 'HIGH',
        complianceStatus: 'NON_COMPLIANT',
        complianceDetails: { failed: ['firewall'] },
      };

      await service.recordDevicePosture(
        'sess-1',
        'realm-1',
        'user-1',
        'fp',
        posture,
      );

      expect(prisma.devicePostureRecord.create).toHaveBeenCalledWith({
        data: {
          sessionId: 'sess-1',
          realmId: 'realm-1',
          userId: 'user-1',
          deviceFingerprint: 'fp',
          ...posture,
        },
      });
    });
  });
});
