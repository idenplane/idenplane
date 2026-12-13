import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { restoreSchema } from './restore-schema.js';
import { restorePermissionProblems } from './restore-objects.js';
import {
  postgresToolKillSignal,
  postgresToolTimeout,
} from './postgres-tool-timeouts.js';

const exec = promisify(execFile);
const backupFilenamePattern =
  /^idenplane-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:-[A-Za-z0-9_-]*)?\.dump$/;
const partialSuffix = '.partial';

function isBackupFilename(filename: string, partial = false): boolean {
  return partial
    ? filename.endsWith(partialSuffix) &&
        backupFilenamePattern.test(filename.slice(0, -partialSuffix.length))
    : backupFilenamePattern.test(filename);
}

export interface BackupResult {
  success: boolean;
  backupPath?: string;
  backupSize?: string;
  duration?: number;
  error?: string;
  timestamp: Date;
}

export interface BackupMetadata {
  backupPath: string;
  backupSize: string;
  timestamp: Date;
  databaseName: string;
  checksum?: string;
}

export interface BackupListing {
  path: string;
  filename: string;
  size: string;
  created: Date;
  age: number; // in days
}

/**
 * DatabaseBackupService
 *
 * Handles automatic pre-migration database backups using pg_dump.
 * Creates compressed PostgreSQL database backups before any upgrade
 * operation to ensure data safety.
 */
@Injectable()
export class DatabaseBackupService implements OnModuleInit {
  private readonly logger = new Logger(DatabaseBackupService.name);
  private readonly backupDirectory: string;

  /**
   * Major version of the PostgreSQL server, once known. It picks which
   * installed pg_dump / pg_restore to run (see pgBinDir), because a backup is
   * only restorable when the client major equals the server major.
   */
  private serverMajor: number | null = null;

  constructor(@Optional() private readonly prisma?: PrismaService) {
    // Default backup directory within project
    this.backupDirectory = process.env.BACKUP_DIR || './backups';
  }

  async onModuleInit(): Promise<void> {
    if (!this.prisma) return;
    try {
      const rows = await this.prisma.$queryRaw<
        Array<{ server_version_num: string }>
      >`SHOW server_version_num`;
      const num = Number(rows[0]?.server_version_num);
      if (Number.isFinite(num) && num > 0) {
        this.setServerMajor(Math.floor(num / 10000));
      }
    } catch {
      // The database may not be reachable yet; pre-validation reads the
      // version again before any upgrade and calls setServerMajor.
    }
  }

  /** Record the server major so the matching client tools are used. */
  setServerMajor(major: number | null): void {
    this.serverMajor = major;
  }

  /**
   * Directory holding the PostgreSQL client tools to use, or null for PATH.
   *
   * 1. PG_BIN_DIR, when set, always wins.
   * 2. Otherwise, when the server major is known, the version-specific
   *    directory for that major if it is installed: /usr/libexec/postgresqlN
   *    (Alpine, which the image uses; it ships several client majors side by
   *    side) or /usr/lib/postgresql/N/bin (Debian and Ubuntu).
   * 3. Otherwise PATH.
   *
   * Pre-validation still compares the chosen client with the server, so a
   * wrong choice fails the upgrade before it starts.
   */
  pgBinDir(): string | null {
    const configured = process.env.PG_BIN_DIR?.trim();
    if (configured) return configured;
    const major = this.serverMajor;
    if (major === null) return null;
    for (const dir of [
      `/usr/libexec/postgresql${major}`,
      `/usr/lib/postgresql/${major}/bin`,
    ]) {
      if (fs.existsSync(path.join(dir, 'pg_dump'))) return dir;
    }
    return null;
  }

  /** Command for a PostgreSQL client tool, resolved through pgBinDir. */
  private pgTool(tool: 'pg_dump' | 'pg_restore' | 'psql'): string {
    const dir = this.pgBinDir();
    return dir ? path.join(dir, tool) : tool;
  }

  /**
   * Create a full database backup before upgrade operations.
   *
   * @param label Optional label for the backup (e.g., 'pre-upgrade-v2.1.0')
   * @returns BackupResult with success status and backup details
   */
  async createBackup(
    label?: string,
    signal?: AbortSignal,
  ): Promise<BackupResult> {
    const startTime = Date.now();
    const timestamp = new Date();
    const timestampStr = timestamp.toISOString().replace(/[:.]/g, '-');
    const safeLabel = label ? `-${label.replace(/[^a-zA-Z0-9-_]/g, '')}` : '';
    // `.dump`, not `.sql.gz`: pg_dump is invoked with -Fc, which writes a
    // PostgreSQL custom-format archive (magic bytes "PGDMP"), not gzipped SQL.
    // The old name was a lie that restoreBackup then believed — it branched on
    // the .gz suffix and ran gunzipSync, which throws on every archive this
    // service has ever produced.
    const backupFilename = `idenplane-backup-${timestampStr}${safeLabel}.dump`;
    const backupPath = path.join(this.backupDirectory, backupFilename);
    let partialPath: string | undefined;

    this.logger.log(`Starting database backup: ${backupFilename}`);

    try {
      // Ensure backup directory exists
      this.ensureBackupDirectory();

      // Connection details come from DATABASE_URL (PG* override them).
      const { database: dbName } = this.pgConnParams();

      const root = fs.realpathSync(this.backupDirectory);
      const destination = this.backupEntry(root, backupFilename);
      const partial = this.backupEntry(
        root,
        backupFilename + partialSuffix,
        true,
      );
      // Claim the temporary name without opening any pre-existing file or symlink.
      const fd = fs.openSync(partial, 'wx', 0o600);
      partialPath = partial;
      fs.closeSync(fd);

      // Build pg_dump argument vector and run it WITHOUT a shell. Passing args
      // as an array to execFile means no value is ever interpreted by a
      // shell, eliminating command injection (CodeQL js/command-line-injection).
      const pgDumpArgs = this.buildPgDumpArgs(
        dbName,
        this.regularBackupFile(root, partial),
      );

      this.logger.debug(
        `Executing: ${this.pgTool('pg_dump')} ${pgDumpArgs.join(' ')}`,
      );

      // Execute pg_dump (password supplied via PGPASSWORD env, never argv).
      await exec(this.pgTool('pg_dump'), pgDumpArgs, {
        env: this.pgEnv(),
        signal,
        timeout: postgresToolTimeout('PG_BACKUP_TIMEOUT_MS'),
        killSignal: postgresToolKillSignal,
      });
      if (fs.lstatSync(destination, { throwIfNoEntry: false })) {
        throw new Error('Backup archive already exists');
      }
      fs.renameSync(this.regularBackupFile(root, partial), destination);
      partialPath = undefined;
      const retentionDays = Number(process.env.BACKUP_RETENTION_DAYS || 30);
      this.cleanupOldBackups(
        Number.isFinite(retentionDays) && retentionDays > 0
          ? retentionDays
          : 30,
      );

      const duration = Date.now() - startTime;
      const backupSize = this.getFileSize(backupPath);

      this.logger.log(
        `Database backup completed successfully in ${(duration / 1000).toFixed(1)}s: ${backupFilename} (${backupSize})`,
      );

      return {
        success: true,
        backupPath,
        backupSize,
        duration,
        timestamp,
      };
    } catch (err) {
      const duration = Date.now() - startTime;
      const errorMessage = err instanceof Error ? err.message : String(err);

      if (partialPath && fs.existsSync(partialPath)) {
        try {
          fs.rmSync(this.resolveBackupFile(partialPath, true), { force: true });
        } catch (cleanupError) {
          this.logger.warn(
            `Could not remove partial backup: ${partialPath}`,
            cleanupError,
          );
        }
      }

      this.logger.error(
        `Database backup failed after ${duration}ms: ${errorMessage}`,
      );

      return {
        success: false,
        timestamp,
        error: errorMessage,
      };
    }
  }

  /**
   * Restore a database from a backup file.
   *
   * @param backupPath Path to the custom-format backup file
   * @returns BackupResult with restore status
   */
  async restoreBackup(
    backupPath: string,
    signal?: AbortSignal,
  ): Promise<BackupResult> {
    const startTime = Date.now();
    const timestamp = new Date();

    try {
      const archive = this.resolveBackupFile(backupPath);
      this.logger.log(`Starting database restore from: ${archive}`);
      await restoreSchema(
        this.pgTool('pg_restore'),
        this.pgTool('psql'),
        this.psqlConnectionArgs(),
        archive,
        this.pgEnv(),
        signal,
      );

      const duration = Date.now() - startTime;

      this.logger.log(
        `Database restore completed successfully in ${(duration / 1000).toFixed(1)}s`,
      );

      return {
        success: true,
        backupPath,
        duration,
        timestamp,
      };
    } catch (err) {
      const duration = Date.now() - startTime;
      const errorMessage = err instanceof Error ? err.message : String(err);

      this.logger.error(
        `Database restore failed after ${duration}ms: ${errorMessage}`,
      );

      return {
        success: false,
        backupPath,
        timestamp,
        error: errorMessage,
      };
    }
  }

  /**
   * List all available backups in the backup directory.
   *
   * @returns Array of BackupListing objects with backup information
   */
  listBackups(): BackupListing[] {
    const backups: BackupListing[] = [];

    try {
      if (!fs.existsSync(this.backupDirectory)) {
        return backups;
      }

      const root = fs.realpathSync(this.backupDirectory);
      const files = fs.readdirSync(root);
      const now = new Date();

      for (const file of files) {
        if (!isBackupFilename(file)) continue;
        const candidate = this.backupEntry(root, file);
        let stats: fs.Stats;
        try {
          stats = fs.statSync(this.regularBackupFile(root, candidate));
        } catch {
          continue;
        }
        const created =
          stats.birthtime.getTime() > 0 ? stats.birthtime : stats.mtime;

        backups.push({
          path: path.join(this.backupDirectory, file),
          filename: file,
          size: this.formatFileSize(stats.size),
          created,
          age: Math.floor(
            (now.getTime() - created.getTime()) / (1000 * 60 * 60 * 24),
          ),
        });
      }

      // Sort by creation date, newest first
      backups.sort((a, b) => b.created.getTime() - a.created.getTime());
    } catch (err) {
      this.logger.error('Failed to list backups', err);
    }

    return backups;
  }

  /** Called with the upgrade lock held, so no running dump owns a partial file. */
  cleanupPartialBackups(): void {
    try {
      if (!fs.existsSync(this.backupDirectory)) return;
      const root = fs.realpathSync(this.backupDirectory);
      for (const name of fs.readdirSync(root)) {
        if (!isBackupFilename(name, true)) continue;
        try {
          const candidate = this.backupEntry(root, name, true);
          fs.rmSync(this.regularBackupFile(root, candidate), { force: true });
        } catch (err) {
          this.logger.warn(`Could not remove partial backup: ${name}`, err);
        }
      }
    } catch (err) {
      this.logger.warn('Could not clean up interrupted database backups', err);
    }
  }

  /**
   * Delete old backups to manage storage.
   *
   * @param maxAgeDays Delete backups older than this many days (default: 30)
   * @param keepMinimum Keep at least this many backups regardless of age (default: 3)
   * @returns Number of backups deleted
   */
  cleanupOldBackups(maxAgeDays = 30, keepMinimum = 3): number {
    const backups = this.listBackups();
    const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
    let deletedCount = 0;

    // Sort by creation date, newest first
    const sortedBackups = [...backups].sort(
      (a, b) => b.created.getTime() - a.created.getTime(),
    );

    for (let i = 0; i < sortedBackups.length; i++) {
      const backup = sortedBackups[i];

      // Always keep at least keepMinimum backups
      if (i < keepMinimum) {
        continue;
      }

      // Delete if older than maxAgeDays
      if (backup.created.getTime() < cutoff) {
        try {
          fs.unlinkSync(this.resolveBackupFile(backup.path));
          this.logger.log(`Deleted old backup: ${backup.filename}`);
          deletedCount++;
        } catch (err) {
          this.logger.warn(`Failed to delete backup: ${backup.path}`, err);
        }
      }
    }

    return deletedCount;
  }

  /**
   * Verify backup file integrity by checking file exists and has content.
   *
   * @param backupPath Path to backup file
   * @returns true if backup is valid, false otherwise
   */
  async verifyBackup(
    backupPath: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    try {
      const archive = this.resolveBackupFile(backupPath);
      const stats = fs.statSync(archive);
      if (stats.size <= 1024) {
        return false;
      }

      // Ask PostgreSQL to read the archive's header and table of contents
      // before a rollback depends on it. Reading all the data happens during
      // the transactional restore.
      await exec(this.pgTool('pg_restore'), ['--list', archive], {
        timeout: postgresToolTimeout('PG_TOOLS_TIMEOUT_MS'),
        killSignal: postgresToolKillSignal,
        maxBuffer: 16 * 1024 * 1024,
        signal,
      });

      return true;
    } catch (err) {
      this.logger.warn(
        `Backup verification failed for ${backupPath}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }

  /**
   * SHA-256 of a backup file, so a restore can confirm it is reading the same
   * bytes that were written. BackupMetadata has always declared a `checksum`
   * field; nothing ever populated it.
   */
  checksum(backupPath: string): string | undefined {
    try {
      return createHash('sha256')
        .update(fs.readFileSync(this.resolveBackupFile(backupPath)))
        .digest('hex');
    } catch {
      return undefined;
    }
  }

  /**
   * Connection parameters for the pg_* tools.
   *
   * Previously only the database *name* was taken from DATABASE_URL; host, port
   * and user fell back to hardcoded defaults of localhost/5432/postgres. In the
   * shipped Docker setup DATABASE_URL points at host `postgres`, so pg_dump
   * dialled localhost and the backup failed — and none of PGHOST/PGPORT/PGUSER
   * are set anywhere in docker-compose, the Dockerfile or the Helm chart.
   *
   * DATABASE_URL is now the source of truth and the PG* variables are
   * *overrides*, for the case where the pg tools must reach the server by a
   * different route than the app does (a sidecar, a bouncer, a socket path).
   */
  private pgConnParams(): {
    host: string;
    port: string;
    user: string;
    password: string;
    database: string;
  } {
    const env = process.env;
    const parsed = this.parseDatabaseUrl(env.DATABASE_URL);

    return {
      host: env.PGHOST || parsed.host,
      port: env.PGPORT || parsed.port,
      user: env.PGUSER || env.DATABASE_USERNAME || parsed.user,
      password: env.PGPASSWORD || env.DATABASE_PASSWORD || parsed.password,
      database: parsed.database,
    };
  }

  /**
   * Parse a postgres connection URL into its components.
   *
   * Uses the URL parser rather than a regex so percent-encoded credentials are
   * decoded correctly — a password containing '@' or '/' is encoded in the URL
   * and must be decoded before it reaches PGPASSWORD, or authentication fails
   * in a way that looks like a wrong password.
   */
  private parseDatabaseUrl(databaseUrl: string | undefined): {
    host: string;
    port: string;
    user: string;
    password: string;
    database: string;
  } {
    const empty = {
      host: 'localhost',
      port: '5432',
      user: 'postgres',
      password: '',
      database: 'postgres',
    };

    if (!databaseUrl) {
      return empty;
    }

    try {
      const url = new URL(databaseUrl);

      if (!/^postgres(ql)?:$/.test(url.protocol)) {
        throw new Error(
          `Unsupported database protocol '${url.protocol}' — the upgrade ` +
            'backup flow requires PostgreSQL.',
        );
      }

      return {
        host: url.hostname || empty.host,
        port: url.port || empty.port,
        user: url.username ? decodeURIComponent(url.username) : empty.user,
        password: url.password ? decodeURIComponent(url.password) : '',
        database: url.pathname.replace(/^\//, '') || empty.database,
      };
    } catch (err) {
      // A malformed URL must not silently degrade to dumping the wrong
      // database on localhost — surface it to the caller.
      throw new Error(
        `Could not parse DATABASE_URL: ${
          err instanceof Error ? err.message : String(err)
        }`,
        { cause: err },
      );
    }
  }

  /**
   * Whether the PostgreSQL client tools (see pgBinDir) respond.
   *
   * When they are missing, the pre-upgrade validator fails the run *before*
   * anything touches the database — rather than at the backup stage, or worse,
   * at rollback time when a backup is already needed.
   */
  async pgToolsAvailable(): Promise<{ available: boolean; detail: string }> {
    for (const tool of ['pg_dump', 'pg_restore', 'psql'] as const) {
      try {
        await exec(this.pgTool(tool), ['--version'], {
          timeout: postgresToolTimeout('PG_TOOLS_TIMEOUT_MS'),
          killSignal: postgresToolKillSignal,
        });
      } catch {
        return {
          available: false,
          detail: `${this.pgTool(tool)} was not found. Install the PostgreSQL client matching the server's major version, or set PG_BIN_DIR to its bin directory.`,
        };
      }
    }
    return {
      available: true,
      detail: 'pg_dump, pg_restore and psql are available',
    };
  }

  /**
   * Major version of the installed pg_dump, or null if it cannot be determined.
   */
  async clientMajorVersion(): Promise<number | null> {
    try {
      const { stdout } = await exec(this.pgTool('pg_dump'), ['--version'], {
        encoding: 'utf-8',
        timeout: postgresToolTimeout('PG_TOOLS_TIMEOUT_MS'),
        killSignal: postgresToolKillSignal,
      });
      const match = stdout.match(/(\d+)/);
      return match ? parseInt(match[1], 10) : null;
    } catch {
      return null;
    }
  }

  /** Check the same connection and role that pg_restore's psql will use. */
  async checkRestorePermissions(): Promise<string[]> {
    const { stdout } = await exec(
      this.pgTool('psql'),
      [
        ...this.psqlConnectionArgs(),
        '-X',
        '--quiet',
        '--no-password',
        '--tuples-only',
        '--no-align',
        '--set=ON_ERROR_STOP=1',
        '--command',
        'SET search_path = pg_catalog',
        '--command',
        restorePermissionProblems,
      ],
      {
        env: this.pgEnv(),
        timeout: postgresToolTimeout('PG_TOOLS_TIMEOUT_MS'),
        killSignal: postgresToolKillSignal,
      },
    );
    return stdout.trim().split('\n').filter(Boolean);
  }

  private psqlConnectionArgs(): string[] {
    const { host, port, user, database } = this.pgConnParams();
    return ['-h', host, '-p', port, '-U', user, '-d', database];
  }

  /**
   * Environment for pg_* child processes: the connection password is passed via
   * PGPASSWORD rather than on the command line (avoids leaking it in argv / ps).
   */
  private pgEnv(): NodeJS.ProcessEnv {
    const { password } = this.pgConnParams();
    return password
      ? { ...process.env, PGPASSWORD: password }
      : { ...process.env };
  }

  /**
   * pg_dump argument vector (no shell — passed straight to execFile).
   *
   * upgrade_audit_log is deliberately excluded. It records upgrades; it is not
   * application data that should be rewound by one. Including it meant a
   * rollback destroyed the very record of the failure that triggered it:
   *
   *   1. INITIALIZATION writes the audit row (status IN_PROGRESS).
   *   2. BACKUP dumps the database — capturing that row as IN_PROGRESS — and
   *      then updates it with the archive path.
   *   3. The migration fails; the rollback restores the archive, reverting the
   *      table to step 2's contents.
   *
   * The result was a row stuck at IN_PROGRESS with no backupId, no failure
   * reason and no rollback record — and, since #1199, a stale IN_PROGRESS row
   * blocks every further upgrade for the two-hour TTL. The restore leaves
   * the audit table in place and excludes it from object cleanup.
   *
   * Found by test/upgrade-failure-rollback.e2e-spec.ts, which is the first test
   * to run a failing upgrade against a real database.
   */
  private buildPgDumpArgs(databaseName: string, outputPath: string): string[] {
    const { host, port, user } = this.pgConnParams();
    return [
      '-h',
      host,
      '-p',
      port,
      '-U',
      user,
      '-d',
      databaseName,
      '--exclude-table=upgrade_audit_log',
      '--no-password',
      '-Fc', // Custom format — required for pg_restore's selective/parallel modes
      '-Z',
      '6', // Compression level 6
      '-f',
      outputPath,
    ];
  }

  /**
   * Ensure backup directory exists, create if necessary.
   */
  private ensureBackupDirectory(): void {
    if (!fs.existsSync(this.backupDirectory)) {
      fs.mkdirSync(this.backupDirectory, { recursive: true });
      this.logger.debug(`Created backup directory: ${this.backupDirectory}`);
    }
  }

  private backupEntry(root: string, filename: string, partial = false): string {
    if (!isBackupFilename(filename, partial)) {
      throw new Error('Invalid backup filename');
    }
    const target = path.resolve(root, path.basename(filename));
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (!target.startsWith(prefix)) {
      throw new Error('Backup file is outside the configured backup directory');
    }
    return target;
  }

  private regularBackupFile(root: string, candidate: string): string {
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    const resolved = fs.realpathSync(candidate);
    if (
      !resolved.startsWith(prefix) ||
      resolved !== candidate ||
      !fs.lstatSync(candidate).isFile()
    ) {
      throw new Error(
        'Backup file must be a regular file inside the configured backup directory',
      );
    }
    return resolved;
  }

  private resolveBackupFile(filePath: string, partial = false): string {
    const configured = path.resolve(this.backupDirectory);
    const root = fs.realpathSync(configured);
    const filename = path.basename(filePath);
    const candidate = this.backupEntry(root, filename, partial);
    const supplied = path.resolve(filePath);
    if (
      filePath.split(/[\\/]/).includes('..') ||
      (filePath !== filename &&
        supplied !== candidate &&
        supplied !== path.join(configured, filename))
    ) {
      throw new Error('Backup file is outside the configured backup directory');
    }
    return this.regularBackupFile(root, candidate);
  }

  /**
   * Get file size in human-readable format.
   */
  private getFileSize(filePath: string): string {
    try {
      const stats = fs.statSync(this.resolveBackupFile(filePath));
      return this.formatFileSize(stats.size);
    } catch {
      return 'unknown';
    }
  }

  /**
   * Format bytes into human-readable size.
   */
  private formatFileSize(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let size = bytes;
    let unitIndex = 0;

    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024;
      unitIndex++;
    }

    return `${size.toFixed(1)} ${units[unitIndex]}`;
  }
}
