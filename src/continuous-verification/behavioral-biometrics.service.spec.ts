import { BehavioralBiometricsService } from './behavioral-biometrics.service.js';

const T0 = new Date('2026-01-01T00:00:00.000Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

type Row = {
  interactionType: string;
  collectedAt: Date;
  duration?: number | null;
  burstLength?: number | null;
  velocity?: number | null;
  idleTime?: number | null;
  errorCount?: number | null;
};

/** Rows as the service reads them: newest first. */
const desc = (rows: Row[]) =>
  [...rows].sort((a, b) => b.collectedAt.getTime() - a.collectedAt.getTime());

describe('BehavioralBiometricsService', () => {
  let service: BehavioralBiometricsService;
  let prisma: any;

  beforeEach(() => {
    prisma = {
      behavioralSample: {
        create: jest.fn().mockResolvedValue({}),
        createMany: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn(),
        deleteMany: jest.fn(),
      },
      behavioralBiometricProfile: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    service = new BehavioralBiometricsService(prisma);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // ── Recording ──────────────────────────────────────────────────────────────

  describe('recordSample', () => {
    it('persists the sample, mapping timestamp to collectedAt and missing metrics to null', async () => {
      await service.recordSample({
        sessionId: 's-1',
        realmId: 'r-1',
        userId: 'u-1',
        interactionType: 'pointer',
        timestamp: T0,
        velocity: 250,
      });

      expect(prisma.behavioralSample.create).toHaveBeenCalledWith({
        data: {
          sessionId: 's-1',
          userId: 'u-1',
          interactionType: 'pointer',
          collectedAt: T0,
          burstLength: null,
          duration: null,
          errorCount: null,
          velocity: 250,
          acceleration: null,
        },
      });
    });

    it('persists duration and errorCount, but not idleTime (no column for it)', async () => {
      await service.recordSample({
        sessionId: 's-1',
        realmId: 'r-1',
        userId: 'u-1',
        interactionType: 'typing',
        timestamp: T0,
        duration: 1200,
        burstLength: 12,
        errorCount: 3,
        idleTime: 400,
        acceleration: 5,
      });

      const data = prisma.behavioralSample.create.mock.calls[0][0].data;
      expect(data).toEqual({
        sessionId: 's-1',
        userId: 'u-1',
        interactionType: 'typing',
        collectedAt: T0,
        burstLength: 12,
        duration: 1200,
        errorCount: 3,
        velocity: null,
        acceleration: 5,
      });
      expect(data).not.toHaveProperty('idleTime');
    });
  });

  describe('recordSamples', () => {
    it('returns 0 and writes nothing for an empty batch', async () => {
      await expect(service.recordSamples([])).resolves.toBe(0);
      expect(prisma.behavioralSample.createMany).not.toHaveBeenCalled();
    });

    it('writes the batch in one createMany and returns the created count', async () => {
      prisma.behavioralSample.createMany.mockResolvedValue({ count: 2 });

      const count = await service.recordSamples([
        {
          sessionId: 's-1',
          realmId: 'r-1',
          userId: 'u-1',
          interactionType: 'scroll',
          timestamp: at(0),
          burstLength: 300,
        },
        {
          sessionId: 's-1',
          realmId: 'r-1',
          userId: 'u-1',
          interactionType: 'pointer',
          timestamp: at(1),
          velocity: 90,
          acceleration: 4,
        },
      ]);

      expect(count).toBe(2);
      expect(prisma.behavioralSample.createMany).toHaveBeenCalledTimes(1);
      expect(prisma.behavioralSample.createMany).toHaveBeenCalledWith({
        data: [
          {
            sessionId: 's-1',
            userId: 'u-1',
            interactionType: 'scroll',
            collectedAt: at(0),
            burstLength: 300,
            velocity: undefined,
            acceleration: undefined,
          },
          {
            sessionId: 's-1',
            userId: 'u-1',
            interactionType: 'pointer',
            collectedAt: at(1),
            burstLength: undefined,
            velocity: 90,
            acceleration: 4,
          },
        ],
      });
    });
  });

  // ── Baseline reads ─────────────────────────────────────────────────────────

  describe('getBaselineProfile', () => {
    it('returns an empty baseline when the user has no profile', async () => {
      await expect(service.getBaselineProfile('u-1')).resolves.toEqual({
        avgTypingSpeed: 0,
        avgMouseSpeed: 0,
        avgMouseVariance: 0,
        avgClickFrequency: 0,
        avgErrorRate: null,
        avgSessionDuration: 0,
        avgIdleTime: 0,
        sampleCount: 0,
      });
      expect(prisma.behavioralBiometricProfile.findUnique).toHaveBeenCalledWith(
        { where: { userId: 'u-1' } },
      );
    });

    it('converts stored units (chars/s, seconds) to evaluation units (chars/min, minutes)', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue({
        avgTypingSpeed: 5,
        avgPointerSpeed: 120,
        typingVariance: 30,
        interactionFrequency: 4,
        avgSessionDuration: 900,
        sampleCount: 42,
      });

      await expect(service.getBaselineProfile('u-1')).resolves.toEqual({
        avgTypingSpeed: 300,
        avgMouseSpeed: 120,
        avgMouseVariance: 30,
        avgClickFrequency: 4,
        avgErrorRate: null, // the profile has no error data
        avgSessionDuration: 15,
        avgIdleTime: 0,
        sampleCount: 42,
      });
    });

    it('returns the stored typing error rate', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue({
        avgTypingSpeed: 5,
        avgPointerSpeed: 120,
        typingVariance: 30,
        interactionFrequency: 4,
        avgSessionDuration: 900,
        sampleCount: 42,
        avgErrorRate: 0.02,
      });
      await expect(service.getBaselineProfile('u-1')).resolves.toMatchObject({
        avgErrorRate: 0.02,
      });
    });
  });

  describe('isBaselineReliable', () => {
    it.each([
      [null, false],
      [{ sampleCount: 0 }, false],
      [{ sampleCount: 4 }, false],
      [{ sampleCount: 5 }, true],
      [{ sampleCount: 50 }, true],
    ])('profile %j -> %s (minimum is 5 samples)', async (profile, expected) => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(profile);
      await expect(service.isBaselineReliable('u-1')).resolves.toBe(expected);
    });
  });

  describe('getSampleHistory', () => {
    it('returns the windowed samples and the total count for the same window', async () => {
      const rows = [
        {
          sessionId: 's-1',
          interactionType: 'pointer',
          collectedAt: at(10),
          velocity: 10,
        },
      ];
      prisma.behavioralSample.findMany.mockResolvedValue(rows);
      prisma.behavioralSample.count.mockResolvedValue(37);

      const result = await service.getSampleHistory('u-1', T0);

      expect(result).toEqual({ samples: rows, total: 37 });
      expect(prisma.behavioralSample.findMany).toHaveBeenCalledWith({
        where: { userId: 'u-1', collectedAt: { gte: T0 } },
        orderBy: { collectedAt: 'desc' },
        take: 200,
        select: {
          sessionId: true,
          interactionType: true,
          collectedAt: true,
          velocity: true,
        },
      });
      expect(prisma.behavioralSample.count).toHaveBeenCalledWith({
        where: { userId: 'u-1', collectedAt: { gte: T0 } },
      });
    });

    it('honours a custom limit', async () => {
      prisma.behavioralSample.count.mockResolvedValue(0);
      await service.getSampleHistory('u-1', T0, 5);
      expect(prisma.behavioralSample.findMany.mock.calls[0][0].take).toBe(5);
    });
  });

  // ── Maintenance ────────────────────────────────────────────────────────────

  describe('cleanupOldSamples', () => {
    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2026-04-01T00:00:00Z'));
    });

    it('deletes samples older than 90 days by default and returns the count', async () => {
      prisma.behavioralSample.deleteMany.mockResolvedValue({ count: 12 });

      await expect(service.cleanupOldSamples()).resolves.toBe(12);
      expect(prisma.behavioralSample.deleteMany).toHaveBeenCalledWith({
        where: { collectedAt: { lt: new Date('2026-01-01T00:00:00Z') } },
      });
    });

    it('uses the given retention period and returns 0 when nothing is old', async () => {
      prisma.behavioralSample.deleteMany.mockResolvedValue({ count: 0 });

      await expect(service.cleanupOldSamples(1)).resolves.toBe(0);
      expect(prisma.behavioralSample.deleteMany).toHaveBeenCalledWith({
        where: { collectedAt: { lt: new Date('2026-03-31T00:00:00Z') } },
      });
    });
  });

  describe('resetBaseline', () => {
    it("deletes the user's profile", async () => {
      await service.resetBaseline('u-1');
      expect(prisma.behavioralBiometricProfile.deleteMany).toHaveBeenCalledWith(
        { where: { userId: 'u-1' } },
      );
    });
  });

  // ── Baseline learning ──────────────────────────────────────────────────────

  describe('updateBaseline', () => {
    const NOW = new Date('2026-02-01T00:00:00Z');

    /** Five pointer samples, one minute apart, at the given speed. */
    const pointerRows = (velocity: number) =>
      desc(
        [0, 60, 120, 180, 240].map((s) => ({
          interactionType: 'pointer',
          collectedAt: at(s),
          velocity,
        })),
      );

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(NOW);
    });

    it('reads at most maxSamples samples of the last 30 days', async () => {
      await service.updateBaseline('u-1', 'r-1', 25);

      expect(prisma.behavioralSample.findMany).toHaveBeenCalledWith({
        where: {
          userId: 'u-1',
          collectedAt: { gte: new Date('2026-01-02T00:00:00Z') },
        },
        orderBy: { collectedAt: 'desc' },
        take: 25,
      });
    });

    it('defaults to 100 samples', async () => {
      await service.updateBaseline('u-1', 'r-1');
      expect(prisma.behavioralSample.findMany.mock.calls[0][0].take).toBe(100);
    });

    it('refuses to learn from fewer than 5 samples and persists nothing', async () => {
      prisma.behavioralSample.findMany.mockResolvedValue(
        pointerRows(100).slice(0, 4),
      );

      const result = await service.updateBaseline('u-1', 'r-1');

      expect(result).toEqual({
        profile: expect.objectContaining({ sampleCount: 0 }),
        samplesUsed: 4,
        significantChange: false,
        changeReason: 'Insufficient samples for baseline update',
      });
      expect(
        prisma.behavioralBiometricProfile.findUnique,
      ).not.toHaveBeenCalled();
      expect(prisma.behavioralBiometricProfile.upsert).not.toHaveBeenCalled();
    });

    it('establishes an initial baseline with exactly 5 samples and stores it in DB units', async () => {
      prisma.behavioralSample.findMany.mockResolvedValue(pointerRows(100));

      const result = await service.updateBaseline('u-1', 'r-1');

      expect(result.samplesUsed).toBe(5);
      expect(result.significantChange).toBe(true);
      expect(result.changeReason).toBe('Initial baseline established');
      expect(result.profile).toEqual({
        avgTypingSpeed: 0,
        avgMouseSpeed: 100,
        avgMouseVariance: 0,
        // 5 interactions over 4 minutes
        avgClickFrequency: 1.25,
        avgErrorRate: null, // no typing sample reported errors
        avgSessionDuration: 4,
        avgIdleTime: 0,
        sampleCount: 5,
      });

      const stored = {
        avgTypingSpeed: 0,
        avgPointerSpeed: 100,
        typingVariance: 0,
        interactionFrequency: 1.25,
        avgSessionDuration: 240, // minutes -> seconds
        sampleCount: 5,
        avgErrorRate: null,
      };
      expect(prisma.behavioralBiometricProfile.upsert).toHaveBeenCalledWith({
        where: { userId: 'u-1' },
        create: { userId: 'u-1', realmId: 'r-1', ...stored },
        update: stored,
      });
    });

    it('stores typing speed as chars/second', async () => {
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc(
          [0, 60, 120, 180, 240].map((s) => ({
            interactionType: 'typing',
            collectedAt: at(s),
            burstLength: 10,
            duration: 1000, // 10 chars/s = 600 chars/min
          })),
        ),
      );

      const result = await service.updateBaseline('u-1', 'r-1');

      expect(result.profile.avgTypingSpeed).toBe(600);
      const call = prisma.behavioralBiometricProfile.upsert.mock.calls[0][0];
      expect(call.create.avgTypingSpeed).toBe(10);
      expect(call.update.avgTypingSpeed).toBe(10);
    });

    it('reports no significant change when speeds are unchanged', async () => {
      prisma.behavioralSample.findMany.mockResolvedValue(pointerRows(100));
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue({
        avgTypingSpeed: 0,
        avgPointerSpeed: 100,
      });

      const result = await service.updateBaseline('u-1', 'r-1');

      expect(result.significantChange).toBe(false);
      expect(result.changeReason).toBeUndefined();
      // still persisted
      expect(prisma.behavioralBiometricProfile.upsert).toHaveBeenCalled();
    });

    it('treats a pointer shift of exactly 30% as not significant', async () => {
      prisma.behavioralSample.findMany.mockResolvedValue(pointerRows(130));
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue({
        avgTypingSpeed: 0,
        avgPointerSpeed: 100,
      });

      const result = await service.updateBaseline('u-1', 'r-1');
      expect(result.significantChange).toBe(false);
    });

    it('flags a pointer increase above 30%', async () => {
      prisma.behavioralSample.findMany.mockResolvedValue(pointerRows(131));
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue({
        avgTypingSpeed: 0,
        avgPointerSpeed: 100,
      });

      const result = await service.updateBaseline('u-1', 'r-1');
      expect(result.significantChange).toBe(true);
      expect(result.changeReason).toBe('Pointer speed increased');
    });

    it('flags a pointer decrease above 30%', async () => {
      prisma.behavioralSample.findMany.mockResolvedValue(pointerRows(60));
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue({
        avgTypingSpeed: 0,
        avgPointerSpeed: 100,
      });

      const result = await service.updateBaseline('u-1', 'r-1');
      expect(result.significantChange).toBe(true);
      expect(result.changeReason).toBe('Pointer speed decreased');
    });

    it('flags a typing shift and explains both typing and pointer directions', async () => {
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc(
          [0, 60, 120, 180, 240].map((s) => ({
            interactionType: 'typing',
            collectedAt: at(s),
            burstLength: 10,
            duration: 1000, // 10 chars/s
          })),
        ),
      );
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue({
        avgTypingSpeed: 5, // chars/s
        avgPointerSpeed: 100, // new baseline has no pointer data -> 0
      });

      const result = await service.updateBaseline('u-1', 'r-1');
      expect(result.significantChange).toBe(true);
      expect(result.changeReason).toBe(
        'Typing speed increased, Pointer speed decreased',
      );
    });
  });

  // ── Session summary / anomaly decision ─────────────────────────────────────

  describe('getBehavioralSummary', () => {
    it('averages SDK scroll velocities in the same units as distance over time', () => {
      const profile = service.computeCurrentProfile([
        { interactionType: 'scroll', collectedAt: new Date(0), velocity: 300 },
        { interactionType: 'scroll', collectedAt: new Date(0), velocity: 0 },
        {
          interactionType: 'pointer',
          collectedAt: new Date(0),
          velocity: 1000,
        },
      ]);
      expect(profile.scrollSpeedAvg).toBeCloseTo(0.15);
    });

    /** Stored profile: 300 chars/min typing, 100 px/s pointer, 10 min sessions. */
    const storedProfile = (overrides: Record<string, number> = {}) => ({
      avgTypingSpeed: 5,
      avgPointerSpeed: 100,
      typingVariance: 0,
      interactionFrequency: 0,
      avgSessionDuration: 600,
      sampleCount: 20,
      ...overrides,
    });

    it('returns an empty, non-anomalous summary when there are no samples and no baseline', async () => {
      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      expect(prisma.behavioralSample.findMany).toHaveBeenCalledWith({
        where: { sessionId: 's-1' },
        orderBy: { collectedAt: 'desc' },
      });
      expect(summary).toEqual({
        sessionId: 's-1',
        userId: 'u-1',
        sampleCount: 0,
        baselineSampleCount: 0,
        currentProfile: {
          typingSpeed: null,
          mouseMovementAvgSpeed: null,
          mouseMovementVariance: null,
          scrollSpeedAvg: null,
          clickFrequency: null,
          errorRateTyping: null,
          sessionDuration: null,
          idleTimeAvg: null,
        },
        baselineProfile: null,
        riskSignal: expect.objectContaining({
          name: 'behavioral_biometrics',
          score: 0,
          triggered: false,
          reason: 'Insufficient behavioral baseline data',
        }),
        isAnomalous: false,
        anomalyReasons: [],
      });
    });

    it('computes every current-profile metric from a mixed session', async () => {
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc([
          {
            interactionType: 'scroll',
            collectedAt: at(0),
            burstLength: 600,
            duration: 1200,
          },
          { interactionType: 'pointer', collectedAt: at(30), velocity: 100 },
          {
            interactionType: 'pointer',
            collectedAt: at(60),
            velocity: 200,
            idleTime: 1000,
          },
          {
            interactionType: 'keystroke',
            collectedAt: at(90),
            burstLength: 10,
            duration: 1000,
            errorCount: 0,
          },
          {
            interactionType: 'typing',
            collectedAt: at(120),
            burstLength: 20,
            duration: 2000,
            errorCount: 2,
            idleTime: 3000,
          },
        ]),
      );

      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      expect(summary!.sampleCount).toBe(5);
      expect(summary!.currentProfile).toEqual({
        typingSpeed: 600, // 30 chars in 3 s
        mouseMovementAvgSpeed: 150,
        mouseMovementVariance: 2500,
        scrollSpeedAvg: 0.5, // px/ms
        clickFrequency: 2.5, // 5 interactions over 2 min
        errorRateTyping: 2 / 30,
        sessionDuration: 2,
        idleTimeAvg: 2, // seconds
      });
    });

    it('leaves metrics null when their inputs are missing or zero', async () => {
      prisma.behavioralSample.findMany.mockResolvedValue([
        {
          interactionType: 'typing',
          collectedAt: at(0),
          burstLength: 0,
          duration: 0,
        },
        { interactionType: 'pointer', collectedAt: at(0), velocity: null },
        { interactionType: 'scroll', collectedAt: at(0), burstLength: 50 },
      ]);

      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      expect(summary!.currentProfile).toEqual({
        typingSpeed: null,
        mouseMovementAvgSpeed: null,
        mouseMovementVariance: null,
        scrollSpeedAvg: null,
        clickFrequency: null, // all at the same instant
        errorRateTyping: null,
        sessionDuration: 0,
        idleTimeAvg: null,
      });
    });

    it('has no frequency or duration for a single sample', async () => {
      prisma.behavioralSample.findMany.mockResolvedValue([
        { interactionType: 'pointer', collectedAt: at(0), velocity: 80 },
      ]);

      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      expect(summary!.currentProfile.mouseMovementAvgSpeed).toBe(80);
      expect(summary!.currentProfile.mouseMovementVariance).toBe(0);
      expect(summary!.currentProfile.clickFrequency).toBeNull();
      expect(summary!.currentProfile.sessionDuration).toBeNull();
    });

    it('does not evaluate against a baseline with fewer than 5 samples', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(
        storedProfile({ sampleCount: 4 }),
      );
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc([
          { interactionType: 'pointer', collectedAt: at(0), velocity: 900 },
          { interactionType: 'pointer', collectedAt: at(60), velocity: 900 },
        ]),
      );

      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      expect(summary!.baselineSampleCount).toBe(4);
      expect(summary!.baselineProfile).not.toBeNull();
      expect(summary!.riskSignal.triggered).toBe(false);
      expect(summary!.isAnomalous).toBe(false);
      expect(summary!.anomalyReasons).toEqual([]);
    });

    it('flags a mouse-speed deviation and a short session as anomalous, with reasons', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(
        storedProfile(),
      );
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc([
          { interactionType: 'pointer', collectedAt: at(0), velocity: 300 },
          { interactionType: 'pointer', collectedAt: at(60), velocity: 300 },
        ]),
      );

      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      // mouse +20 (capped), session 1 min < 20% of 10 min -> +15
      expect(summary!.riskSignal).toEqual({
        name: 'behavioral_biometrics',
        score: 35,
        weight: 1.25,
        reason:
          'Mouse speed deviation: 200% from baseline; Session duration unusually short',
        triggered: true,
      });
      expect(summary!.isAnomalous).toBe(true);
      expect(summary!.baselineProfile).toEqual(
        expect.objectContaining({
          avgTypingSpeed: 300,
          avgMouseSpeed: 100,
          avgSessionDuration: 10,
          sampleCount: 20,
        }),
      );
      expect(summary!.anomalyReasons[0]).toBe(
        'Mouse movement speed deviates by 200% from baseline',
      );
      // The session-duration branch copies the whole combined signal reason.
      expect(summary!.anomalyReasons[1]).toBe(summary!.riskSignal.reason);
      expect(summary!.anomalyReasons).toHaveLength(2);
    });

    it('applies the caller-supplied sensitivity', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(
        storedProfile(),
      );
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc([
          { interactionType: 'pointer', collectedAt: at(0), velocity: 300 },
          { interactionType: 'pointer', collectedAt: at(60), velocity: 300 },
        ]),
      );

      // 200% deviation is below a 2.5 sensitivity; only the short session remains
      const summary = await service.getBehavioralSummary(
        's-1',
        'u-1',
        'r-1',
        2.5,
      );

      expect(summary!.riskSignal.score).toBe(15);
      expect(summary!.riskSignal.reason).toBe(
        'Session duration unusually short',
      );
      expect(summary!.anomalyReasons).toEqual([
        'Session duration unusually short',
      ]);
    });

    it('does not flag a deviation exactly at the default 0.7 sensitivity', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(
        storedProfile(),
      );
      // 170 vs 100 = 70%; 5-minute session is within [2, 30] minutes
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc([
          { interactionType: 'pointer', collectedAt: at(0), velocity: 170 },
          { interactionType: 'pointer', collectedAt: at(300), velocity: 170 },
        ]),
      );

      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      expect(summary!.riskSignal.triggered).toBe(false);
      expect(summary!.riskSignal.score).toBe(0);
      expect(summary!.isAnomalous).toBe(false);
      expect(summary!.anomalyReasons).toEqual([]);
    });

    it('flags a typing-speed deviation as anomalous', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(
        storedProfile({ avgSessionDuration: 0 }),
      );
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc([
          {
            interactionType: 'typing',
            collectedAt: at(0),
            burstLength: 10,
            duration: 1000,
          },
          {
            interactionType: 'typing',
            collectedAt: at(60),
            burstLength: 10,
            duration: 1000,
          },
        ]),
      );

      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      // 600 vs 300 chars/min = 100% deviation -> +20
      expect(summary!.riskSignal.score).toBe(20);
      expect(summary!.riskSignal.reason).toBe(
        'Typing speed deviation: 100% from baseline',
      );
      expect(summary!.isAnomalous).toBe(true);
    });

    it('explains a typing-speed anomaly in anomalyReasons', async () => {
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(
        storedProfile({ avgSessionDuration: 0 }),
      );
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc([
          {
            interactionType: 'typing',
            collectedAt: at(0),
            burstLength: 10,
            duration: 1000,
          },
          {
            interactionType: 'typing',
            collectedAt: at(60),
            burstLength: 10,
            duration: 1000,
          },
        ]),
      );

      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      expect(summary!.anomalyReasons).toEqual([
        'Typing speed deviates by 100% from baseline',
      ]);
    });

    it('does not compare the error rate with a baseline that has no error data', async () => {
      // typing speed equals baseline (600 chars/min); the baseline's error
      // rate is unknown, so 1 error in 20 characters is not an anomaly
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(
        storedProfile({ avgTypingSpeed: 10, avgSessionDuration: 0 }),
      );
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc([
          {
            interactionType: 'typing',
            collectedAt: at(0),
            burstLength: 10,
            duration: 1000,
            errorCount: 1,
          },
          {
            interactionType: 'typing',
            collectedAt: at(60),
            burstLength: 10,
            duration: 1000,
            errorCount: 0,
          },
        ]),
      );

      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      expect(summary!.currentProfile.errorRateTyping).toBeCloseTo(0.05);
      expect(summary!.riskSignal.score).toBe(0);
      expect(summary!.anomalyReasons).toEqual([]);
    });

    it('does not flag one typo above a known low error rate', async () => {
      // 0.05 against 0.01 is five times the usual rate but only 4 points
      // above it: under the 5-point floor
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(
        storedProfile({
          avgTypingSpeed: 10,
          avgSessionDuration: 0,
          avgErrorRate: 0.01,
        }),
      );
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc([
          {
            interactionType: 'typing',
            collectedAt: at(0),
            burstLength: 10,
            duration: 1000,
            errorCount: 1,
          },
          {
            interactionType: 'typing',
            collectedAt: at(60),
            burstLength: 10,
            duration: 1000,
            errorCount: 0,
          },
        ]),
      );

      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      expect(summary!.riskSignal.score).toBe(0);
    });

    it('flags an error rate far above the known baseline', async () => {
      // typing speed equals baseline (600 chars/min), so only the error rate fires
      prisma.behavioralBiometricProfile.findUnique.mockResolvedValue(
        storedProfile({
          avgTypingSpeed: 10,
          avgSessionDuration: 0,
          avgErrorRate: 0.01,
        }),
      );
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc([
          {
            interactionType: 'typing',
            collectedAt: at(0),
            burstLength: 10,
            duration: 1000,
            errorCount: 1,
          },
          {
            interactionType: 'typing',
            collectedAt: at(60),
            burstLength: 10,
            duration: 1000,
            errorCount: 1,
          },
        ]),
      );

      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      // 2 errors in 20 characters = 0.10, against 0.01
      expect(summary!.currentProfile.errorRateTyping).toBeCloseTo(0.1);
      expect(summary!.riskSignal.score).toBe(20);
      expect(summary!.anomalyReasons).toEqual([
        'Typing error rate significantly elevated',
      ]);
    });

    it('has no typing speed or error rate for rows without a duration or an error report', async () => {
      // Rows recorded before the duration and error columns existed: neither
      // is counted as zero.
      prisma.behavioralSample.findMany.mockResolvedValue(
        desc([
          { interactionType: 'typing', collectedAt: at(0), burstLength: 10 },
          { interactionType: 'typing', collectedAt: at(60), burstLength: 12 },
        ]),
      );

      const summary = await service.getBehavioralSummary('s-1', 'u-1', 'r-1');

      expect(summary!.currentProfile.typingSpeed).toBeNull();
      expect(summary!.currentProfile.errorRateTyping).toBeNull();
    });
  });
});
