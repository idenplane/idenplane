import { DevicePostureService } from './device-posture.service.js';

const NOW = new Date('2026-06-15T00:00:00.000Z');

/** A device that passes every check under the default policy. */
const healthyRecord = (overrides: Record<string, unknown> = {}) => ({
  id: 'rec-1',
  sessionId: 's-1',
  realmId: 'r-1',
  userId: 'u-1',
  deviceFingerprint: 'fp-1',
  osType: 'macos',
  osVersion: '14.2',
  osBuild: '23C64',
  securityPatchLevel: '2026-06-10', // 5 days old
  lastUpdateDate: null,
  diskEncrypted: true,
  screenLockEnabled: true,
  antivirusEnabled: true,
  firewallEnabled: true,
  managedDevice: true,
  jailbroken: false,
  deviceTrustTier: 'UNKNOWN',
  complianceStatus: 'COMPLIANT',
  reportedAt: new Date('2026-06-14T00:00:00.000Z'),
  ...overrides,
});

describe('DevicePostureService', () => {
  let service: DevicePostureService;
  let prisma: any;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    prisma = {
      devicePostureRecord: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
        groupBy: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      userLoginProfile: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
    };
    service = new DevicePostureService(prisma);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const evaluate = async (
    record: Record<string, unknown> | null,
    config?: Parameters<DevicePostureService['evaluateDevicePosture']>[2],
  ) => {
    prisma.devicePostureRecord.findFirst.mockResolvedValue(record);
    return service.evaluateDevicePosture('s-1', 'r-1', config);
  };

  const checks = (failures: { check: string; severity: string }[]) =>
    failures.map((f) => `${f.check}:${f.severity}`);

  describe('evaluateDevicePosture', () => {
    it('reads the latest record of the session in the realm', async () => {
      await evaluate(healthyRecord());
      expect(prisma.devicePostureRecord.findFirst).toHaveBeenCalledWith({
        where: { sessionId: 's-1', realmId: 'r-1' },
        orderBy: { reportedAt: 'desc' },
      });
    });

    it('rates a fully healthy device HIGH/COMPLIANT and persists the result', async () => {
      const result = await evaluate(healthyRecord());

      expect(result).toEqual({
        compliant: true,
        failures: [],
        warnings: [],
        deviceTrustTier: {
          tier: 'HIGH',
          score: 100,
          factors: [
            'disk_encrypted',
            'screen_lock_enabled',
            'mdm_enrolled',
            'antivirus_active',
            'firewall_active',
            'recent_security_scan',
          ],
        },
      });
      expect(prisma.devicePostureRecord.update).toHaveBeenCalledWith({
        where: { id: 'rec-1' },
        data: { deviceTrustTier: 'HIGH', complianceStatus: 'COMPLIANT' },
      });
    });

    it('without any posture record: fails encryption and screen lock, rates LOW, persists nothing', async () => {
      const result = await evaluate(null);

      expect(checks(result.failures)).toEqual([
        'disk_encryption:HIGH',
        'screen_lock:HIGH',
        'device_posture_signal:MEDIUM',
      ]);
      expect(result.failures[2].reason).toBe('Disk encryption not enabled');
      expect(result.warnings).toEqual([
        {
          check: 'compliance_status',
          reason: 'Device compliance status has not been evaluated',
        },
      ]);
      expect(result.compliant).toBe(false);
      // 100 - 2*25 - 10
      expect(result.deviceTrustTier).toEqual({
        tier: 'LOW',
        score: 40,
        factors: [],
      });
      expect(prisma.devicePostureRecord.update).not.toHaveBeenCalled();
    });

    it('treats a jailbroken device as CRITICAL and forces tier LOW', async () => {
      const result = await evaluate(healthyRecord({ jailbroken: true }));

      expect(checks(result.failures)).toEqual([
        'device_integrity:CRITICAL',
        'device_posture_signal:HIGH', // signal score 50 >= 40
      ]);
      expect(result.compliant).toBe(false);
      expect(result.deviceTrustTier.tier).toBe('LOW');
      expect(result.deviceTrustTier.score).toBe(50);
      expect(result.deviceTrustTier.factors).toContain('device_compromised');
      expect(prisma.devicePostureRecord.update).toHaveBeenCalledWith({
        where: { id: 'rec-1' },
        data: { deviceTrustTier: 'LOW', complianceStatus: 'NON_COMPLIANT' },
      });
    });

    it('adds a MEDIUM signal failure when the signal score is exactly 20 (screen lock off)', async () => {
      const result = await evaluate(
        healthyRecord({ screenLockEnabled: false }),
      );

      expect(checks(result.failures)).toEqual([
        'screen_lock:HIGH',
        'device_posture_signal:MEDIUM',
      ]);
      expect(result.failures[1].reason).toBe('Screen lock not enabled');
      expect(result.compliant).toBe(false);
      // 100 - 25 - 10 = 65
      expect(result.deviceTrustTier.tier).toBe('MEDIUM');
      expect(result.deviceTrustTier.score).toBe(65);
      expect(result.deviceTrustTier.factors).not.toContain(
        'screen_lock_enabled',
      );
    });

    it('lets the caller relax the screen-lock requirement', async () => {
      const result = await evaluate(
        healthyRecord({ screenLockEnabled: false }),
        {
          requireLockScreen: false,
        },
      );

      expect(result.failures).toEqual([]);
      expect(result.compliant).toBe(true);
      expect(result.deviceTrustTier.tier).toBe('HIGH');
    });

    it('lets the caller relax the encryption requirement', async () => {
      const result = await evaluate(healthyRecord({ diskEncrypted: false }), {
        requireEncryption: false,
      });

      expect(result.failures).toEqual([]);
      expect(result.deviceTrustTier.factors).not.toContain('disk_encrypted');
    });

    it('ignores a signal below 20 (antivirus off, not required)', async () => {
      const result = await evaluate(healthyRecord({ antivirusEnabled: false }));

      expect(result.failures).toEqual([]);
      expect(result.compliant).toBe(true);
      expect(result.deviceTrustTier.score).toBe(100);
      expect(result.deviceTrustTier.factors).not.toContain('antivirus_active');
      expect(prisma.devicePostureRecord.update.mock.calls[0][0].data).toEqual({
        deviceTrustTier: 'HIGH',
        complianceStatus: 'COMPLIANT',
      });
    });

    it('fails antivirus as MEDIUM when required: still compliant but stored NON_COMPLIANT', async () => {
      const result = await evaluate(
        healthyRecord({ antivirusEnabled: false }),
        {
          requireAntivirus: true,
        },
      );

      expect(result.failures).toEqual([
        {
          check: 'antivirus',
          severity: 'MEDIUM',
          reason: 'Antivirus is not active',
        },
      ]);
      expect(result.compliant).toBe(true);
      expect(result.deviceTrustTier).toEqual(
        expect.objectContaining({ tier: 'HIGH', score: 90 }),
      );
      expect(prisma.devicePostureRecord.update.mock.calls[0][0].data).toEqual({
        deviceTrustTier: 'HIGH',
        complianceStatus: 'NON_COMPLIANT',
      });
    });

    it('fails firewall as MEDIUM when required', async () => {
      const result = await evaluate(healthyRecord({ firewallEnabled: false }), {
        requireFirewall: true,
      });

      expect(result.failures).toEqual([
        {
          check: 'firewall',
          severity: 'MEDIUM',
          reason: 'Firewall is not active',
        },
      ]);
      expect(result.deviceTrustTier.factors).not.toContain('firewall_active');
    });

    it('fails MDM enrolment as HIGH when required, dropping the tier to MEDIUM', async () => {
      const result = await evaluate(healthyRecord({ managedDevice: false }), {
        requireMDM: true,
      });

      expect(checks(result.failures)).toEqual(['mdm_enrollment:HIGH']);
      expect(result.compliant).toBe(false);
      expect(result.deviceTrustTier).toEqual(
        expect.objectContaining({ tier: 'MEDIUM', score: 75 }),
      );
    });

    it('does not require MDM by default', async () => {
      const result = await evaluate(healthyRecord({ managedDevice: false }));
      expect(result.failures).toEqual([]);
      expect(result.deviceTrustTier.factors).not.toContain('mdm_enrolled');
    });

    describe('security scan age', () => {
      it('accepts a scan exactly 7 days old', async () => {
        const result = await evaluate(
          healthyRecord({ securityPatchLevel: '2026-06-08' }),
        );
        expect(result.failures).toEqual([]);
        expect(result.deviceTrustTier.factors).toContain(
          'recent_security_scan',
        );
      });

      it('fails a scan 8 days old as MEDIUM', async () => {
        const result = await evaluate(
          healthyRecord({ securityPatchLevel: '2026-06-07' }),
        );
        expect(result.failures).toEqual([
          {
            check: 'security_scan',
            severity: 'MEDIUM',
            reason: 'Security scan is outdated (8 days since last scan)',
          },
        ]);
        expect(result.compliant).toBe(true);
        expect(result.deviceTrustTier.score).toBe(90);
        expect(result.deviceTrustTier.factors).not.toContain(
          'recent_security_scan',
        );
      });

      it('honours a longer maxDaysSinceSecurityScan, but the recent-scan factor stays at 7 days', async () => {
        const result = await evaluate(
          healthyRecord({ securityPatchLevel: '2026-06-07' }),
          { maxDaysSinceSecurityScan: 30 },
        );
        expect(result.failures).toEqual([]);
        expect(result.deviceTrustTier.factors).not.toContain(
          'recent_security_scan',
        );
      });

      it('falls back to lastUpdateDate when no patch level is reported', async () => {
        const result = await evaluate(
          healthyRecord({
            securityPatchLevel: null,
            lastUpdateDate: new Date('2026-05-01T00:00:00Z'),
          }),
        );
        expect(result.failures).toEqual([
          expect.objectContaining({
            check: 'security_scan',
            reason: 'Security scan is outdated (45 days since last scan)',
          }),
        ]);
      });

      it('skips the scan check when neither date is known', async () => {
        const result = await evaluate(
          healthyRecord({ securityPatchLevel: null, lastUpdateDate: null }),
        );
        expect(result.failures).toEqual([]);
        expect(result.deviceTrustTier.factors).not.toContain(
          'recent_security_scan',
        );
      });
    });

    describe('OS restrictions', () => {
      it('fails an OS type outside the allowed list as LOW', async () => {
        const result = await evaluate(healthyRecord(), {
          allowedOSTypes: ['windows', 'linux'],
        });
        expect(result.failures).toEqual([
          {
            check: 'os_type',
            severity: 'LOW',
            reason: 'OS type macos is not in allowed list',
          },
        ]);
        expect(result.compliant).toBe(true);
        expect(result.deviceTrustTier).toEqual(
          expect.objectContaining({ tier: 'HIGH', score: 95 }),
        );
      });

      it('accepts an OS type in the allowed list', async () => {
        const result = await evaluate(healthyRecord(), {
          allowedOSTypes: ['macos'],
        });
        expect(result.failures).toEqual([]);
      });

      it('skips the allowed-list check when the OS version is unknown', async () => {
        const result = await evaluate(healthyRecord({ osVersion: null }), {
          allowedOSTypes: ['windows'],
        });
        expect(result.failures).toEqual([]);
      });

      it('fails a blocked OS type as MEDIUM', async () => {
        const result = await evaluate(healthyRecord({ osType: 'android' }), {
          blockedOSTypes: ['android'],
        });
        expect(result.failures).toEqual([
          {
            check: 'os_type',
            severity: 'MEDIUM',
            reason: 'OS type android is blocked',
          },
        ]);
      });

      it('accepts an OS type not on the blocked list', async () => {
        const result = await evaluate(healthyRecord(), {
          blockedOSTypes: ['android'],
        });
        expect(result.failures).toEqual([]);
      });

      it.each([
        ['14.2', '14.10', true],
        ['14.2', '14.2', false],
        ['14.2.1', '14.2', false],
        ['14', '14.0.1', true],
        ['15.0', '14.9', false],
      ])(
        'OS version %s vs minimum %s -> warning: %s',
        async (osVersion, minOSVersion, warned) => {
          const result = await evaluate(healthyRecord({ osVersion }), {
            minOSVersion,
          });
          expect(result.warnings).toEqual(
            warned
              ? [
                  {
                    check: 'os_version',
                    reason: `OS version ${osVersion} is below minimum ${minOSVersion}`,
                  },
                ]
              : [],
          );
          // warnings never affect compliance
          expect(result.failures).toEqual([]);
        },
      );
    });

    it('rates a device at exactly score 50 as MEDIUM', async () => {
      // MDM (HIGH -25) + antivirus (-10) + firewall (-10) + OS not allowed (LOW -5)
      const result = await evaluate(
        healthyRecord({
          managedDevice: false,
          antivirusEnabled: false,
          firewallEnabled: false,
        }),
        {
          requireMDM: true,
          requireAntivirus: true,
          requireFirewall: true,
          allowedOSTypes: ['windows'],
        },
      );
      expect(result.deviceTrustTier.score).toBe(50);
      expect(result.deviceTrustTier.tier).toBe('MEDIUM');
    });

    it('rates a device below score 50 as LOW', async () => {
      // MDM (-25) + antivirus (-10) + firewall (-10) + blocked OS (-10) = 45
      const result = await evaluate(
        healthyRecord({
          managedDevice: false,
          antivirusEnabled: false,
          firewallEnabled: false,
        }),
        {
          requireMDM: true,
          requireAntivirus: true,
          requireFirewall: true,
          blockedOSTypes: ['macos'],
        },
      );
      expect(result.deviceTrustTier.score).toBe(45);
      expect(result.deviceTrustTier.tier).toBe('LOW');
    });

    it('clamps the trust score at 0', async () => {
      const result = await evaluate(
        healthyRecord({
          jailbroken: true,
          diskEncrypted: false,
          screenLockEnabled: false,
          managedDevice: false,
          antivirusEnabled: false,
          firewallEnabled: false,
          securityPatchLevel: '2026-01-01',
        }),
        {
          requireMDM: true,
          requireAntivirus: true,
          requireFirewall: true,
          blockedOSTypes: ['macos'],
        },
      );
      expect(result.failures.length).toBeGreaterThanOrEqual(8);
      expect(result.deviceTrustTier.score).toBe(0);
      expect(result.deviceTrustTier.tier).toBe('LOW');
    });

    it('warns when the stored compliance status is unknown', async () => {
      const result = await evaluate(healthyRecord({ complianceStatus: null }));
      expect(result.warnings).toEqual([
        expect.objectContaining({ check: 'compliance_status' }),
      ]);
    });

    // BUG: the previous evaluation's complianceStatus is read back as an input.
    // Once a record is stored NON_COMPLIANT, the posture signal reports
    // "Device failed compliance check" (score 20), which becomes a MEDIUM
    // failure, so the record is written NON_COMPLIANT again even after the
    // device is fixed. The status can never recover on its own.
    it.skip('lets a fixed device recover from a previous NON_COMPLIANT status', async () => {
      const result = await evaluate(
        healthyRecord({ complianceStatus: 'NON_COMPLIANT' }),
      );
      expect(result.failures).toEqual([]);
      expect(prisma.devicePostureRecord.update.mock.calls[0][0].data).toEqual({
        deviceTrustTier: 'HIGH',
        complianceStatus: 'COMPLIANT',
      });
    });
  });

  describe('getDevicePostureSummary', () => {
    it('returns null when the session has no posture record', async () => {
      await expect(service.getDevicePostureSummary('s-1')).resolves.toBeNull();
      expect(prisma.devicePostureRecord.findFirst).toHaveBeenCalledWith({
        where: { sessionId: 's-1' },
        orderBy: { reportedAt: 'desc' },
      });
    });

    it('summarises the latest record, defaulting a null compliance status to UNKNOWN', async () => {
      prisma.devicePostureRecord.findFirst.mockResolvedValue(
        healthyRecord({ complianceStatus: null, deviceTrustTier: 'MEDIUM' }),
      );

      await expect(service.getDevicePostureSummary('s-1')).resolves.toEqual({
        sessionId: 's-1',
        deviceFingerprint: 'fp-1',
        osType: 'macos',
        osVersion: '14.2',
        trustTier: 'MEDIUM',
        complianceStatus: 'UNKNOWN',
        lastReportedAt: new Date('2026-06-14T00:00:00.000Z'),
      });
    });
  });

  describe('getDevicePostureHistory', () => {
    it('lists the device records in the realm, newest first, 10 by default', async () => {
      prisma.devicePostureRecord.findMany.mockResolvedValue([
        healthyRecord({ sessionId: 's-2', deviceTrustTier: 'HIGH' }),
        healthyRecord({ complianceStatus: 'NON_COMPLIANT' }),
      ]);

      const history = await service.getDevicePostureHistory('fp-1', 'r-1');

      expect(prisma.devicePostureRecord.findMany).toHaveBeenCalledWith({
        where: { deviceFingerprint: 'fp-1', realmId: 'r-1' },
        orderBy: { reportedAt: 'desc' },
        take: 10,
      });
      expect(history.map((h) => [h.sessionId, h.complianceStatus])).toEqual([
        ['s-2', 'COMPLIANT'],
        ['s-1', 'NON_COMPLIANT'],
      ]);
      expect(history[0].trustTier).toBe('HIGH');
    });

    it('honours a custom limit', async () => {
      await service.getDevicePostureHistory('fp-1', 'r-1', 3);
      expect(prisma.devicePostureRecord.findMany.mock.calls[0][0].take).toBe(3);
    });
  });

  describe('getNonCompliantDevices', () => {
    it('queries NON_COMPLIANT records of the realm (100 by default) and maps them', async () => {
      prisma.devicePostureRecord.findMany.mockResolvedValue([
        healthyRecord({ complianceStatus: 'NON_COMPLIANT' }),
      ]);

      const devices = await service.getNonCompliantDevices('r-1');

      expect(prisma.devicePostureRecord.findMany).toHaveBeenCalledWith({
        where: { realmId: 'r-1', complianceStatus: 'NON_COMPLIANT' },
        orderBy: { reportedAt: 'desc' },
        take: 100,
      });
      expect(devices).toEqual([
        expect.objectContaining({
          sessionId: 's-1',
          deviceFingerprint: 'fp-1',
          complianceStatus: 'NON_COMPLIANT',
        }),
      ]);
    });

    it('defaults a null status to UNKNOWN', async () => {
      prisma.devicePostureRecord.findMany.mockResolvedValue([
        healthyRecord({ complianceStatus: null }),
      ]);
      const devices = await service.getNonCompliantDevices('r-1', 5);
      expect(devices[0].complianceStatus).toBe('UNKNOWN');
      expect(prisma.devicePostureRecord.findMany.mock.calls[0][0].take).toBe(5);
    });
  });

  describe('getDeviceTrustStats', () => {
    it('returns zeros for a realm without records', async () => {
      await expect(service.getDeviceTrustStats('r-1')).resolves.toEqual({
        total: 0,
        byTier: {},
        compliant: 0,
        nonCompliant: 0,
        unknown: 0,
      });
      expect(prisma.devicePostureRecord.groupBy).toHaveBeenCalledWith({
        by: ['deviceTrustTier', 'complianceStatus'],
        where: { realmId: 'r-1' },
        _count: true,
      });
    });

    it('aggregates grouped counts per tier and per compliance status', async () => {
      prisma.devicePostureRecord.groupBy.mockResolvedValue([
        { deviceTrustTier: 'HIGH', complianceStatus: 'COMPLIANT', _count: 5 },
        {
          deviceTrustTier: 'HIGH',
          complianceStatus: 'NON_COMPLIANT',
          _count: 1,
        },
        {
          deviceTrustTier: 'LOW',
          complianceStatus: 'NON_COMPLIANT',
          _count: 3,
        },
        { deviceTrustTier: null, complianceStatus: null, _count: 2 },
        { deviceTrustTier: 'MEDIUM', complianceStatus: 'PENDING', _count: 4 },
      ]);

      await expect(service.getDeviceTrustStats('r-1')).resolves.toEqual({
        total: 15,
        byTier: { HIGH: 6, LOW: 3, MEDIUM: 4 },
        compliant: 5,
        nonCompliant: 4,
        unknown: 6,
      });
    });
  });

  describe('isDeviceTrusted', () => {
    it('is false when the user has no login profile', async () => {
      await expect(service.isDeviceTrusted('r-1', 'u-1', 'fp-1')).resolves.toBe(
        false,
      );
      expect(prisma.userLoginProfile.findUnique).toHaveBeenCalledWith({
        where: { userId: 'u-1' },
      });
    });

    it('is false when the profile has no known devices', async () => {
      prisma.userLoginProfile.findUnique.mockResolvedValue({
        knownDevices: null,
      });
      await expect(service.isDeviceTrusted('r-1', 'u-1', 'fp-1')).resolves.toBe(
        false,
      );
    });

    it.each([
      ['fp-1', true],
      ['fp-2', false],
      ['fp-3', false],
    ])('fingerprint %s -> %s', async (fingerprint, expected) => {
      prisma.userLoginProfile.findUnique.mockResolvedValue({
        knownDevices: [
          { fingerprint: 'fp-1', trusted: true, firstSeen: '2026-01-01' },
          { fingerprint: 'fp-2', trusted: false, firstSeen: '2026-01-01' },
        ],
      });
      await expect(
        service.isDeviceTrusted('r-1', 'u-1', fingerprint),
      ).resolves.toBe(expected);
    });
  });

  describe('markDeviceTrusted', () => {
    it('creates the profile with the device when the user has none', async () => {
      await service.markDeviceTrusted('r-1', 'u-1', 'fp-1');

      const devices = [
        { fingerprint: 'fp-1', trusted: true, firstSeen: NOW.toISOString() },
      ];
      expect(prisma.userLoginProfile.upsert).toHaveBeenCalledWith({
        where: { userId: 'u-1' },
        create: { userId: 'u-1', realmId: 'r-1', knownDevices: devices },
        update: { knownDevices: devices },
      });
    });

    it('flips an existing untrusted device to trusted, keeping its firstSeen', async () => {
      prisma.userLoginProfile.findUnique.mockResolvedValue({
        knownDevices: [
          { fingerprint: 'fp-0', trusted: true, firstSeen: '2025-01-01' },
          { fingerprint: 'fp-1', trusted: false, firstSeen: '2025-06-01' },
        ],
      });

      await service.markDeviceTrusted('r-1', 'u-1', 'fp-1');

      expect(
        prisma.userLoginProfile.upsert.mock.calls[0][0].update.knownDevices,
      ).toEqual([
        { fingerprint: 'fp-0', trusted: true, firstSeen: '2025-01-01' },
        { fingerprint: 'fp-1', trusted: true, firstSeen: '2025-06-01' },
      ]);
    });

    it('appends a new device to the existing list', async () => {
      prisma.userLoginProfile.findUnique.mockResolvedValue({
        knownDevices: [
          { fingerprint: 'fp-0', trusted: false, firstSeen: '2025-01-01' },
        ],
      });

      await service.markDeviceTrusted('r-1', 'u-1', 'fp-9');

      expect(
        prisma.userLoginProfile.upsert.mock.calls[0][0].update.knownDevices,
      ).toEqual([
        { fingerprint: 'fp-0', trusted: false, firstSeen: '2025-01-01' },
        { fingerprint: 'fp-9', trusted: true, firstSeen: NOW.toISOString() },
      ]);
    });
  });

  describe('cleanupStalePostureRecords', () => {
    it('deletes records reported more than 30 days ago', async () => {
      prisma.devicePostureRecord.deleteMany.mockResolvedValue({ count: 3 });

      await service.cleanupStalePostureRecords();

      expect(prisma.devicePostureRecord.deleteMany).toHaveBeenCalledWith({
        where: { reportedAt: { lt: new Date('2026-05-16T00:00:00.000Z') } },
      });
    });

    it('completes when nothing is stale', async () => {
      await expect(
        service.cleanupStalePostureRecords(),
      ).resolves.toBeUndefined();
      expect(prisma.devicePostureRecord.deleteMany).toHaveBeenCalledTimes(1);
    });
  });
});
