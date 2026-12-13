import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type UpgradeAuditLog } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { DatabaseBackupService } from './database-backup.service.js';
import { acquireUpgradeLock } from './upgrade-lock.js';

export interface RollbackResult {
  success: boolean;
  rollbackVersion?: string;
  previousVersion?: string;
  backupRestored?: boolean;
  backupPath?: string;
  duration?: number;
  error?: string;
  timestamp: Date;
}

export interface RollbackCapability {
  canRollback: boolean;
  lastSuccessfulUpgrade?: {
    id: string;
    fromVersion: string;
    toVersion: string;
    backupId?: string;
    completedAt: Date;
  };
  reason?: string;
}

export interface UpgradeAuditEntry {
  id: string;
  fromVersion: string;
  toVersion: string;
  status: string;
  startedAt: Date;
  completedAt: Date | null;
  backupId: string | null;
  errorMessage: string | null;
  checksPassed: Record<string, unknown> | null;
}

function toAuditEntry(entry: UpgradeAuditLog): UpgradeAuditEntry {
  const details = (entry.details ?? {}) as Record<string, unknown>;
  return {
    id: entry.id,
    fromVersion: entry.fromVersion,
    toVersion: entry.toVersion,
    status: entry.status,
    startedAt: entry.startedAt,
    completedAt: entry.completedAt,
    backupId: entry.backupId,
    errorMessage: (details.errorMessage as string | null) ?? null,
    checksPassed:
      (details.checksPassed as Record<string, unknown> | null) ?? null,
  };
}

/**
 * RollbackService
 *
 * Handles failed upgrade recovery by restoring the database from a backup
 * and recording the rollback operation in the audit log. This service
 * provides capabilities to detect when a rollback is needed and execute
 * the rollback process safely.
 */
@Injectable()
export class RollbackService {
  private readonly logger = new Logger(RollbackService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly databaseBackupService: DatabaseBackupService,
  ) {}

  /**
   * Check if a rollback is possible and retrieve the last successful upgrade.
   *
   * @returns RollbackCapability indicating whether rollback is possible
   */
  async checkRollbackCapability(): Promise<RollbackCapability> {
    try {
      // Find the most recent successful upgrade with a backup
      const lastSuccessful = await this.prisma.upgradeAuditLog.findFirst({
        where: {
          status: 'COMPLETED',
          backupId: {
            not: null,
          },
        },
        orderBy: {
          completedAt: 'desc',
        },
      });

      if (!lastSuccessful) {
        return {
          canRollback: false,
          reason: 'No successful upgrade with a backup found',
        };
      }

      return {
        canRollback: true,
        lastSuccessfulUpgrade: {
          id: lastSuccessful.id,
          fromVersion: lastSuccessful.fromVersion,
          toVersion: lastSuccessful.toVersion,
          backupId: lastSuccessful.backupId ?? undefined,
          completedAt: lastSuccessful.completedAt!,
        },
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to check rollback capability: ${errorMessage}`);
      return {
        canRollback: false,
        reason: `Database error: ${errorMessage}`,
      };
    }
  }

  /**
   * Execute a rollback to the previous version.
   *
   * @param upgradeId The ID of the upgrade to roll back (optional, defaults to most recent)
   * @returns RollbackResult with the outcome of the rollback operation
   */
  /**
   * Identify the archive an operator can restore offline after a refusal.
   */
  private async buildManualRestoreHint(upgradeId?: string): Promise<string> {
    try {
      const upgrade = upgradeId
        ? await this.prisma.upgradeAuditLog.findUnique({
            where: { id: upgradeId },
          })
        : await this.prisma.upgradeAuditLog.findFirst({
            where: { status: 'COMPLETED' },
            orderBy: { completedAt: 'desc' },
          });

      const archive = upgrade?.backupPath ?? upgrade?.backupId;
      if (!archive) {
        return '  (no backup is recorded for that upgrade — nothing to restore)';
      }

      return (
        `  Archive: ${archive}\n` +
        '  Restore into a clean application schema, preserving upgrade_audit_log separately. ' +
        'See the Upgrading guide for the live restore requirements.'
      );
    } catch {
      return '  (could not determine the backup archive for that upgrade)';
    }
  }

  async executeRollback(
    upgradeId?: string,
    signal?: AbortSignal,
  ): Promise<RollbackResult> {
    const startTime = Date.now();
    const timestamp = new Date();

    this.logger.log('Starting upgrade rollback process');

    // Restoring into the database this process is connected to is gated
    // separately from UPGRADE_API_ENABLED, because it is a strictly harder
    // operation than running migrations:
    //
    //   Resetting the schema needs ACCESS EXCLUSIVE locks, which conflict with any query
    //   another replica is running. With more than one replica up, the restore
    //   blocks — and once it does get the lock, the other replicas are talking
    //   to a schema being dropped and recreated underneath them.
    //
    // Scaling to a single replica first is a deployment decision this service
    // cannot make or verify, so the default is to refuse and identify the archive.
    if (process.env.UPGRADE_ALLOW_LIVE_RESTORE !== 'true') {
      const manual = await this.buildManualRestoreHint(upgradeId);
      this.logger.warn(
        'Rollback refused: UPGRADE_ALLOW_LIVE_RESTORE is not enabled',
      );
      return {
        success: false,
        timestamp,
        error:
          'Live database restore is disabled. Restoring over a running ' +
          'database requires exclusive locks that conflict with other ' +
          'replicas. Scale to a single instance, then either set ' +
          'UPGRADE_ALLOW_LIVE_RESTORE=true or run the restore manually:\n' +
          manual,
      };
    }

    let lock: Awaited<ReturnType<typeof acquireUpgradeLock>> = null;
    try {
      // Automatic rollbacks already hold the lock taken by UpgradeService.
      if (!signal) {
        lock = await acquireUpgradeLock();
        if (!lock) {
          return {
            success: false,
            timestamp,
            error: 'An upgrade or rollback is already in progress.',
          };
        }
        signal = lock.signal;
      }
      signal.throwIfAborted();

      // Find the upgrade to roll back
      const upgrade = upgradeId
        ? await this.prisma.upgradeAuditLog.findUnique({
            where: { id: upgradeId },
          })
        : await this.prisma.upgradeAuditLog.findFirst({
            where: {
              status: 'COMPLETED',
            },
            orderBy: {
              completedAt: 'desc',
            },
          });

      if (!upgrade) {
        return {
          success: false,
          timestamp,
          error: 'No upgrade found to roll back',
        };
      }

      if (!upgrade.backupId) {
        return {
          success: false,
          timestamp,
          error: 'Upgrade does not have an associated backup for rollback',
        };
      }

      // Find the backup file
      const backups = this.databaseBackupService.listBackups();
      const backup = backups.find(
        (b) =>
          b.filename.includes(upgrade.backupId!) || b.path === upgrade.backupId,
      );

      if (!backup) {
        return {
          success: false,
          timestamp,
          error: `Backup file not found: ${upgrade.backupId}`,
        };
      }

      // Verify backup is valid
      if (!(await this.databaseBackupService.verifyBackup(backup.path))) {
        return {
          success: false,
          timestamp,
          error: `Backup file is invalid or corrupted: ${backup.path}`,
        };
      }

      // Execute the restore
      this.logger.log(`Restoring database from backup: ${backup.filename}`);
      const restoreResult = await this.databaseBackupService.restoreBackup(
        backup.path,
        signal,
      );

      if (!restoreResult.success) {
        // Record failed rollback attempt
        await this.recordRollbackAttempt(upgrade, false, restoreResult.error);

        return {
          success: false,
          rollbackVersion: upgrade.toVersion,
          previousVersion: upgrade.fromVersion,
          duration: Date.now() - startTime,
          error: restoreResult.error,
          timestamp,
        };
      }

      // Record successful rollback
      await this.recordRollbackAttempt(upgrade, true, undefined, backup.path);

      const duration = Date.now() - startTime;

      this.logger.log(
        `Rollback completed successfully in ${(duration / 1000).toFixed(1)}s: ` +
          `${upgrade.toVersion} -> ${upgrade.fromVersion}`,
      );

      return {
        success: true,
        rollbackVersion: upgrade.fromVersion,
        previousVersion: upgrade.toVersion,
        backupRestored: true,
        backupPath: backup.path,
        duration,
        timestamp,
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const duration = Date.now() - startTime;

      this.logger.error(`Rollback failed after ${duration}ms: ${errorMessage}`);

      return {
        success: false,
        duration,
        error: errorMessage,
        timestamp,
      };
    } finally {
      await lock?.release();
    }
  }

  /**
   * Get the upgrade history for audit purposes.
   *
   * @param limit Maximum number of entries to return (default: 10)
   * @param skip How many of the newest entries to skip (default: 0)
   * @returns Array of upgrade audit entries
   */
  async getUpgradeHistory(limit = 10, skip = 0): Promise<UpgradeAuditEntry[]> {
    try {
      const entries = await this.findHistoryPage(limit, skip);
      return entries.map(toAuditEntry);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to retrieve upgrade history: ${errorMessage}`);
      return [];
    }
  }

  async getUpgradeAudit(
    limit: number,
    skip: number,
  ): Promise<{ entries: UpgradeAuditEntry[]; total: number }> {
    try {
      const [entries, total] = await this.prisma.$transaction(
        [
          this.findHistoryPage(limit, skip),
          this.prisma.upgradeAuditLog.count(),
        ],
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );
      return { entries: entries.map(toAuditEntry), total };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to retrieve upgrade audit: ${errorMessage}`);
      return { entries: [], total: 0 };
    }
  }

  private findHistoryPage(limit: number, skip: number) {
    return this.prisma.upgradeAuditLog.findMany({
      orderBy: { startedAt: 'desc' },
      skip,
      take: limit,
    });
  }

  /**
   * Get the status of the most recent upgrade.
   *
   * @returns The most recent upgrade audit entry or null
   */
  async getLatestUpgradeStatus(): Promise<UpgradeAuditEntry | null> {
    try {
      const entry = await this.prisma.upgradeAuditLog.findFirst({
        orderBy: {
          startedAt: 'desc',
        },
      });

      return entry ? toAuditEntry(entry) : null;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to get latest upgrade status: ${errorMessage}`);
      return null;
    }
  }

  /**
   * Record a rollback attempt in the audit log.
   *
   * @param originalUpgrade The original upgrade being rolled back
   * @param success Whether the rollback was successful
   * @param error Error message if rollback failed
   * @param backupPath Path to the backup used for rollback
   * @returns The created audit log entry
   */
  private async recordRollbackAttempt(
    originalUpgrade: {
      id: string;
      fromVersion: string;
      toVersion: string;
      startedAt?: Date;
    },
    success: boolean,
    error?: string,
    backupPath?: string,
  ): Promise<{ id: string }> {
    const now = new Date();

    return await this.prisma.upgradeAuditLog.create({
      data: {
        fromVersion: originalUpgrade.toVersion,
        toVersion: originalUpgrade.fromVersion,
        status: success ? 'ROLLBACK_COMPLETED' : 'ROLLBACK_FAILED',
        // The rollback started now — it must not inherit the original upgrade's
        // startedAt. Copying it made the two rows tie on every
        // `orderBy: { startedAt: 'desc' }`, so getLatestUpgradeStatus() and
        // getUpgradeHistory() could return the failed upgrade *after* it had
        // been rolled back, reporting the rollback as though it never happened.
        startedAt: now,
        completedAt: now,
        initiatedBy: 'ROLLBACK_SERVICE',
        backupId: backupPath ?? null,
        rollbackTriggered: true,
        details: {
          rollbackFromVersion: originalUpgrade.toVersion,
          originalStartedAt: originalUpgrade.startedAt?.toISOString() ?? null,
          errorMessage: error ?? null,
        },
      },
    });
  }
}
