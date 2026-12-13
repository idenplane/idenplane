import {
  ConflictException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { PreUpgradeValidatorService } from './pre-upgrade-validator.service.js';
import {
  DatabaseBackupService,
  BackupResult,
} from './database-backup.service.js';
import { ConfigCompatibilityService } from './config-compatibility.service.js';
import { RollbackService } from './rollback.service.js';
import { UpgradeHealthService } from './upgrade-health.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { APP_VERSION } from '../versioning/app-version.js';
import { migrationDatabaseUrl } from './migration-database-url.js';
import { acquireUpgradeLock } from './upgrade-lock.js';

const exec = promisify(execFile);

/**
 * Upgrade stage enumeration tracking progress through the upgrade workflow.
 */
export enum UpgradeStage {
  INITIALIZATION = 'INITIALIZATION',
  PRE_VALIDATION = 'PRE_VALIDATION',
  BACKUP = 'BACKUP',
  CONFIG_CHECK = 'CONFIG_CHECK',
  DATABASE_MIGRATION = 'DATABASE_MIGRATION',
  POST_HEALTH_CHECK = 'POST_HEALTH_CHECK',
  COMPLETION = 'COMPLETION',
  FAILED = 'FAILED',
  ROLLBACK = 'ROLLBACK',
}

/**
 * Result of a single upgrade stage execution.
 */
export interface UpgradeStageResult {
  stage: UpgradeStage;
  success: boolean;
  message: string;
  duration: number;
  details?: string;
}

/**
 * Result of a complete upgrade operation.
 */
export interface UpgradeResult {
  success: boolean;
  upgradeId?: string;
  fromVersion?: string;
  toVersion: string;
  stages: UpgradeStageResult[];
  backupResult?: BackupResult;
  /**
   * A rollback was attempted. Says nothing about whether it worked — read
   * `rollbackSucceeded` for that.
   *
   * This previously meant "a rollback succeeded", so a rollback that ran and
   * failed reported `false` and was indistinguishable from one that never
   * happened. That is the case an operator most needs to tell apart.
   */
  rollbackTriggered: boolean;
  /** Whether the attempted rollback completed. Undefined if none was attempted. */
  rollbackSucceeded?: boolean;
  duration: number;
  error?: string;
}

/**
 * Current state of an upgrade operation (for progress tracking).
 */
export interface UpgradeState {
  upgradeId: string;
  stage: UpgradeStage;
  fromVersion: string;
  toVersion: string;
  startedAt: Date;
  stages: UpgradeStageResult[];
}

/**
 * UpgradeService
 *
 * Orchestrates the complete Idenplane upgrade flow, coordinating all
 * validation, backup, migration, and health-check services. This service
 * provides:
 *   - Sequential upgrade stages with progress tracking
 *   - Automatic rollback on failure (when possible)
 *   - Comprehensive audit logging to the upgrade_audit_log table
 *   - Dry-run mode for pre-flight validation without actual changes
 */
@Injectable()
export class UpgradeService implements OnApplicationBootstrap {
  private readonly logger = new Logger(UpgradeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly preUpgradeValidator: PreUpgradeValidatorService,
    private readonly databaseBackupService: DatabaseBackupService,
    private readonly configCompatibility: ConfigCompatibilityService,
    private readonly rollbackService: RollbackService,
    private readonly upgradeHealthService: UpgradeHealthService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const lock = await acquireUpgradeLock();
      if (!lock) return;
      try {
        await this.failInterruptedUpgrades(lock.signal);
      } finally {
        await lock.release();
      }
    } catch (err) {
      this.logger.warn(
        'Could not check for interrupted upgrades on startup',
        err,
      );
    }
  }

  private async failInterruptedUpgrades(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    // Only a lock holder can create rows with this marker. Acquiring the lock
    // proves those operations no longer own it. Older rows still use the TTL.
    await this.prisma.$executeRaw`
      UPDATE public.upgrade_audit_log
      SET status = 'FAILED',
          completed_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP,
          details = details || jsonb_build_object(
            'errorMessage', 'The process running the upgrade was interrupted.'
          )
      WHERE status = 'IN_PROGRESS'
        AND details @> '{"holdsUpgradeLock": true}'::jsonb
    `;
    this.databaseBackupService.cleanupPartialBackups();
  }

  /**
   * Execute a complete upgrade to the target version.
   *
   * Stages:
   *  1. INITIALIZATION  - Initialize upgrade and record start
   *  2. PRE_VALIDATION  - Run pre-upgrade validation checks
   *  3. BACKUP          - Create database backup
   *  4. CONFIG_CHECK    - Verify configuration compatibility
   *  5. DATABASE_MIGRATION - Run Prisma migrations
   *  6. POST_HEALTH_CHECK - Verify system health after upgrade
   *  7. COMPLETION      - Record successful completion
   *
   * If any stage fails and PRE_VALIDATION passed, a rollback is attempted.
   *
   * @param toVersion Target version to upgrade to
   * @param options Optional parameters (dryRun, force, initiatedBy)
   * @returns UpgradeResult with the outcome of each stage
   */
  async upgrade(
    toVersion: string,
    options: {
      dryRun?: boolean;
      force?: boolean;
      initiatedBy?: string;
      note?: string;
      ipAddress?: string;
    } = {},
  ): Promise<UpgradeResult> {
    // A dry run writes nothing, so neither precondition below applies to it.
    if (options.dryRun) {
      return this.runUpgrade(toVersion, options);
    }

    // Do not start what cannot be undone.
    //
    // Rolling back restores a dump over the live database, which is gated
    // separately by UPGRADE_ALLOW_LIVE_RESTORE. Without that gate open the
    // automatic rollback fails too — so an upgrade would migrate the database,
    // fail its health check, and then find it has no way back. That is strictly
    // worse than not starting: the operator ends up with a modified database
    // and no recovery, having been told nothing beforehand.
    //
    // Checked here rather than in pre-validation because it is a property of
    // the requested operation, not of the host: pre-validation answers "is this
    // system healthy", this answers "is this action recoverable". force remains
    // the documented escape hatch for an operator who takes backups by other
    // means, and is already logged at error level by the controller.
    if (!options.force) {
      this.assertRollbackAvailable();
    }

    // Set the local guard before the first await. The transaction lock also
    // covers simultaneous requests from different workers or replicas.
    if (this.inFlight) {
      throw new ConflictException(
        'An upgrade is already running on this instance.',
      );
    }
    this.inFlight = true;
    let lock: Awaited<ReturnType<typeof acquireUpgradeLock>> = null;
    try {
      lock = await acquireUpgradeLock();
      if (!lock) {
        throw new ConflictException(
          'An upgrade is already running on another instance.',
        );
      }
      await this.failInterruptedUpgrades(lock.signal);
      await this.assertNoUpgradeInProgress(toVersion);
      return await this.runUpgrade(toVersion, options, lock.signal);
    } finally {
      await lock?.release();
      this.inFlight = false;
    }
  }

  private async runUpgrade(
    toVersion: string,
    options: {
      dryRun?: boolean;
      force?: boolean;
      initiatedBy?: string;
      note?: string;
      ipAddress?: string;
    },
    signal?: AbortSignal,
  ): Promise<UpgradeResult> {
    const startTime = Date.now();
    const {
      dryRun = false,
      force = false,
      initiatedBy = 'CLI',
      note,
      ipAddress,
    } = options;
    const upgradeId = this.generateUpgradeId();
    const stages: UpgradeStageResult[] = [];

    this.logger.log(
      `Starting upgrade to ${toVersion} (ID: ${upgradeId})${dryRun ? ' [DRY RUN]' : ''}`,
    );

    // Stage 1: Initialization
    const initResult = await this.executeStage(
      UpgradeStage.INITIALIZATION,
      () =>
        this.initializeUpgrade(upgradeId, toVersion, initiatedBy, dryRun, {
          note,
          ipAddress,
          holdsUpgradeLock: Boolean(signal),
        }),
    );
    stages.push(initResult);

    if (!initResult.success) {
      return this.buildFailureResult(
        upgradeId,
        toVersion,
        stages,
        startTime,
        initResult.message,
      );
    }

    // Stage 2: Pre-upgrade validation
    const preValidationResult = await this.executeStage(
      UpgradeStage.PRE_VALIDATION,
      () => this.runPreValidation(toVersion, force),
    );
    stages.push(preValidationResult);

    if (!preValidationResult.success) {
      this.logger.error('Pre-upgrade validation failed. Aborting upgrade.');
      await this.recordUpgradeFailure(
        upgradeId,
        toVersion,
        stages,
        'Pre-upgrade validation failed',
      );
      return this.buildFailureResult(
        upgradeId,
        toVersion,
        stages,
        startTime,
        preValidationResult.message,
      );
    }

    // Stage 3: Database backup (skip in dry-run)
    let backupResult: BackupResult | undefined;
    if (!dryRun) {
      const backupStageResult = await this.executeStage(
        UpgradeStage.BACKUP,
        async () => {
          backupResult = await this.databaseBackupService.createBackup(
            `pre-upgrade-${toVersion}`,
            signal,
          );
          if (!backupResult.success) {
            throw new Error(`Backup failed: ${backupResult.error}`);
          }

          // Record the backup on the audit row NOW, not at completion.
          //
          // completeUpgrade() used to recover this by regexing its own log
          // message (/Backup created: (.+)/), which meant the row carried
          // backupId = null for the entire window in which an upgrade can
          // fail. attemptRollback() looks the row up and bails with "Upgrade
          // does not have an associated backup for rollback" when backupId is
          // null — so the automatic rollback was unreachable in exactly the
          // situation it exists for.
          await this.prisma.upgradeAuditLog.update({
            where: { id: upgradeId },
            data: {
              backupId: backupResult.backupPath,
              backupPath: backupResult.backupPath,
              backupSize: backupResult.backupSize,
            },
          });

          return {
            success: true,
            message: `Backup created: ${backupResult.backupPath}`,
            details: `Size: ${backupResult.backupSize}`,
          };
        },
      );
      stages.push(backupStageResult);

      if (!backupStageResult.success) {
        this.logger.error('Database backup failed. Aborting upgrade.');
        await this.recordUpgradeFailure(
          upgradeId,
          toVersion,
          stages,
          'Backup failed',
        );
        return this.buildFailureResult(
          upgradeId,
          toVersion,
          stages,
          startTime,
          backupStageResult.message,
        );
      }
    } else {
      stages.push({
        stage: UpgradeStage.BACKUP,
        success: true,
        message: 'Backup skipped (dry-run mode)',
        duration: 0,
      });
    }

    // Stage 4: Configuration compatibility check
    const configResult = await this.executeStage(
      UpgradeStage.CONFIG_CHECK,
      () => this.checkConfigCompatibility(toVersion),
    );
    stages.push(configResult);

    if (!configResult.success) {
      this.logger.error(
        'Configuration compatibility check failed. Aborting upgrade.',
      );
      await this.recordUpgradeFailure(
        upgradeId,
        toVersion,
        stages,
        'Configuration incompatibility',
      );
      return this.buildFailureResult(
        upgradeId,
        toVersion,
        stages,
        startTime,
        configResult.message,
      );
    }

    // Stage 5: Database migration (skip in dry-run)
    if (!dryRun) {
      const migrationResult = await this.executeStage(
        UpgradeStage.DATABASE_MIGRATION,
        () => this.runDatabaseMigration(toVersion, signal),
      );
      stages.push(migrationResult);

      if (!migrationResult.success) {
        this.logger.error('Database migration failed.');
        // Attempt rollback if backup was created
        if (backupResult?.success) {
          const rollbackResult = await this.attemptRollback(
            upgradeId,
            toVersion,
            backupResult,
            signal,
          );
          stages.push(rollbackResult);
        }
        await this.recordUpgradeFailure(
          upgradeId,
          toVersion,
          stages,
          'Database migration failed',
        );
        return this.buildFailureResult(
          upgradeId,
          toVersion,
          stages,
          startTime,
          migrationResult.message,
        );
      }
    } else {
      stages.push({
        stage: UpgradeStage.DATABASE_MIGRATION,
        success: true,
        message: 'Migration skipped (dry-run mode)',
        duration: 0,
      });
    }

    // Stage 6: Post-upgrade health check
    const healthResult = await this.executeStage(
      UpgradeStage.POST_HEALTH_CHECK,
      () => this.runPostHealthCheck(toVersion),
    );
    stages.push(healthResult);

    if (!healthResult.success) {
      this.logger.error('Post-upgrade health check failed.');
      // Attempt rollback if backup was created
      if (backupResult?.success) {
        const rollbackResult = await this.attemptRollback(
          upgradeId,
          toVersion,
          backupResult,
          signal,
        );
        stages.push(rollbackResult);
      }
      await this.recordUpgradeFailure(
        upgradeId,
        toVersion,
        stages,
        'Post-upgrade health check failed',
      );
      return this.buildFailureResult(
        upgradeId,
        toVersion,
        stages,
        startTime,
        healthResult.message,
      );
    }

    // Stage 7: Completion
    const completionResult = await this.executeStage(
      UpgradeStage.COMPLETION,
      async () => {
        return this.completeUpgrade(upgradeId, toVersion, stages, initiatedBy);
      },
    );
    stages.push(completionResult);

    const duration = Date.now() - startTime;

    this.logger.log(
      `Upgrade completed successfully${dryRun ? ' (DRY RUN)' : ''}: ${toVersion} in ${(duration / 1000).toFixed(1)}s`,
    );

    return {
      success: true,
      upgradeId,
      toVersion,
      stages,
      backupResult,
      rollbackTriggered: false,
      duration,
    };
  }

  /**
   * Get the current upgrade state for a given upgrade ID.
   *
   * @param upgradeId The upgrade ID to look up
   * @returns UpgradeState or null if not found
   */
  async getUpgradeState(upgradeId: string): Promise<UpgradeState | null> {
    try {
      const entry = await this.prisma.upgradeAuditLog.findUnique({
        where: { id: upgradeId },
      });

      if (!entry) {
        return null;
      }

      // Determine current stage from status
      let stage = UpgradeStage.INITIALIZATION;
      if (entry.status === 'IN_PROGRESS') {
        stage = UpgradeStage.PRE_VALIDATION;
      } else if (entry.status === 'COMPLETED') {
        stage = UpgradeStage.COMPLETION;
      } else if (entry.status.startsWith('ROLLBACK')) {
        stage = UpgradeStage.ROLLBACK;
      } else if (entry.status === 'FAILED') {
        stage = UpgradeStage.FAILED;
      }

      return {
        upgradeId: entry.id,
        stage,
        fromVersion: entry.fromVersion,
        toVersion: entry.toVersion,
        startedAt: entry.startedAt,
        stages: [],
      };
    } catch (err) {
      this.logger.error('Failed to get upgrade state', err);
      return null;
    }
  }

  /**
   * Get the most recent upgrade status.
   *
   * @returns Most recent upgrade audit entry or null
   */
  async getLatestUpgradeStatus(): Promise<{
    id: string;
    fromVersion: string;
    toVersion: string;
    status: string;
    startedAt: Date;
    completedAt: Date | null;
  } | null> {
    try {
      const entry = await this.prisma.upgradeAuditLog.findFirst({
        orderBy: { startedAt: 'desc' },
      });

      if (!entry) {
        return null;
      }

      return {
        id: entry.id,
        fromVersion: entry.fromVersion,
        toVersion: entry.toVersion,
        status: entry.status,
        startedAt: entry.startedAt,
        completedAt: entry.completedAt,
      };
    } catch (err) {
      this.logger.error('Failed to get latest upgrade status', err);
      return null;
    }
  }

  /**
   * Execute a single upgrade stage with timing.
   */
  private async executeStage(
    stage: UpgradeStage,
    fn: () =>
      | Promise<{ success: boolean; message: string; details?: string }>
      | { success: boolean; message: string; details?: string },
  ): Promise<UpgradeStageResult> {
    const stageStartTime = Date.now();
    this.logger.log(`[${stage}] Starting stage`);

    try {
      const result = await fn();
      const duration = Date.now() - stageStartTime;

      this.logger.log(
        `[${stage}] ${result.success ? 'Completed' : 'Failed'}: ${result.message}`,
      );

      return {
        stage,
        success: result.success,
        message: result.message,
        duration,
        details: result.details,
      };
    } catch (err) {
      const duration = Date.now() - stageStartTime;
      const errorMessage = err instanceof Error ? err.message : String(err);

      this.logger.error(`[${stage}] Error: ${errorMessage}`);

      return {
        stage,
        success: false,
        message: errorMessage,
        duration,
      };
    }
  }

  /** Legacy rows without a lock marker still expire after two hours. */
  private static readonly IN_PROGRESS_TTL_MS = 2 * 60 * 60 * 1000;
  private inFlight = false;

  /**
   * Refuse an upgrade whose failure could not be undone.
   *
   * RollbackService declines to restore over the live database unless
   * UPGRADE_ALLOW_LIVE_RESTORE is set. That check is right — a restore takes
   * ACCESS EXCLUSIVE locks that conflict with other replicas — but it applies
   * to the *automatic* rollback as well, so with only UPGRADE_API_ENABLED set
   * an upgrade will migrate the database, fail, and then discover it has no way
   * back. Found by rehearsing a failing upgrade against a real database.
   */
  private assertRollbackAvailable(): void {
    if (process.env.UPGRADE_ALLOW_LIVE_RESTORE === 'true') {
      return;
    }

    throw new ConflictException(
      'Refusing to start: this upgrade could not be rolled back. Restoring a ' +
        'backup over the running database requires UPGRADE_ALLOW_LIVE_RESTORE=true, ' +
        'which is unset — so a failure after the migration would leave the database ' +
        'modified with no automatic recovery. Scale to a single instance and set ' +
        'that variable, or pass force to proceed without a recovery path.',
    );
  }

  private async assertNoUpgradeInProgress(toVersion: string): Promise<void> {
    const cutoff = new Date(Date.now() - UpgradeService.IN_PROGRESS_TTL_MS);
    const running = await this.prisma.upgradeAuditLog.findFirst({
      where: { status: 'IN_PROGRESS', startedAt: { gte: cutoff } },
      orderBy: { startedAt: 'desc' },
    });

    if (running) {
      throw new ConflictException(
        `An upgrade to ${running.toVersion} started at ` +
          `${running.startedAt.toISOString()} is still in progress ` +
          `(id ${running.id}). Refusing to start an upgrade to ${toVersion} ` +
          'concurrently — two migrations against one database can corrupt it. ' +
          'If that upgrade is known to have died, mark its row FAILED.',
      );
    }
  }

  /**
   * Initialize a new upgrade operation and record it in the audit log.
   */
  private async initializeUpgrade(
    upgradeId: string,
    toVersion: string,
    initiatedBy: string,
    dryRun: boolean,
    meta: {
      note?: string;
      ipAddress?: string;
      holdsUpgradeLock?: boolean;
    } = {},
  ): Promise<{ success: boolean; message: string }> {
    try {
      const currentVersion = this.getCurrentVersion();

      await this.prisma.upgradeAuditLog.create({
        data: {
          id: upgradeId,
          fromVersion: currentVersion,
          toVersion,
          status: 'IN_PROGRESS',
          startedAt: new Date(),
          initiatedBy,
          // Schema column that has existed since the table was created and was
          // never written. Who ran an upgrade and from where is exactly what an
          // audit log of a destructive operation is for.
          ipAddress: meta.ipAddress ?? null,
          dryRun,
          details: {
            dryRun,
            initiatedBy,
            ...(meta.note ? { note: meta.note } : {}),
            ...(meta.holdsUpgradeLock ? { holdsUpgradeLock: true } : {}),
          },
        },
      });

      return {
        success: true,
        message: `Upgrade initialized: ${currentVersion} -> ${toVersion}`,
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        message: `Failed to initialize upgrade: ${errorMessage}`,
      };
    }
  }

  /**
   * Run pre-upgrade validation checks.
   */
  private async runPreValidation(
    toVersion: string,
    force: boolean,
  ): Promise<{ success: boolean; message: string; details?: string }> {
    const validation = await this.preUpgradeValidator.validate(toVersion);

    if (!validation.canProceed && !force) {
      const failures = validation.checks.filter((c) => c.status === 'fail');
      const failureMessages = failures
        .map((f) => `${f.name}: ${f.message}`)
        .join('; ');
      return {
        success: false,
        message: `Pre-validation failed with ${failures.length} failure(s)`,
        details: failureMessages,
      };
    }

    const warnings = validation.checks.filter(
      (c) => c.status === 'warn',
    ).length;
    return {
      success: true,
      message: `Pre-validation passed (${validation.summary.passed} passed, ${warnings} warnings)`,
      details: `Validation can proceed: ${validation.canProceed}`,
    };
  }

  /**
   * Check configuration compatibility with the target version.
   */
  private async checkConfigCompatibility(
    toVersion: string,
  ): Promise<{ success: boolean; message: string; details?: string }> {
    const compatResult =
      await this.configCompatibility.checkCompatibility(toVersion);

    if (!compatResult.compatible) {
      const errors = compatResult.issues.filter((i) => i.type === 'error');
      const errorMessages = errors
        .map((e) => `${e.path}: ${e.message}`)
        .join('; ');
      return {
        success: false,
        message: `Configuration incompatible with ${toVersion}`,
        details: errorMessages,
      };
    }

    const warnings = compatResult.issues.filter(
      (i) => i.type === 'warning',
    ).length;
    return {
      success: true,
      message: `Configuration compatible with ${toVersion}`,
      details: `${warnings} warning(s) found`,
    };
  }

  /**
   * Run Prisma database migrations.
   */
  private async runDatabaseMigration(
    toVersion: string,
    signal?: AbortSignal,
  ): Promise<{ success: boolean; message: string; details?: string }> {
    try {
      this.logger.log(`Running database migrations for ${toVersion}...`);

      // Run Prisma's CLI directly with this process's Node binary so it works
      // without a shell, including on Windows. Bound output and runtime.
      const { stdout } = await exec(
        process.execPath,
        [
          require.resolve('prisma/build/index.js'),
          'migrate',
          'deploy',
          '--schema',
          'prisma/schema.prisma',
        ],
        {
          encoding: 'utf-8',
          timeout: 10 * 60 * 1000,
          maxBuffer: 10 * 1024 * 1024,
          env: { ...process.env, DATABASE_URL: migrationDatabaseUrl() },
          signal,
        },
      );

      return {
        success: true,
        message: 'Database migrations applied successfully',
        details: stdout.trim().split('\n').slice(-3).join(' '),
      };
    } catch (err: unknown) {
      const output =
        err instanceof Error && 'stdout' in err && 'stderr' in err
          ? [err.stdout, err.stderr].filter(Boolean).join('\n')
          : String(err);

      return {
        success: false,
        message: 'Database migration failed',
        details: output.trim(),
      };
    }
  }

  /**
   * Run post-upgrade health checks.
   */
  private async runPostHealthCheck(
    toVersion: string,
  ): Promise<{ success: boolean; message: string; details?: string }> {
    const healthResult = await this.upgradeHealthService.checkHealth(toVersion);

    if (!healthResult.healthy) {
      const failures = healthResult.checks.filter((c) => c.status === 'fail');
      const failureMessages = failures
        .map((f) => `${f.name}: ${f.message}`)
        .join('; ');
      return {
        success: false,
        message: `Health check failed with ${failures.length} failure(s)`,
        details: failureMessages,
      };
    }

    return {
      success: true,
      message: 'All health checks passed',
      details: `${healthResult.summary.passed} passed, ${healthResult.summary.warnings} warnings`,
    };
  }

  /**
   * Record successful completion of upgrade.
   */
  private async completeUpgrade(
    upgradeId: string,
    toVersion: string,
    stages: UpgradeStageResult[],
    initiatedBy: string,
  ): Promise<{ success: boolean; message: string }> {
    void initiatedBy;
    try {
      const stageNames = stages.filter((s) => s.success).map((s) => s.stage);

      // backupId is deliberately not written here: the BACKUP stage persists it
      // the moment the archive exists, which is what makes it available to
      // attemptRollback() on the failure path. Re-deriving it from a log message
      // at completion (the previous behaviour) both duplicated the write and
      // made it useless, since an upgrade that fails never reaches completion.
      await this.prisma.upgradeAuditLog.update({
        where: { id: upgradeId },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),

          details: {
            stepsCompleted: stageNames,
          },
        },
      });

      return {
        success: true,
        message: `Upgrade to ${toVersion} completed successfully`,
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        message: `Failed to record completion: ${errorMessage}`,
      };
    }
  }

  private async attemptRollback(
    upgradeId: string,
    toVersion: string,
    backupResult: BackupResult,
    signal?: AbortSignal,
  ): Promise<UpgradeStageResult> {
    void toVersion;
    void backupResult;
    const stageStartTime = Date.now();

    try {
      this.logger.log('Attempting rollback due to upgrade failure...');

      const rollbackResult = await this.rollbackService.executeRollback(
        upgradeId,
        signal,
      );

      if (rollbackResult.success) {
        return {
          stage: UpgradeStage.ROLLBACK,
          success: true,
          message: 'Rollback completed successfully',
          duration: Date.now() - stageStartTime,
          details: `Restored to ${rollbackResult.rollbackVersion}`,
        };
      }

      return {
        stage: UpgradeStage.ROLLBACK,
        success: false,
        message: `Rollback failed: ${rollbackResult.error}`,
        duration: Date.now() - stageStartTime,
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      return {
        stage: UpgradeStage.ROLLBACK,
        success: false,
        message: `Rollback error: ${errorMessage}`,
        duration: Date.now() - stageStartTime,
      };
    }
  }

  /**
   * Record upgrade failure in the audit log.
   */
  private async recordUpgradeFailure(
    upgradeId: string,
    toVersion: string,
    stages: UpgradeStageResult[],
    reason: string,
  ): Promise<void> {
    try {
      const failedStages = stages.filter((s) => !s.success).map((s) => s.stage);
      const completedStages = stages
        .filter((s) => s.success)
        .map((s) => s.stage);

      await this.prisma.upgradeAuditLog.update({
        where: { id: upgradeId },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          details: {
            errorMessage: reason,
            stepsCompleted: completedStages,
            stepsFailed: failedStages,
          },
        },
      });
    } catch (err) {
      this.logger.error('Failed to record upgrade failure', err);
    }
  }

  /**
   * Derive the rollback fields of an UpgradeResult from the stage list, so the
   * two can never disagree about whether a rollback happened.
   */
  private static rollbackOutcome(stages: UpgradeStageResult[]): {
    rollbackTriggered: boolean;
    rollbackSucceeded?: boolean;
  } {
    const rollback = stages.find((s) => s.stage === UpgradeStage.ROLLBACK);

    return rollback
      ? { rollbackTriggered: true, rollbackSucceeded: rollback.success }
      : { rollbackTriggered: false };
  }

  /**
   * Build a failure result object.
   */
  private buildFailureResult(
    upgradeId: string,
    toVersion: string,
    stages: UpgradeStageResult[],
    startTime: number,
    errorMessage: string,
  ): UpgradeResult {
    return {
      success: false,
      upgradeId,
      toVersion,
      stages,
      ...UpgradeService.rollbackOutcome(stages),
      duration: Date.now() - startTime,
      error: errorMessage,
    };
  }

  /**
   * Get the current Idenplane version.
   *
   * Previously shelled out to `node -p "require("./package.json").version"`.
   * The shell stripped the inner quotes, so node evaluated
   * `require(./package.json).version` — a SyntaxError — and the catch returned
   * 'unknown' every single time. Every upgrade_audit_log.fromVersion written
   * before this fix therefore reads 'unknown'. APP_VERSION reads the same
   * package.json directly and is already used by the versioning module.
   */
  getCurrentVersion(): string {
    return APP_VERSION;
  }

  /**
   * Generate a unique upgrade ID.
   */
  private generateUpgradeId(): string {
    const timestamp = Date.now().toString(36);
    const random = Math.random().toString(36).substring(2, 8);
    return `upg-${timestamp}-${random}`;
  }
}
