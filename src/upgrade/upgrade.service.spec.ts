// Mock Prisma client
const mockPrisma = {
  $connect: jest.fn(),
  $queryRaw: jest.fn(),
  $disconnect: jest.fn(),
  upgradeAuditLog: {
    create: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
};

jest.mock('@prisma/client', () => ({
  PrismaClient: jest.fn(() => mockPrisma),
}));

// Prisma runs without a shell.
jest.mock('child_process', () => ({
  execSync: jest.fn(),
  execFile: jest.fn(),
}));

jest.mock('./upgrade-lock.js', () => ({ acquireUpgradeLock: jest.fn() }));

import { acquireUpgradeLock } from './upgrade-lock.js';
import { ConflictException } from '@nestjs/common';
import { UpgradeService, UpgradeStage } from './upgrade.service.js';
import { PreUpgradeValidatorService } from './pre-upgrade-validator.service.js';
import {
  DatabaseBackupService,
  BackupResult,
} from './database-backup.service.js';
import { ConfigCompatibilityService } from './config-compatibility.service.js';
import { RollbackService } from './rollback.service.js';
import { UpgradeHealthService } from './upgrade-health.service.js';
import { execSync, execFile } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';

describe('UpgradeService', () => {
  let upgradeService: UpgradeService;
  let mockPreUpgradeValidator: jest.Mocked<PreUpgradeValidatorService>;
  let mockDatabaseBackupService: jest.Mocked<DatabaseBackupService>;
  let mockConfigCompatibility: jest.Mocked<ConfigCompatibilityService>;
  let mockRollbackService: jest.Mocked<RollbackService>;
  let mockUpgradeHealthService: jest.Mocked<UpgradeHealthService>;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(acquireUpgradeLock).mockResolvedValue({
      signal: new AbortController().signal,
      release: jest.fn().mockResolvedValue(undefined),
    });
    (execFile as unknown as jest.Mock).mockImplementation((...args) => {
      args.at(-1)(null, { stdout: 'Migration applied' });
    });

    // Create mock services
    mockPreUpgradeValidator = {
      validate: jest.fn(),
    } as unknown as jest.Mocked<PreUpgradeValidatorService>;

    mockDatabaseBackupService = {
      createBackup: jest.fn(),
      cleanupPartialBackups: jest.fn(),
    } as unknown as jest.Mocked<DatabaseBackupService>;

    mockConfigCompatibility = {
      checkCompatibility: jest.fn(),
    } as unknown as jest.Mocked<ConfigCompatibilityService>;

    mockRollbackService = {
      executeRollback: jest.fn(),
    } as unknown as jest.Mocked<RollbackService>;

    mockUpgradeHealthService = {
      checkHealth: jest.fn(),
    } as unknown as jest.Mocked<UpgradeHealthService>;

    // Mock execSync for getCurrentVersion
    (execSync as jest.Mock).mockReturnValue('2.0.0');

    // No upgrade in flight by default. jest.clearAllMocks() clears calls but
    // NOT implementations, so without this a single-flight test that stubs an
    // IN_PROGRESS row would leak that row into every test after it.
    mockPrisma.upgradeAuditLog.findFirst.mockResolvedValue(null);

    // A real upgrade now refuses to start unless it could be rolled back.
    // These tests exercise the pipeline itself, so the precondition is
    // satisfied; the tests that assert the refusal clear it explicitly.
    process.env.UPGRADE_ALLOW_LIVE_RESTORE = 'true';

    upgradeService = new UpgradeService(
      mockPrisma as any,
      mockPreUpgradeValidator,
      mockDatabaseBackupService,
      mockConfigCompatibility,
      mockRollbackService,
      mockUpgradeHealthService,
    );
  });

  describe('interrupted upgrades', () => {
    it('marks lock-tracked interrupted upgrades failed and preserves the legacy TTL', async () => {
      await upgradeService.onApplicationBootstrap();
      expect(mockPrisma.upgradeAuditLog.updateMany).toHaveBeenCalledWith({
        where: {
          status: 'IN_PROGRESS',
          details: { path: ['holdsUpgradeLock'], equals: true },
        },
        data: {
          status: 'FAILED',
          completedAt: expect.any(Date),
          details: { errorMessage: expect.stringContaining('interrupted') },
        },
      });
      expect(
        mockDatabaseBackupService.cleanupPartialBackups,
      ).toHaveBeenCalled();
    });

    it('leaves the audit and partial backups alone while another instance holds the lock', async () => {
      jest.mocked(acquireUpgradeLock).mockResolvedValueOnce(null);
      await upgradeService.onApplicationBootstrap();
      expect(mockPrisma.upgradeAuditLog.updateMany).not.toHaveBeenCalled();
      expect(
        mockDatabaseBackupService.cleanupPartialBackups,
      ).not.toHaveBeenCalled();
    });
  });

  it('runs Prisma asynchronously with the migration URL and the existing limits', async () => {
    const previousEnv = process.env;
    const migrationUrl =
      'postgresql://migrator@direct/idenplane?sslmode=require';
    process.env = { ...previousEnv, DATABASE_MIGRATION_URL: migrationUrl };
    try {
      let finish!: (error: Error | null, output: { stdout: string }) => void;
      (execFile as unknown as jest.Mock).mockImplementationOnce((...args) => {
        finish = args.at(-1);
      });
      const result = upgradeService['runDatabaseMigration']('2.1.0');
      expect(execFile).toHaveBeenCalledWith(
        process.execPath,
        [
          expect.stringContaining('prisma'),
          'migrate',
          'deploy',
          '--schema',
          'prisma/schema.prisma',
        ],
        expect.objectContaining({
          timeout: 600_000,
          maxBuffer: 10 * 1024 * 1024,
          env: expect.objectContaining({ DATABASE_URL: migrationUrl }),
        }),
        expect.any(Function),
      );
      finish(null, { stdout: 'Migration applied' });
      await expect(result).resolves.toMatchObject({
        success: true,
        details: 'Migration applied',
      });
    } finally {
      process.env = previousEnv;
    }
  });

  describe('upgrade', () => {
    describe('dry-run mode', () => {
      it('should skip backup and migration steps in dry-run mode', async () => {
        // Setup mocks for successful validation
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: true,
          checks: [],
          summary: { passed: 6, warnings: 0, failures: 0 },
        });

        mockConfigCompatibility.checkCompatibility.mockResolvedValue({
          compatible: true,
          version: '2.1.0',
          issues: [],
          summary: { errors: 0, warnings: 0 },
        });

        mockUpgradeHealthService.checkHealth.mockResolvedValue({
          healthy: true,
          version: '2.1.0',
          checks: [],
          summary: { passed: 7, warnings: 0, failures: 0 },
        });

        mockPrisma.upgradeAuditLog.create.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'IN_PROGRESS',
          startedAt: new Date(),
          completedAt: null,
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        mockPrisma.upgradeAuditLog.update.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'COMPLETED',
          startedAt: new Date(),
          completedAt: new Date(),
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        const result = await upgradeService.upgrade('2.1.0', { dryRun: true });

        expect(result.success).toBe(true);
        expect(result.toVersion).toBe('2.1.0');
        // In dry-run, backup should NOT be called
        expect(mockDatabaseBackupService.createBackup).not.toHaveBeenCalled();
        // Migration step should be skipped
        expect(execFile).not.toHaveBeenCalled();
      });

      it('should record audit log entries in dry-run mode', async () => {
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: true,
          checks: [],
          summary: { passed: 6, warnings: 0, failures: 0 },
        });

        mockConfigCompatibility.checkCompatibility.mockResolvedValue({
          compatible: true,
          version: '2.1.0',
          issues: [],
          summary: { errors: 0, warnings: 0 },
        });

        mockUpgradeHealthService.checkHealth.mockResolvedValue({
          healthy: true,
          version: '2.1.0',
          checks: [],
          summary: { passed: 7, warnings: 0, failures: 0 },
        });

        mockPrisma.upgradeAuditLog.create.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'IN_PROGRESS',
          startedAt: new Date(),
          completedAt: null,
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        mockPrisma.upgradeAuditLog.update.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'COMPLETED',
          startedAt: new Date(),
          completedAt: new Date(),
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        await upgradeService.upgrade('2.1.0', { dryRun: true });

        // Verify audit log was created
        expect(mockPrisma.upgradeAuditLog.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              toVersion: '2.1.0',
              status: 'IN_PROGRESS',
              dryRun: true,
            }),
          }),
        );
      });
    });

    describe('refuses an upgrade it could not undo', () => {
      // Found by rehearsing a failing upgrade against a real database: with
      // only UPGRADE_API_ENABLED set, the upgrade migrated the database, failed
      // its health check, and then could not roll back — because restoring over
      // a live database is gated separately. Starting was strictly worse than
      // refusing.
      const savedFlag = process.env.UPGRADE_ALLOW_LIVE_RESTORE;

      afterEach(() => {
        if (savedFlag === undefined)
          delete process.env.UPGRADE_ALLOW_LIVE_RESTORE;
        else process.env.UPGRADE_ALLOW_LIVE_RESTORE = savedFlag;
      });

      it('refuses before touching anything when live restore is disabled', async () => {
        delete process.env.UPGRADE_ALLOW_LIVE_RESTORE;

        await expect(upgradeService.upgrade('2.1.0')).rejects.toThrow(
          ConflictException,
        );
        expect(mockPrisma.upgradeAuditLog.create).not.toHaveBeenCalled();
        expect(mockDatabaseBackupService.createBackup).not.toHaveBeenCalled();
      });

      it('names the variable to set, so the refusal is actionable', async () => {
        delete process.env.UPGRADE_ALLOW_LIVE_RESTORE;

        await expect(upgradeService.upgrade('2.1.0')).rejects.toThrow(
          /UPGRADE_ALLOW_LIVE_RESTORE/,
        );
      });

      it('does not block a dry run, which has nothing to undo', async () => {
        delete process.env.UPGRADE_ALLOW_LIVE_RESTORE;
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: true,
          checks: [],
          summary: { passed: 8, warnings: 0, failures: 0 },
        });
        mockConfigCompatibility.checkCompatibility.mockResolvedValue({
          compatible: true,
          version: '2.1.0',
          issues: [],
          summary: { errors: 0, warnings: 0 },
        });
        mockUpgradeHealthService.checkHealth.mockResolvedValue({
          healthy: true,
          version: '2.1.0',
          checks: [],
          summary: { passed: 7, warnings: 0, failures: 0 },
        });
        mockPrisma.upgradeAuditLog.create.mockResolvedValue({ id: 'upg-1' });
        mockPrisma.upgradeAuditLog.update.mockResolvedValue({ id: 'upg-1' });

        const result = await upgradeService.upgrade('2.1.0', { dryRun: true });

        expect(result.success).toBe(true);
      });

      it('lets force through — the documented escape hatch', async () => {
        delete process.env.UPGRADE_ALLOW_LIVE_RESTORE;
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: false,
          checks: [],
          summary: { passed: 0, warnings: 0, failures: 1 },
        });
        mockPrisma.upgradeAuditLog.create.mockResolvedValue({ id: 'upg-1' });
        mockPrisma.upgradeAuditLog.update.mockResolvedValue({ id: 'upg-1' });
        mockPrisma.upgradeAuditLog.findFirst.mockResolvedValue(null);

        // Reaches the pipeline rather than being refused outright.
        await expect(
          upgradeService.upgrade('2.1.0', { force: true }),
        ).resolves.toBeDefined();
        expect(mockPrisma.upgradeAuditLog.create).toHaveBeenCalled();
      });
    });

    describe('single-flight', () => {
      // Two processes running `prisma migrate deploy` against one database is a
      // corruption scenario, not merely a race — and docker-compose.cluster.yml
      // runs two app replicas, so this is a real configuration, not a theory.
      const arrangeHealthyRun = () => {
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: true,
          checks: [],
          summary: { passed: 8, warnings: 0, failures: 0 },
        });
        mockConfigCompatibility.checkCompatibility.mockResolvedValue({
          compatible: true,
          version: '2.1.0',
          issues: [],
          summary: { errors: 0, warnings: 0 },
        });
        mockUpgradeHealthService.checkHealth.mockResolvedValue({
          healthy: true,
          version: '2.1.0',
          checks: [],
          summary: { passed: 7, warnings: 0, failures: 0 },
        });
        mockDatabaseBackupService.createBackup.mockResolvedValue({
          success: true,
          backupPath: '/backups/x.dump',
          backupSize: '1 MB',
          timestamp: new Date(),
        } as BackupResult);
        mockPrisma.upgradeAuditLog.create.mockResolvedValue({ id: 'upg-1' });
        mockPrisma.upgradeAuditLog.update.mockResolvedValue({ id: 'upg-1' });
      };

      it('refuses when another instance has an upgrade IN_PROGRESS', async () => {
        arrangeHealthyRun();
        mockPrisma.upgradeAuditLog.findFirst.mockResolvedValue({
          id: 'upg-running',
          toVersion: '2.1.0',
          status: 'IN_PROGRESS',
          startedAt: new Date(),
        });

        await expect(upgradeService.upgrade('2.1.0')).rejects.toThrow(
          ConflictException,
        );
        expect(mockPrisma.upgradeAuditLog.create).not.toHaveBeenCalled();
      });

      it('ignores a stale IN_PROGRESS row past the TTL', async () => {
        // A process killed mid-upgrade leaves its row IN_PROGRESS forever; a
        // stale row must not wedge the endpoint permanently.
        arrangeHealthyRun();
        mockPrisma.upgradeAuditLog.findFirst.mockResolvedValue(null);

        const result = await upgradeService.upgrade('2.1.0');

        expect(result.success).toBe(true);
        // The TTL is expressed as a startedAt lower bound in the query.
        expect(mockPrisma.upgradeAuditLog.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              status: 'IN_PROGRESS',
              startedAt: { gte: expect.any(Date) },
            }),
          }),
        );
      });

      it('releases the in-process lock after a failed run', async () => {
        // If the flag leaked on the failure path, this instance would refuse
        // every subsequent upgrade until it restarted.
        arrangeHealthyRun();
        mockPrisma.upgradeAuditLog.findFirst.mockResolvedValue(null);
        mockDatabaseBackupService.createBackup.mockResolvedValueOnce({
          success: false,
          error: 'disk full',
          timestamp: new Date(),
        } as BackupResult);

        const first = await upgradeService.upgrade('2.1.0');
        expect(first.success).toBe(false);

        // Second attempt must be admitted, not rejected by a stuck flag.
        const second = await upgradeService.upgrade('2.1.0');
        expect(second.success).toBe(true);
      });

      it('exempts dry runs from the lock', async () => {
        arrangeHealthyRun();
        mockPrisma.upgradeAuditLog.findFirst.mockResolvedValue({
          id: 'upg-running',
          toVersion: '2.1.0',
          status: 'IN_PROGRESS',
          startedAt: new Date(),
        });

        const result = await upgradeService.upgrade('2.1.0', { dryRun: true });

        expect(result.success).toBe(true);
      });
    });

    describe('backup identity persistence', () => {
      // Regression guard for the defect that made automatic rollback
      // unreachable: backupId used to be recovered at COMPLETION by regexing
      // the stage's own log message. An upgrade that fails never reaches
      // completion, so the audit row still had backupId = null when
      // attemptRollback() looked it up — and RollbackService refuses with
      // "Upgrade does not have an associated backup for rollback".
      const arrangeSuccessfulBackup = () => {
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: true,
          checks: [],
          summary: { passed: 8, warnings: 0, failures: 0 },
        });
        mockConfigCompatibility.checkCompatibility.mockResolvedValue({
          compatible: true,
          version: '2.1.0',
          issues: [],
          summary: { errors: 0, warnings: 0 },
        });
        mockDatabaseBackupService.createBackup.mockResolvedValue({
          success: true,
          backupPath: '/backups/idenplane-backup-x.dump',
          backupSize: '12.5 MB',
          timestamp: new Date(),
        } as BackupResult);
        mockPrisma.upgradeAuditLog.create.mockResolvedValue({ id: 'upg-123' });
        mockPrisma.upgradeAuditLog.update.mockResolvedValue({ id: 'upg-123' });
      };

      it('persists the backup path on the audit row during the BACKUP stage', async () => {
        arrangeSuccessfulBackup();
        mockUpgradeHealthService.checkHealth.mockResolvedValue({
          healthy: true,
          version: '2.1.0',
          checks: [],
          summary: { passed: 7, warnings: 0, failures: 0 },
        });

        await upgradeService.upgrade('2.1.0');

        expect(mockPrisma.upgradeAuditLog.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              backupId: '/backups/idenplane-backup-x.dump',
              backupPath: '/backups/idenplane-backup-x.dump',
              backupSize: '12.5 MB',
            }),
          }),
        );
      });

      it('persists it even when a later stage fails — the rollback path depends on it', async () => {
        arrangeSuccessfulBackup();
        // Health check fails, so the upgrade never reaches completeUpgrade().
        mockUpgradeHealthService.checkHealth.mockResolvedValue({
          healthy: false,
          version: '2.1.0',
          checks: [
            {
              name: 'schema_integrity',
              status: 'fail',
              message: 'boom',
            },
          ],
          summary: { passed: 0, warnings: 0, failures: 1 },
        });
        mockRollbackService.executeRollback.mockResolvedValue({
          success: true,
          timestamp: new Date(),
        } as never);

        const result = await upgradeService.upgrade('2.1.0');

        expect(result.success).toBe(false);
        const wroteBackupId = mockPrisma.upgradeAuditLog.update.mock.calls.some(
          (call) =>
            (call[0] as { data?: { backupId?: string } })?.data?.backupId ===
            '/backups/idenplane-backup-x.dump',
        );
        expect(wroteBackupId).toBe(true);
      });
    });

    describe('pre-validation', () => {
      it('should fail upgrade if pre-validation fails', async () => {
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: false,
          checks: [
            {
              name: 'disk_space',
              status: 'fail',
              message: 'Insufficient disk space',
            },
          ],
          summary: { passed: 5, warnings: 0, failures: 1 },
        });

        mockPrisma.upgradeAuditLog.create.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'IN_PROGRESS',
          startedAt: new Date(),
          completedAt: null,
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        mockPrisma.upgradeAuditLog.update.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'FAILED',
          startedAt: new Date(),
          completedAt: new Date(),
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: 'Pre-upgrade validation failed',
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        const result = await upgradeService.upgrade('2.1.0');

        expect(result.success).toBe(false);
        expect(result.stages).toContainEqual(
          expect.objectContaining({
            stage: UpgradeStage.PRE_VALIDATION,
            success: false,
          }),
        );
        // Backup should not be called if pre-validation fails
        expect(mockDatabaseBackupService.createBackup).not.toHaveBeenCalled();
      });

      it('should proceed with warnings if pre-validation has warnings but no failures', async () => {
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: true,
          checks: [
            { name: 'disk_space', status: 'warn', message: 'Low disk space' },
          ],
          summary: { passed: 5, warnings: 1, failures: 0 },
        });

        mockDatabaseBackupService.createBackup.mockResolvedValue({
          success: true,
          backupPath: '/backups/backup.sql.gz',
          backupSize: '10 MB',
          duration: 1000,
          timestamp: new Date(),
        });

        mockConfigCompatibility.checkCompatibility.mockResolvedValue({
          compatible: true,
          version: '2.1.0',
          issues: [],
          summary: { errors: 0, warnings: 0 },
        });


        mockUpgradeHealthService.checkHealth.mockResolvedValue({
          healthy: true,
          version: '2.1.0',
          checks: [],
          summary: { passed: 7, warnings: 0, failures: 0 },
        });

        mockPrisma.upgradeAuditLog.create.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'IN_PROGRESS',
          startedAt: new Date(),
          completedAt: null,
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        mockPrisma.upgradeAuditLog.update.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'COMPLETED',
          startedAt: new Date(),
          completedAt: new Date(),
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        const result = await upgradeService.upgrade('2.1.0');

        expect(result.success).toBe(true);
        expect(mockDatabaseBackupService.createBackup).toHaveBeenCalled();
      });
    });

    describe('backup creation', () => {
      it('should create backup before migration', async () => {
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: true,
          checks: [],
          summary: { passed: 6, warnings: 0, failures: 0 },
        });

        mockDatabaseBackupService.createBackup.mockResolvedValue({
          success: true,
          backupPath: '/backups/pre-upgrade-2.1.0.sql.gz',
          backupSize: '50 MB',
          duration: 5000,
          timestamp: new Date(),
        });

        mockConfigCompatibility.checkCompatibility.mockResolvedValue({
          compatible: true,
          version: '2.1.0',
          issues: [],
          summary: { errors: 0, warnings: 0 },
        });

        mockUpgradeHealthService.checkHealth.mockResolvedValue({
          healthy: true,
          version: '2.1.0',
          checks: [],
          summary: { passed: 7, warnings: 0, failures: 0 },
        });

        mockPrisma.upgradeAuditLog.create.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'IN_PROGRESS',
          startedAt: new Date(),
          completedAt: null,
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        mockPrisma.upgradeAuditLog.update.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'COMPLETED',
          startedAt: new Date(),
          completedAt: new Date(),
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        await upgradeService.upgrade('2.1.0');

        // Verify backup was created with correct label
        expect(mockDatabaseBackupService.createBackup).toHaveBeenCalledWith(
          'pre-upgrade-2.1.0',
          expect.any(AbortSignal),
        );
      });

      it('should abort upgrade if backup creation fails', async () => {
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: true,
          checks: [],
          summary: { passed: 6, warnings: 0, failures: 0 },
        });

        mockDatabaseBackupService.createBackup.mockResolvedValue({
          success: false,
          error: 'pg_dump not found',
          timestamp: new Date(),
        });

        mockConfigCompatibility.checkCompatibility.mockResolvedValue({
          compatible: true,
          version: '2.1.0',
          issues: [],
          summary: { errors: 0, warnings: 0 },
        });

        mockPrisma.upgradeAuditLog.create.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'IN_PROGRESS',
          startedAt: new Date(),
          completedAt: null,
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        mockPrisma.upgradeAuditLog.update.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'FAILED',
          startedAt: new Date(),
          completedAt: new Date(),
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: 'Backup failed',
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        const result = await upgradeService.upgrade('2.1.0');

        expect(result.success).toBe(false);
        expect(result.stages).toContainEqual(
          expect.objectContaining({
            stage: UpgradeStage.BACKUP,
            success: false,
          }),
        );
        // Migration should not be attempted
        expect(execFile).not.toHaveBeenCalled();
      });
    });

    describe('rollback on failure', () => {
      it('should trigger rollback when migration fails', async () => {
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: true,
          checks: [],
          summary: { passed: 6, warnings: 0, failures: 0 },
        });

        mockDatabaseBackupService.createBackup.mockResolvedValue({
          success: true,
          backupPath: '/backups/backup.sql.gz',
          backupSize: '50 MB',
          duration: 5000,
          timestamp: new Date(),
        });

        mockConfigCompatibility.checkCompatibility.mockResolvedValue({
          compatible: true,
          version: '2.1.0',
          issues: [],
          summary: { errors: 0, warnings: 0 },
        });

        // Simulate migration failure
        (execSync as jest.Mock).mockImplementation(() => {
          throw new Error('Migration failed');
        });

        mockRollbackService.executeRollback.mockResolvedValue({
          success: true,
          rollbackVersion: '2.0.0',
          previousVersion: '2.1.0',
          backupRestored: true,
          backupPath: '/backups/backup.sql.gz',
          duration: 3000,
          timestamp: new Date(),
        });

        mockPrisma.upgradeAuditLog.create.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'IN_PROGRESS',
          startedAt: new Date(),
          completedAt: null,
          initiatedBy: 'CLI',
          backupId: '/backups/backup.sql.gz',
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        mockPrisma.upgradeAuditLog.update.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'FAILED',
          startedAt: new Date(),
          completedAt: new Date(),
          initiatedBy: 'CLI',
          backupId: '/backups/backup.sql.gz',
          rollbackFromVersion: null,
          errorMessage: 'Database migration failed',
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        const result = await upgradeService.upgrade('2.1.0');

        expect(result.success).toBe(false);
        expect(result.rollbackTriggered).toBe(true);
        expect(mockRollbackService.executeRollback).toHaveBeenCalled();
      });

      it('should trigger rollback when health check fails after migration', async () => {
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: true,
          checks: [],
          summary: { passed: 6, warnings: 0, failures: 0 },
        });

        mockDatabaseBackupService.createBackup.mockResolvedValue({
          success: true,
          backupPath: '/backups/backup.sql.gz',
          backupSize: '50 MB',
          duration: 5000,
          timestamp: new Date(),
        });

        mockConfigCompatibility.checkCompatibility.mockResolvedValue({
          compatible: true,
          version: '2.1.0',
          issues: [],
          summary: { errors: 0, warnings: 0 },
        });

        // Health check fails
        mockUpgradeHealthService.checkHealth.mockResolvedValue({
          healthy: false,
          version: '2.1.0',
          checks: [
            {
              name: 'database_connection',
              status: 'fail',
              message: 'Cannot connect',
            },
          ],
          summary: { passed: 6, warnings: 0, failures: 1 },
        });

        mockRollbackService.executeRollback.mockResolvedValue({
          success: true,
          rollbackVersion: '2.0.0',
          previousVersion: '2.1.0',
          backupRestored: true,
          backupPath: '/backups/backup.sql.gz',
          duration: 3000,
          timestamp: new Date(),
        });

        mockPrisma.upgradeAuditLog.create.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'IN_PROGRESS',
          startedAt: new Date(),
          completedAt: null,
          initiatedBy: 'CLI',
          backupId: '/backups/backup.sql.gz',
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        mockPrisma.upgradeAuditLog.update.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'FAILED',
          startedAt: new Date(),
          completedAt: new Date(),
          initiatedBy: 'CLI',
          backupId: '/backups/backup.sql.gz',
          rollbackFromVersion: null,
          errorMessage: 'Post-upgrade health check failed',
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        const result = await upgradeService.upgrade('2.1.0');

        expect(result.success).toBe(false);
        expect(result.rollbackTriggered).toBe(true);
        expect(mockRollbackService.executeRollback).toHaveBeenCalled();
      });

      it('should not attempt rollback if no backup exists', async () => {
        mockPreUpgradeValidator.validate.mockResolvedValue({
          canProceed: true,
          checks: [],
          summary: { passed: 6, warnings: 0, failures: 0 },
        });

        mockDatabaseBackupService.createBackup.mockResolvedValue({
          success: false,
          error: 'Backup failed',
          timestamp: new Date(),
        });

        mockConfigCompatibility.checkCompatibility.mockResolvedValue({
          compatible: true,
          version: '2.1.0',
          issues: [],
          summary: { errors: 0, warnings: 0 },
        });

        mockPrisma.upgradeAuditLog.create.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'IN_PROGRESS',
          startedAt: new Date(),
          completedAt: null,
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        mockPrisma.upgradeAuditLog.update.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'FAILED',
          startedAt: new Date(),
          completedAt: new Date(),
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: 'Backup failed',
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        const result = await upgradeService.upgrade('2.1.0');

        expect(result.success).toBe(false);
        expect(result.rollbackTriggered).toBe(false);
        expect(mockRollbackService.executeRollback).not.toHaveBeenCalled();
      });
    });

    describe('getCurrentVersion', () => {
      // These used to assert against a mocked execSync return value, which is
      // why the broken shell quoting in the old implementation went unnoticed:
      // in production it threw every time and the catch returned 'unknown'.
      // getCurrentVersion now returns APP_VERSION, read from package.json at
      // module load, so assert against that real value.
      it('should return the real application version', () => {
        const pkg = JSON.parse(
          readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf-8'),
        ) as { version: string };

        expect(upgradeService.getCurrentVersion()).toBe(pkg.version);
      });

      it('should never return the placeholder the old implementation returned', () => {
        expect(upgradeService.getCurrentVersion()).not.toBe('unknown');
      });

      it('should not shell out', () => {
        (execSync as jest.Mock).mockClear();

        upgradeService.getCurrentVersion();

        expect(execSync).not.toHaveBeenCalled();
      });
    });

    describe('getUpgradeState', () => {
      it('should return upgrade state for existing upgrade', async () => {
        mockPrisma.upgradeAuditLog.findUnique.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'IN_PROGRESS',
          startedAt: new Date(),
          completedAt: null,
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        const state = await upgradeService.getUpgradeState('upg-123');

        expect(state).not.toBeNull();
        expect(state?.upgradeId).toBe('upg-123');
        expect(state?.fromVersion).toBe('2.0.0');
        expect(state?.toVersion).toBe('2.1.0');
      });

      it('should return null for non-existent upgrade', async () => {
        mockPrisma.upgradeAuditLog.findUnique.mockResolvedValue(null);

        const state = await upgradeService.getUpgradeState('non-existent');

        expect(state).toBeNull();
      });
    });

    describe('getLatestUpgradeStatus', () => {
      it('should return most recent upgrade entry', async () => {
        const now = new Date();
        mockPrisma.upgradeAuditLog.findFirst.mockResolvedValue({
          id: 'upg-123',
          fromVersion: '2.0.0',
          toVersion: '2.1.0',
          status: 'COMPLETED',
          startedAt: now,
          completedAt: now,
          initiatedBy: 'CLI',
          backupId: null,
          rollbackFromVersion: null,
          errorMessage: null,
          checksPassed: {},
          checksFailed: {},
          stepsCompleted: [],
          stepsFailed: [],
          durationMs: null,
          metadata: {},
        });

        const status = await upgradeService.getLatestUpgradeStatus();

        expect(status).not.toBeNull();
        expect(status?.id).toBe('upg-123');
        expect(status?.status).toBe('COMPLETED');
      });

      it('should return null when no upgrades exist', async () => {
        mockPrisma.upgradeAuditLog.findFirst.mockResolvedValue(null);

        const status = await upgradeService.getLatestUpgradeStatus();

        expect(status).toBeNull();
      });
    });
  });
});
