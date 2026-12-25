import { NotFoundException } from '@nestjs/common';
import { SessionRiskController } from './session-risk.controller.js';

const NOW = new Date('2026-06-30T12:00:00.000Z');
const SINCE = new Date('2026-05-31T12:00:00.000Z');
const REALM = { id: 'realm-1', name: 'acme' };

describe('SessionRiskController', () => {
  let controller: SessionRiskController;
  let prisma: any;
  let evaluator: { evaluateSessionNow: jest.Mock };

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
      sessionRiskProfile: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      continuousRiskEvent: { findMany: jest.fn().mockResolvedValue([]) },
      session: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    evaluator = {
      evaluateSessionNow: jest.fn().mockResolvedValue({ riskScore: 12 }),
    };
    controller = new SessionRiskController(prisma, evaluator as any);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    [
      'listSessionProfiles',
      (c: SessionRiskController) => c.listSessionProfiles('nope'),
    ],
    ['getDashboard', (c: SessionRiskController) => c.getDashboard('nope')],
    [
      'getSessionProfile',
      (c: SessionRiskController) => c.getSessionProfile('nope', 's-1'),
    ],
    [
      'triggerReevaluation',
      (c: SessionRiskController) => c.triggerReevaluation('nope', 's-1'),
    ],
  ])('%s throws NotFound for an unknown realm', async (_, call) => {
    await expect(call(controller)).rejects.toThrow(
      new NotFoundException("Realm 'nope' not found"),
    );
    expect(prisma.sessionRiskProfile.findFirst).not.toHaveBeenCalled();
    expect(prisma.sessionRiskProfile.findMany).not.toHaveBeenCalled();
    expect(evaluator.evaluateSessionNow).not.toHaveBeenCalled();
  });

  describe('listSessionProfiles', () => {
    it('defaults to the realm scope, offset 0 and 50 items', async () => {
      prisma.sessionRiskProfile.count.mockResolvedValue(3);

      await expect(controller.listSessionProfiles('acme')).resolves.toEqual({
        items: [],
        total: 3,
        first: 0,
        max: 50,
      });
      expect(prisma.sessionRiskProfile.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        orderBy: { riskScore: 'desc' },
        skip: 0,
        take: 50,
      });
    });

    it('applies all filters and pages with first/max', async () => {
      await controller.listSessionProfiles('acme', 'user-1', 'HIGH', 'true', {
        first: 10,
        max: 200,
      });

      const where = {
        realmId: 'realm-1',
        userId: 'user-1',
        riskLevel: 'HIGH',
        stepUpRequired: true,
      };
      expect(prisma.sessionRiskProfile.findMany).toHaveBeenCalledWith({
        where,
        orderBy: { riskScore: 'desc' },
        skip: 10,
        take: 200,
      });
      expect(prisma.sessionRiskProfile.count).toHaveBeenCalledWith({ where });
    });

    it('treats any stepUpRequired other than "true" as false', async () => {
      await controller.listSessionProfiles('acme', undefined, undefined, '1');
      expect(prisma.sessionRiskProfile.findMany.mock.calls[0][0].where).toEqual(
        { realmId: 'realm-1', stepUpRequired: false },
      );
    });
  });

  describe('getDashboard', () => {
    it('returns neutral defaults without activity', async () => {
      await expect(controller.getDashboard('acme')).resolves.toEqual({
        period: { from: SINCE, to: NOW },
        activeSessions: 0,
        totalEvaluations: 0,
        stepUpRequired: 0,
        sessionsTerminated: 0,
        avgRiskScore: 0,
        avgTrustScore: 100,
        distribution: { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 },
        trend: [],
      });
    });

    it('counts step-up and terminated sessions from the profiles', async () => {
      prisma.sessionRiskProfile.count.mockImplementation(
        ({
          where,
        }: {
          where: { stepUpRequired?: boolean; terminateSession?: boolean };
        }) => {
          if (where.stepUpRequired) return Promise.resolve(4);
          if (where.terminateSession) return Promise.resolve(1);
          return Promise.resolve(12);
        },
      );

      const result = await controller.getDashboard('acme');

      expect(result.stepUpRequired).toBe(4);
      expect(result.sessionsTerminated).toBe(1);
      expect(result.activeSessions).toBe(12);
      expect(prisma.continuousRiskEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { realmId: 'realm-1', evaluatedAt: { gte: SINCE } },
        }),
      );
    });

    it('builds averages, distribution and a sorted daily trend', async () => {
      prisma.continuousRiskEvent.findMany.mockResolvedValue([
        {
          riskScoreAfter: 90,
          trustScoreAfter: 10,
          action: 'TERMINATE_SESSION',
          evaluatedAt: new Date('2026-06-20T01:00:00Z'),
        },
        {
          riskScoreAfter: 60,
          trustScoreAfter: 40,
          action: 'STEP_UP_REQUIRED',
          evaluatedAt: new Date('2026-06-19T01:00:00Z'),
        },
        {
          riskScoreAfter: 61,
          trustScoreAfter: 39,
          action: 'STEP_UP_REQUIRED',
          evaluatedAt: new Date('2026-06-19T05:00:00Z'),
        },
      ]);
      prisma.sessionRiskProfile.groupBy.mockResolvedValue([
        { riskLevel: 'CRITICAL', _count: { id: 2 } },
        { riskLevel: 'MEDIUM', _count: { id: 6 } },
        { riskLevel: 'UNKNOWN', _count: { id: 9 } },
      ]);

      const result = await controller.getDashboard('acme');

      expect(result.totalEvaluations).toBe(3);
      expect(result.avgRiskScore).toBe(70); // 211 / 3 = 70.33
      expect(result.avgTrustScore).toBe(30); // 89 / 3 = 29.67
      expect(result.distribution).toEqual({
        LOW: 0,
        MEDIUM: 6,
        HIGH: 0,
        CRITICAL: 2,
      });
      expect(result.trend).toEqual([
        { date: '2026-06-19', total: 2, stepUp: 2, terminate: 0 },
        { date: '2026-06-20', total: 1, stepUp: 0, terminate: 1 },
      ]);
    });
  });

  describe('getSessionProfile', () => {
    it('throws NotFound when the profile is not in the realm', async () => {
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

    it('returns the profile with its 20 latest events', async () => {
      const profile = { sessionId: 's-1' };
      const recentEvents = [{ id: 'e-1' }];
      prisma.sessionRiskProfile.findFirst.mockResolvedValue(profile);
      prisma.continuousRiskEvent.findMany.mockResolvedValue(recentEvents);

      await expect(
        controller.getSessionProfile('acme', 's-1'),
      ).resolves.toEqual({ profile, recentEvents });
      expect(prisma.continuousRiskEvent.findMany).toHaveBeenCalledWith({
        where: { sessionId: 's-1' },
        orderBy: { evaluatedAt: 'desc' },
        take: 20,
      });
    });
  });

  describe('triggerReevaluation', () => {
    it('refuses a session that is not in the realm', async () => {
      await expect(
        controller.triggerReevaluation('acme', 's-other'),
      ).rejects.toThrow(new NotFoundException("Session 's-other' not found"));
      // A session's realm is its user's (sessions.realm_id is left empty).
      expect(prisma.session.findFirst).toHaveBeenCalledWith({
        where: { id: 's-other', user: { realmId: 'realm-1' } },
        select: { id: true },
      });
      expect(evaluator.evaluateSessionNow).not.toHaveBeenCalled();
    });

    it('re-evaluates a session of the realm and returns the evaluator result', async () => {
      prisma.session.findFirst.mockResolvedValue({ id: 's-1' });

      await expect(
        controller.triggerReevaluation('acme', 's-1'),
      ).resolves.toEqual({ riskScore: 12 });
      expect(evaluator.evaluateSessionNow).toHaveBeenCalledWith(
        's-1',
        'Manual re-evaluation triggered via admin API',
        'MANUAL',
      );
    });

    it('evaluates a session that has no risk profile yet (the evaluator creates it)', async () => {
      prisma.session.findFirst.mockResolvedValue({ id: 's-1' });
      prisma.sessionRiskProfile.findFirst.mockResolvedValue(null);

      await expect(
        controller.triggerReevaluation('acme', 's-1'),
      ).resolves.toEqual({ riskScore: 12 });
      expect(evaluator.evaluateSessionNow).toHaveBeenCalled();
    });
  });
});
