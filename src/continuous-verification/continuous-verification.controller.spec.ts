import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  ContinuousVerificationController,
  typingFields,
} from './continuous-verification.controller.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const REALM = { id: 'realm-1', name: 'acme' };

describe('ContinuousVerificationController', () => {
  let controller: ContinuousVerificationController;
  let prisma: any;
  let riskAssessment: { recordDevicePosture: jest.Mock };
  let devicePosture: Record<string, jest.Mock>;
  let networkContext: { captureNetworkContext: jest.Mock };
  let behavioralBiometrics: { recordSample: jest.Mock };

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    prisma = {
      realm: {
        findUnique: jest
          .fn()
          .mockImplementation(({ where }) =>
            Promise.resolve(where.name === 'acme' ? REALM : null),
          ),
      },
      user: { findFirst: jest.fn().mockResolvedValue({ id: 'user-1' }) },
      session: {
        findFirst: jest.fn().mockResolvedValue({ userId: 'user-1' }),
      },
      continuousRiskEvent: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
      },
      sessionRiskProfile: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      devicePostureRecord: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      networkContextRecord: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      behavioralBiometricProfile: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      behavioralSample: { findMany: jest.fn().mockResolvedValue([]) },
    };
    riskAssessment = {
      recordDevicePosture: jest.fn().mockResolvedValue(undefined),
    };
    devicePosture = {};
    networkContext = {
      captureNetworkContext: jest.fn().mockResolvedValue(undefined),
    };
    behavioralBiometrics = {
      recordSample: jest.fn().mockResolvedValue(undefined),
    };

    controller = new ContinuousVerificationController(
      prisma,
      riskAssessment as any,
      devicePosture as any,
      networkContext as any,
      behavioralBiometrics as any,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // ── Realm guard ────────────────────────────────────────────────────────────

  describe('unknown realm', () => {
    const calls: Array<[string, (c: ContinuousVerificationController) => any]> =
      [
        ['listRiskEvents', (c) => c.listRiskEvents('nope')],
        ['getDashboard', (c) => c.getDashboard('nope')],
        ['getRiskEvent', (c) => c.getRiskEvent('nope', 'e-1')],
        ['listSessionProfiles', (c) => c.listSessionProfiles('nope')],
        ['getSessionProfile', (c) => c.getSessionProfile('nope', 's-1')],
        ['getDevicePosture', (c) => c.getDevicePosture('nope', 's-1')],
        ['getNetworkContext', (c) => c.getNetworkContext('nope', 's-1')],
        [
          'getBehavioralBiometrics',
          (c) => c.getBehavioralBiometrics('nope', 'user-1'),
        ],
        ['getUserRiskSummary', (c) => c.getUserRiskSummary('nope', 'user-1')],
        [
          'recordDevicePosture',
          (c) =>
            c.recordDevicePosture('nope', {
              sessionId: 's-1',
              realmId: 'realm-1',
              userId: 'user-1',
              deviceFingerprint: 'fp',
            }),
        ],
        [
          'recordBehavioralSamples',
          (c) =>
            c.recordBehavioralSamples('nope', {
              sessionId: 's-1',
              samples: [],
            }),
        ],
        [
          'recordNetworkContext',
          (c) =>
            c.recordNetworkContext('nope', {
              sessionId: 's-1',
              ipAddress: '1.2.3.4',
            }),
        ],
      ];

    it.each(calls)(
      '%s throws NotFound and touches no data',
      async (_, call) => {
        await expect(call(controller)).rejects.toThrow(
          new NotFoundException("Realm 'nope' not found"),
        );
        expect(prisma.realm.findUnique).toHaveBeenCalledWith({
          where: { name: 'nope' },
          select: { id: true, name: true },
        });
        expect(prisma.session.findFirst).not.toHaveBeenCalled();
        expect(prisma.user.findFirst).not.toHaveBeenCalled();
        expect(prisma.continuousRiskEvent.findMany).not.toHaveBeenCalled();
        expect(riskAssessment.recordDevicePosture).not.toHaveBeenCalled();
        expect(behavioralBiometrics.recordSample).not.toHaveBeenCalled();
        expect(networkContext.captureNetworkContext).not.toHaveBeenCalled();
      },
    );
  });

  // ── Risk events ────────────────────────────────────────────────────────────

  describe('listRiskEvents', () => {
    it('scopes to the realm only when no filter is given', async () => {
      const items = [{ id: 'e-1' }];
      prisma.continuousRiskEvent.findMany.mockResolvedValue(items);
      prisma.continuousRiskEvent.count.mockResolvedValue(7);

      const result = await controller.listRiskEvents('acme');

      expect(result).toEqual({ items, total: 7, first: 0, max: 50 });
      expect(prisma.continuousRiskEvent.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        orderBy: { evaluatedAt: 'desc' },
        skip: 0,
        take: 50,
      });
      expect(prisma.continuousRiskEvent.count).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
      });
    });

    it('applies every filter, maps riskLevel to riskLevelAfter and pages with first/max', async () => {
      // max over 200 never gets here: @Pagination refuses it with a 400.
      const result = await controller.listRiskEvents(
        'acme',
        'user-1',
        's-1',
        'NOTIFY',
        'HIGH',
        { first: 20, max: 150 },
      );

      const where = {
        realmId: 'realm-1',
        userId: 'user-1',
        sessionId: 's-1',
        action: 'NOTIFY',
        riskLevelAfter: 'HIGH',
      };
      expect(prisma.continuousRiskEvent.findMany).toHaveBeenCalledWith({
        where,
        orderBy: { evaluatedAt: 'desc' },
        skip: 20,
        take: 150,
      });
      expect(prisma.continuousRiskEvent.count).toHaveBeenCalledWith({ where });
      expect(result.max).toBe(150);
      expect(result.first).toBe(20);
    });
  });

  describe('getRiskEvent', () => {
    it('looks the event up within the realm and returns it', async () => {
      const event = { id: 'e-1', realmId: 'realm-1' };
      prisma.continuousRiskEvent.findFirst.mockResolvedValue(event);

      await expect(controller.getRiskEvent('acme', 'e-1')).resolves.toBe(event);
      expect(prisma.continuousRiskEvent.findFirst).toHaveBeenCalledWith({
        where: { id: 'e-1', realmId: 'realm-1' },
      });
    });

    it("throws NotFound for an event that isn't in the realm", async () => {
      await expect(controller.getRiskEvent('acme', 'e-x')).rejects.toThrow(
        new NotFoundException("Continuous risk event 'e-x' not found"),
      );
    });
  });

  // ── Dashboard ──────────────────────────────────────────────────────────────

  describe('getDashboard', () => {
    const since = new Date('2026-05-31T12:00:00.000Z');

    it('returns neutral defaults for a realm without activity', async () => {
      const result = await controller.getDashboard('acme');

      expect(result).toEqual({
        period: { from: since, to: NOW },
        activeSessions: 0,
        totalEvaluations: 0,
        stepUpTriggered: 0,
        sessionsTerminated: 0,
        avgRiskScore: 0,
        avgTrustScore: 100,
        distribution: { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 },
        trend: [],
      });
    });

    it('queries the last 30 days of the realm', async () => {
      await controller.getDashboard('acme');

      expect(prisma.continuousRiskEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { realmId: 'realm-1', evaluatedAt: { gte: since } },
          orderBy: { evaluatedAt: 'asc' },
        }),
      );
      expect(prisma.continuousRiskEvent.count).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          action: 'STEP_UP_REQUIRED',
          evaluatedAt: { gte: since },
        },
      });
      expect(prisma.continuousRiskEvent.count).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          action: 'TERMINATE_SESSION',
          evaluatedAt: { gte: since },
        },
      });
      expect(prisma.sessionRiskProfile.count).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
      });
      expect(prisma.sessionRiskProfile.groupBy).toHaveBeenCalledWith({
        by: ['riskLevel'],
        where: { realmId: 'realm-1' },
        _count: { id: true },
      });
    });

    it('aggregates averages, distribution and a date-sorted daily trend', async () => {
      prisma.continuousRiskEvent.findMany.mockResolvedValue([
        {
          riskScoreAfter: 80,
          trustScoreAfter: 20,
          action: 'TERMINATE_SESSION',
          evaluatedAt: new Date('2026-06-29T23:59:00Z'),
        },
        {
          riskScoreAfter: 10,
          trustScoreAfter: 90,
          action: 'NO_ACTION',
          evaluatedAt: new Date('2026-06-28T08:00:00Z'),
        },
        {
          riskScoreAfter: 55,
          trustScoreAfter: 45,
          action: 'STEP_UP_REQUIRED',
          evaluatedAt: new Date('2026-06-28T09:00:00Z'),
        },
      ]);
      prisma.continuousRiskEvent.count
        .mockResolvedValueOnce(4) // step-up
        .mockResolvedValueOnce(2); // terminate
      prisma.sessionRiskProfile.count.mockResolvedValue(9);
      prisma.sessionRiskProfile.groupBy.mockResolvedValue([
        { riskLevel: 'LOW', _count: { id: 5 } },
        { riskLevel: 'HIGH', _count: { id: 3 } },
        { riskLevel: 'BOGUS', _count: { id: 1 } },
      ]);

      const result = await controller.getDashboard('acme');

      expect(result.activeSessions).toBe(9);
      expect(result.totalEvaluations).toBe(3);
      expect(result.stepUpTriggered).toBe(4);
      expect(result.sessionsTerminated).toBe(2);
      expect(result.avgRiskScore).toBe(48); // 145 / 3 = 48.33
      expect(result.avgTrustScore).toBe(52); // 155 / 3 = 51.67
      expect(result.distribution).toEqual({
        LOW: 5,
        MEDIUM: 0,
        HIGH: 3,
        CRITICAL: 0,
      });
      expect(result.trend).toEqual([
        { date: '2026-06-28', total: 2, stepUp: 1, terminate: 0 },
        { date: '2026-06-29', total: 1, stepUp: 0, terminate: 1 },
      ]);
    });
  });

  // ── Session risk profiles ──────────────────────────────────────────────────

  describe('listSessionProfiles', () => {
    it('filters by user and risk level, ordered by risk score', async () => {
      prisma.sessionRiskProfile.count.mockResolvedValue(1);
      const result = await controller.listSessionProfiles(
        'acme',
        'user-1',
        'CRITICAL',
        undefined,
        { first: 5, max: 200 },
      );

      const where = {
        realmId: 'realm-1',
        userId: 'user-1',
        riskLevel: 'CRITICAL',
      };
      expect(prisma.sessionRiskProfile.findMany).toHaveBeenCalledWith({
        where,
        orderBy: { riskScore: 'desc' },
        skip: 5,
        take: 200,
      });
      expect(prisma.sessionRiskProfile.count).toHaveBeenCalledWith({ where });
      expect(result).toEqual({ items: [], total: 1, first: 5, max: 200 });
    });

    it.each([
      ['true', true],
      ['false', false],
      ['yes', false],
    ])('stepUpRequired=%s filters on %s', async (raw, expected) => {
      await controller.listSessionProfiles('acme', undefined, undefined, raw);
      expect(prisma.sessionRiskProfile.findMany.mock.calls[0][0].where).toEqual(
        { realmId: 'realm-1', stepUpRequired: expected },
      );
    });

    it('does not filter on stepUpRequired when it is absent', async () => {
      await controller.listSessionProfiles('acme');
      expect(prisma.sessionRiskProfile.findMany.mock.calls[0][0].where).toEqual(
        { realmId: 'realm-1' },
      );
    });
  });

  describe('getSessionProfile', () => {
    it("throws NotFound when the session's profile is not in the realm", async () => {
      await expect(controller.getSessionProfile('acme', 's-1')).rejects.toThrow(
        new NotFoundException(
          "Session risk profile for session 's-1' not found",
        ),
      );
      expect(prisma.sessionRiskProfile.findFirst).toHaveBeenCalledWith({
        where: { sessionId: 's-1', realmId: 'realm-1' },
      });
      expect(prisma.continuousRiskEvent.findMany).not.toHaveBeenCalled();
    });

    it('returns the profile with its 10 most recent events', async () => {
      const profile = { sessionId: 's-1', riskScore: 40 };
      const recentEvents = [{ id: 'e-2' }, { id: 'e-1' }];
      prisma.sessionRiskProfile.findFirst.mockResolvedValue(profile);
      prisma.continuousRiskEvent.findMany.mockResolvedValue(recentEvents);

      await expect(
        controller.getSessionProfile('acme', 's-1'),
      ).resolves.toEqual({ profile, recentEvents });
      expect(prisma.continuousRiskEvent.findMany).toHaveBeenCalledWith({
        where: { sessionId: 's-1' },
        orderBy: { evaluatedAt: 'desc' },
        take: 10,
      });
    });
  });

  // ── Device posture / network context reads ─────────────────────────────────

  describe('getDevicePosture', () => {
    it('throws NotFound when the session has no posture records in the realm', async () => {
      await expect(controller.getDevicePosture('acme', 's-1')).rejects.toThrow(
        new NotFoundException("No device posture records for session 's-1'"),
      );
      expect(prisma.devicePostureRecord.findMany).toHaveBeenCalledWith({
        where: { sessionId: 's-1', realmId: 'realm-1' },
        orderBy: { reportedAt: 'desc' },
        take: 50,
      });
    });

    it('returns the records', async () => {
      const records = [{ id: 'p-1' }];
      prisma.devicePostureRecord.findMany.mockResolvedValue(records);
      await expect(controller.getDevicePosture('acme', 's-1')).resolves.toBe(
        records,
      );
    });

    it('can retrieve records after the default window', async () => {
      const records = [{ id: 'p-51' }];
      prisma.devicePostureRecord.findMany.mockResolvedValue(records);

      await expect(
        controller.getDevicePosture('acme', 's-1', { first: 50, max: 1 }),
      ).resolves.toBe(records);
      expect(prisma.devicePostureRecord.findMany).toHaveBeenCalledWith({
        where: { sessionId: 's-1', realmId: 'realm-1' },
        orderBy: [{ reportedAt: 'desc' }, { id: 'asc' }],
        skip: 50,
        take: 1,
      });
    });
  });

  describe('getNetworkContext', () => {
    it('throws NotFound when the session has no network records in the realm', async () => {
      await expect(controller.getNetworkContext('acme', 's-1')).rejects.toThrow(
        new NotFoundException("No network context records for session 's-1'"),
      );
      expect(prisma.networkContextRecord.findMany).toHaveBeenCalledWith({
        where: { sessionId: 's-1', realmId: 'realm-1' },
        orderBy: { capturedAt: 'desc' },
        take: 50,
      });
    });

    it('returns the records', async () => {
      const records = [{ id: 'n-1' }];
      prisma.networkContextRecord.findMany.mockResolvedValue(records);
      await expect(controller.getNetworkContext('acme', 's-1')).resolves.toBe(
        records,
      );
    });

    it('returns an empty page after the end of an existing history', async () => {
      prisma.networkContextRecord.count.mockResolvedValue(1);

      await expect(
        controller.getNetworkContext('acme', 's-1', { first: 1, max: 1 }),
      ).resolves.toEqual([]);
      expect(prisma.networkContextRecord.count).toHaveBeenCalledWith({
        where: { sessionId: 's-1', realmId: 'realm-1' },
      });
    });
  });

  // ── Behavioral biometrics / user summary reads ─────────────────────────────

  describe('getBehavioralBiometrics', () => {
    it('throws NotFound for a user of another realm, before reading the profile', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(
        controller.getBehavioralBiometrics('acme', 'user-x'),
      ).rejects.toThrow(new NotFoundException("User 'user-x' not found"));
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: { id: 'user-x', realmId: 'realm-1' },
        select: { id: true },
      });
      expect(
        prisma.behavioralBiometricProfile.findUnique,
      ).not.toHaveBeenCalled();
    });

    it('throws NotFound when the user has no profile', async () => {
      await expect(
        controller.getBehavioralBiometrics('acme', 'user-1'),
      ).rejects.toThrow(
        new NotFoundException(
          "Behavioral biometrics profile for user 'user-1' not found",
        ),
      );
      expect(prisma.behavioralSample.findMany).not.toHaveBeenCalled();
    });

    it('returns the profile with the 50 latest samples', async () => {
      const profile = { userId: 'user-1', sampleCount: 12 };
      const recentSamples = [{ id: 'b-1' }];
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(profile);
      prisma.behavioralSample.findMany.mockResolvedValue(recentSamples);

      await expect(
        controller.getBehavioralBiometrics('acme', 'user-1'),
      ).resolves.toEqual({ profile, recentSamples });
      expect(prisma.behavioralSample.findMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        orderBy: { collectedAt: 'desc' },
        take: 50,
      });
    });
  });

  describe('getUserRiskSummary', () => {
    it('throws NotFound for a user of another realm', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(
        controller.getUserRiskSummary('acme', 'user-x'),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.sessionRiskProfile.findMany).not.toHaveBeenCalled();
    });

    it('summarises an inactive user', async () => {
      await expect(
        controller.getUserRiskSummary('acme', 'user-1'),
      ).resolves.toEqual({
        userId: 'user-1',
        activeSessions: 0,
        highRiskSessions: 0,
        activeStepUps: 0,
        avgRiskScore: 0,
        recentEventsCount: 0,
        behavioralProfile: null,
        recentSamplesCount: 0,
      });
    });

    it('counts HIGH and CRITICAL sessions, pending step-ups and averages recent risk', async () => {
      prisma.sessionRiskProfile.findMany.mockResolvedValue([
        { riskLevel: 'LOW', stepUpRequired: false },
        { riskLevel: 'MEDIUM', stepUpRequired: true },
        { riskLevel: 'HIGH', stepUpRequired: true },
        { riskLevel: 'CRITICAL', stepUpRequired: false },
      ]);
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue({
        sampleCount: 30,
        modelConfidence: 0.8,
        anomalyThreshold: 2.5,
        avgTypingSpeed: 4, // not exposed
      });
      prisma.continuousRiskEvent.findMany.mockResolvedValue([
        { riskScoreAfter: 10 },
        { riskScoreAfter: 21 },
      ]);
      prisma.behavioralSample.findMany.mockResolvedValue([{}, {}, {}]);

      const result = await controller.getUserRiskSummary('acme', 'user-1');

      expect(result).toEqual({
        userId: 'user-1',
        activeSessions: 4,
        highRiskSessions: 2,
        activeStepUps: 2,
        avgRiskScore: 16, // 15.5 rounded
        recentEventsCount: 2,
        behavioralProfile: {
          sampleCount: 30,
          modelConfidence: 0.8,
          anomalyThreshold: 2.5,
        },
        recentSamplesCount: 3,
      });
      expect(prisma.sessionRiskProfile.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', userId: 'user-1' },
      });
      expect(prisma.continuousRiskEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            realmId: 'realm-1',
            userId: 'user-1',
            evaluatedAt: { gte: new Date('2026-05-31T12:00:00.000Z') },
          },
          take: 100,
        }),
      );
    });
  });

  // ── SDK: device posture ────────────────────────────────────────────────────

  describe('recordDevicePosture', () => {
    const body = {
      sessionId: 's-1',
      realmId: 'ignored-realm',
      userId: 'user-1',
      deviceFingerprint: 'fp-1',
    };

    it('records posture for the session user and the URL realm, normalising dates', async () => {
      const result = await controller.recordDevicePosture('acme', {
        ...body,
        osType: 'windows',
        osVersion: '11',
        lastUpdateDate: '2026-06-01T00:00:00.000Z',
        diskEncrypted: true,
        screenLockEnabled: true,
        jailbroken: false,
        complianceDetails: { a: 1 },
      });

      expect(result).toEqual({ success: true, recordedAt: NOW.toISOString() });
      expect(prisma.session.findFirst).toHaveBeenCalledWith({
        where: { id: 's-1', user: { realmId: 'realm-1' } },
        select: { userId: true },
      });
      expect(riskAssessment.recordDevicePosture).toHaveBeenCalledWith(
        's-1',
        'realm-1', // not body.realmId
        'user-1',
        'fp-1',
        expect.objectContaining({
          osType: 'windows',
          osVersion: '11',
          securityPatchLevel: null,
          lastUpdateDate: new Date('2026-06-01T00:00:00.000Z'),
          diskEncrypted: true,
          screenLockEnabled: true,
          jailbroken: false,
          complianceDetails: { a: 1 },
        }),
      );
    });

    it('passes a null lastUpdateDate when none is reported', async () => {
      await controller.recordDevicePosture('acme', {
        ...body,
        securityPatchLevel: '2026-05',
      });
      const posture = riskAssessment.recordDevicePosture.mock.calls[0][4];
      expect(posture.lastUpdateDate).toBeNull();
      expect(posture.securityPatchLevel).toBe('2026-05');
    });

    it('takes the user from the session when the body omits userId', async () => {
      prisma.session.findFirst.mockResolvedValue({ userId: 'user-7' });
      await controller.recordDevicePosture('acme', {
        sessionId: 's-1',
        realmId: 'realm-1',
        deviceFingerprint: 'fp-1',
      } as any);

      expect(riskAssessment.recordDevicePosture.mock.calls[0][2]).toBe(
        'user-7',
      );
    });

    it('rejects a userId that does not own the session', async () => {
      prisma.session.findFirst.mockResolvedValue({ userId: 'user-2' });

      await expect(
        controller.recordDevicePosture('acme', body),
      ).rejects.toThrow(
        new BadRequestException('userId does not match the session'),
      );
      expect(riskAssessment.recordDevicePosture).not.toHaveBeenCalled();
    });

    it('throws NotFound for a session outside the realm', async () => {
      prisma.session.findFirst.mockResolvedValue(null);

      await expect(
        controller.recordDevicePosture('acme', body),
      ).rejects.toThrow(new NotFoundException('Session not found'));
      expect(riskAssessment.recordDevicePosture).not.toHaveBeenCalled();
    });

    it.each([
      ['missing', undefined],
      ['empty', ''],
      ['non-string', 42],
    ])(
      'throws NotFound without querying for a %s sessionId',
      async (_, sessionId) => {
        await expect(
          controller.recordDevicePosture('acme', {
            ...body,
            sessionId: sessionId as any,
          }),
        ).rejects.toThrow(new NotFoundException('Session not found'));
        expect(prisma.session.findFirst).not.toHaveBeenCalled();
      },
    );
  });

  // ── SDK: behavioral samples ────────────────────────────────────────────────

  describe('recordBehavioralSamples', () => {
    it.each([
      { interactionType: 'other' },
      { interactionType: 'scroll', scrollVelocity: 'fast' },
      { interactionType: 'pointer', velocity: Infinity },
    ])(
      'rejects an invalid sample %j before recording the batch',
      async (badSample) => {
        await expect(
          controller.recordBehavioralSamples('acme', {
            sessionId: 's-1',
            samples: [{ interactionType: 'typing' }, badSample as any],
          }),
        ).rejects.toThrow(/samples\[1\]/);
        expect(behavioralBiometrics.recordSample).not.toHaveBeenCalled();
      },
    );

    it('forwards scrollVelocity only for scroll, including zero', async () => {
      await controller.recordBehavioralSamples('acme', {
        sessionId: 's-1',
        samples: [
          { interactionType: 'scroll', scrollVelocity: 0, velocity: 20 },
          { interactionType: 'scroll', scrollVelocity: 320 },
          { interactionType: 'pointer', scrollVelocity: 999, velocity: 50 },
        ],
      });
      expect(
        behavioralBiometrics.recordSample.mock.calls.map(
          ([sample]) => sample.velocity,
        ),
      ).toEqual([0, 320, 50]);
    });

    it('records each sample for the session user, mapping SDK fields', async () => {
      const result = await controller.recordBehavioralSamples('acme', {
        sessionId: 's-1',
        samples: [
          {
            // as the SDK documents it: a 1.8 s burst of 12 key presses
            interactionType: 'typing',
            burstLength: 1800,
            eventCount: 12,
            latency: 150,
            hasErrors: true,
            collectedAt: '2026-06-30T11:00:00.000Z',
          },
          {
            interactionType: 'pointer',
            velocity: 300,
            variance: 7,
            burstLength: null,
            hasErrors: false,
          },
        ],
      });

      expect(result).toEqual({
        success: true,
        recordedCount: 2,
        recordedAt: NOW.toISOString(),
      });
      expect(behavioralBiometrics.recordSample).toHaveBeenNthCalledWith(1, {
        sessionId: 's-1',
        userId: 'user-1',
        realmId: 'realm-1',
        interactionType: 'typing',
        timestamp: new Date('2026-06-30T11:00:00.000Z'),
        duration: 1800, // the SDK's burstLength is the burst's duration
        burstLength: 12, // stored as characters: the SDK's eventCount
        velocity: undefined,
        errorCount: 1,
      });
      expect(behavioralBiometrics.recordSample).toHaveBeenNthCalledWith(2, {
        sessionId: 's-1',
        userId: 'user-1',
        realmId: 'realm-1',
        interactionType: 'pointer',
        timestamp: NOW, // no collectedAt -> server time
        velocity: 300, // the SDK's pointer variance is not stored
      });
      const pointer = behavioralBiometrics.recordSample.mock.calls[1][0];
      expect(pointer).not.toHaveProperty('acceleration');
      expect(pointer).not.toHaveProperty('errorCount');
    });

    it('accepts an empty batch', async () => {
      const result = await controller.recordBehavioralSamples('acme', {
        sessionId: 's-1',
        samples: [],
      });
      expect(result.recordedCount).toBe(0);
      expect(behavioralBiometrics.recordSample).not.toHaveBeenCalled();
    });

    it('throws NotFound for a session outside the realm and records nothing', async () => {
      prisma.session.findFirst.mockResolvedValue(null);

      await expect(
        controller.recordBehavioralSamples('acme', {
          sessionId: 's-other',
          samples: [{ interactionType: 'typing' }],
        }),
      ).rejects.toThrow(new NotFoundException('Session not found'));
      expect(behavioralBiometrics.recordSample).not.toHaveBeenCalled();
    });

    it('rejects a body without samples with BadRequest', async () => {
      await expect(
        controller.recordBehavioralSamples('acme', {
          sessionId: 's-1',
        } as any),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── SDK: network context ───────────────────────────────────────────────────

  describe('recordNetworkContext', () => {
    it('captures the context for the session user when an IP is given', async () => {
      prisma.session.findFirst.mockResolvedValue({ userId: 'user-3' });

      const result = await controller.recordNetworkContext('acme', {
        sessionId: 's-1',
        ipAddress: '203.0.113.9',
        vpnDetected: true,
      });

      expect(result).toEqual({ success: true, recordedAt: NOW.toISOString() });
      expect(networkContext.captureNetworkContext).toHaveBeenCalledWith(
        's-1',
        'realm-1',
        'user-3',
        '203.0.113.9',
        { vpnDetected: true },
      );
    });

    it.each([
      {},
      { ipAddress: null },
      { ipAddress: 'invalid' },
      { ipAddress: '::1', latitude: 30 },
      { ipAddress: '::1', latitude: 91, longitude: 1 },
      { ipAddress: '::1', vpnDetected: 'true' },
      { ipAddress: '::1', city: 123 },
    ])('rejects invalid network input %j', async (fields) => {
      await expect(
        controller.recordNetworkContext('acme', {
          sessionId: 's-1',
          ...fields,
        } as any),
      ).rejects.toThrow(BadRequestException);
      expect(networkContext.captureNetworkContext).not.toHaveBeenCalled();
    });

    it('throws NotFound for a session outside the realm', async () => {
      prisma.session.findFirst.mockResolvedValue(null);
      await expect(
        controller.recordNetworkContext('acme', {
          sessionId: 's-1',
          ipAddress: '203.0.113.9',
        }),
      ).rejects.toThrow(new NotFoundException('Session not found'));
      expect(networkContext.captureNetworkContext).not.toHaveBeenCalled();
    });
  });
});

describe('typingFields: the SDK field meanings', () => {
  it.each([
    [
      'duration from burstLength, characters from eventCount, errors from hasErrors',
      {
        interactionType: 'typing',
        burstLength: 1800,
        eventCount: 12,
        latency: 150,
        hasErrors: true,
      },
      { duration: 1800, burstLength: 12, errorCount: 1 },
    ],
    [
      'hasErrors false is a reported zero',
      {
        interactionType: 'keystroke',
        burstLength: 900,
        eventCount: 6,
        hasErrors: false,
      },
      { duration: 900, burstLength: 6, errorCount: 0 },
    ],
    [
      'no eventCount: characters estimated from duration and latency',
      { interactionType: 'typing', burstLength: 1800, latency: 150 },
      { duration: 1800, burstLength: 12 },
    ],
    [
      'no duration: only the key count',
      { interactionType: 'typing', eventCount: 7 },
      { burstLength: 7 },
    ],
    [
      'bogus values are capped',
      { interactionType: 'typing', burstLength: 1e12, eventCount: 1e12 },
      { duration: 86_400_000, burstLength: 1_000_000 },
    ],
    [
      'non-positive and non-finite values are ignored',
      {
        interactionType: 'typing',
        burstLength: -5,
        eventCount: 0,
        latency: Number.NaN,
        hasErrors: undefined,
      },
      {},
    ],
    [
      'a scroll keeps burstLength as sent and nothing else',
      {
        interactionType: 'scroll',
        burstLength: 640,
        eventCount: 9,
        hasErrors: true,
      },
      { burstLength: 640 },
    ],
    [
      'a pointer sample has no typing fields',
      { interactionType: 'pointer', burstLength: null, latency: 900 },
      {},
    ],
  ])('%s', (_label, sample, expected) => {
    expect(typingFields(sample)).toEqual(expected);
  });
});
