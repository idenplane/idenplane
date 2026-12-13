jest.mock('child_process', () => ({
  execFile: jest.fn(),
}));

jest.mock('fs', () => ({
  existsSync: jest.fn(),
  statSync: jest.fn(),
  readdirSync: jest.fn(),
  mkdirSync: jest.fn(),
  readFileSync: jest.fn(),
  unlinkSync: jest.fn(),
  renameSync: jest.fn(),
  rmSync: jest.fn(),
  realpathSync: jest.fn(),
  lstatSync: jest.fn(),
  openSync: jest.fn(),
  closeSync: jest.fn(),
}));

jest.mock('./restore-schema.js', () => ({ restoreSchema: jest.fn() }));

import { restoreSchema } from './restore-schema.js';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { DatabaseBackupService } from './database-backup.service.js';

const mockExec = execFile as unknown as jest.Mock;
const mockFs = fs as jest.Mocked<typeof fs>;
const mockReadDir = fs.readdirSync as unknown as jest.Mock<string[]>;
const mockRealpath = fs.realpathSync as unknown as jest.Mock<string>;
const mockLstat = fs.lstatSync as unknown as jest.Mock;
const archiveName = 'idenplane-backup-2026-12-13T15-20-00-000Z';

const archivePath = path.resolve('/backups', archiveName + '.dump');

/** Flatten an execFile call into "cmd arg arg …" for readable assertions. */
const callToString = (call: unknown[]) =>
  `${String(call[0])} ${(call[1] as string[]).join(' ')}`;

const findCall = (cmd: string) =>
  mockExec.mock.calls.find((c) => c[0] === cmd) as unknown[] | undefined;

describe('DatabaseBackupService', () => {
  const ORIGINAL_ENV = process.env;

  const buildService = (env: Record<string, string | undefined> = {}) => {
    process.env = { ...ORIGINAL_ENV, ...env } as NodeJS.ProcessEnv;
    return new DatabaseBackupService();
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockExec.mockImplementation((...args) => args.at(-1)(null, '', ''));
    mockReadDir.mockReturnValue([]);
    mockFs.existsSync.mockReturnValue(true);
    mockRealpath.mockImplementation((input: string) => path.resolve(input));
    mockLstat.mockImplementation((_input, options) =>
      options?.throwIfNoEntry === false ? undefined : { isFile: () => true },
    );
    mockFs.openSync.mockReturnValue(123);
    mockFs.statSync.mockReturnValue({ size: 5_000_000 } as fs.Stats);
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  describe('connection parameters', () => {
    // The bug this guards: only the database *name* was read from DATABASE_URL.
    // Host/port/user fell back to localhost/5432/postgres, so in Docker — where
    // DATABASE_URL points at host `db` — pg_dump dialled localhost and failed.
    it('takes host, port, user and database from DATABASE_URL', async () => {
      const service = buildService({
        DATABASE_URL: 'postgresql://appuser:secret@db:6543/idenplane',
        PGHOST: undefined,
        PGPORT: undefined,
        PGUSER: undefined,
        PGPASSWORD: undefined,
        DATABASE_USERNAME: undefined,
        DATABASE_PASSWORD: undefined,
      });

      await service.createBackup('test');

      const args = callToString(findCall('pg_dump')!);
      expect(args).toContain('-h db');
      expect(args).toContain('-p 6543');
      expect(args).toContain('-U appuser');
      expect(args).toContain('-d idenplane');
      expect(args).not.toContain('localhost');
    });

    it('decodes percent-encoded credentials', async () => {
      // A password of  p@ss/w:rd  must round-trip, or auth fails in a way that
      // looks like a wrong password rather than a parsing bug.
      const service = buildService({
        DATABASE_URL:
          'postgresql://user%40corp:p%40ss%2Fw%3Ard@db:5432/idenplane',
        PGUSER: undefined,
        PGPASSWORD: undefined,
        DATABASE_USERNAME: undefined,
        DATABASE_PASSWORD: undefined,
      });

      await service.createBackup();

      const call = findCall('pg_dump')!;
      expect(callToString(call)).toContain('-U user@corp');
      expect((call[2] as { env: NodeJS.ProcessEnv }).env.PGPASSWORD).toBe(
        'p@ss/w:rd',
      );
    });

    it('never puts the password in argv', async () => {
      const service = buildService({
        DATABASE_URL: 'postgresql://u:hunter2@db:5432/idenplane',
      });

      await service.createBackup();

      expect(callToString(findCall('pg_dump')!)).not.toContain('hunter2');
    });

    it('treats PGHOST as an override, not a default', async () => {
      const service = buildService({
        DATABASE_URL: 'postgresql://u:p@db:5432/idenplane',
        PGHOST: 'pgbouncer',
      });

      await service.createBackup();

      expect(callToString(findCall('pg_dump')!)).toContain('-h pgbouncer');
    });

    it('fails loudly on a non-postgres DATABASE_URL rather than dumping the wrong database', async () => {
      const service = buildService({
        DATABASE_URL: 'mysql://u:p@db:3306/idenplane',
      });

      const result = await service.createBackup();

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/PostgreSQL/i);
      expect(findCall('pg_dump')).toBeUndefined();
    });
  });

  describe('archive format', () => {
    // pg_dump -Fc writes a custom-format archive whose magic bytes are "PGDMP".
    // It was being written to a file named .sql.gz, and restoreBackup branched
    // on that suffix and ran gunzipSync — which throws on every archive this
    // service has ever produced.
    // Regression guard: including upgrade_audit_log meant a rollback restored
    // the table it was being recorded in, wiping the backup path, the failure
    // reason and the rollback record — and leaving a stale IN_PROGRESS row that
    // blocks further upgrades. Caught by the real failure/rollback e2e spec.
    it('excludes the upgrade audit log from the dump', async () => {
      const service = buildService({
        DATABASE_URL: 'postgresql://u:p@db:5432/idenplane',
      });

      await service.createBackup();

      expect(callToString(findCall('pg_dump')!)).toContain(
        '--exclude-table=upgrade_audit_log',
      );
    });

    it('writes a .dump file, not .sql.gz', async () => {
      const service = buildService({
        DATABASE_URL: 'postgresql://u:p@db:5432/idenplane',
      });

      const result = await service.createBackup('pre-upgrade-1.0.0');

      expect(result.backupPath).toMatch(/\.dump$/);
      expect(result.backupPath).not.toMatch(/\.gz$/);
    });

    it('streams the named archive into a clean schema using the configured PostgreSQL user', async () => {
      const service = buildService({
        DATABASE_URL: 'postgresql://u:p@db:5432/idenplane',
        PGHOST: undefined,
        PGPORT: undefined,
        PGUSER: undefined,
        BACKUP_DIR: '/backups',
      });

      expect((await service.restoreBackup(archivePath)).success).toBe(true);
      expect(restoreSchema).toHaveBeenCalledWith(
        'pg_restore',
        'psql',
        ['-h', 'db', '-p', '5432', '-U', 'u', '-d', 'idenplane'],
        archivePath,
        expect.objectContaining({ PGPASSWORD: 'p' }),
        undefined,
      );
    });

    it('removes a partial dump on failure and prunes only after success', async () => {
      const service = buildService({ BACKUP_RETENTION_DAYS: '7' });
      const prune = jest.spyOn(service, 'cleanupOldBackups');
      mockExec.mockImplementationOnce((...args) => {
        args.at(-1)(new Error('pg_dump failed'), '', '');
      });

      expect((await service.createBackup()).success).toBe(false);
      const partial = (findCall('pg_dump')![1] as string[]).at(-1);
      expect(partial).toMatch(/\.dump\.partial$/);
      expect(mockFs.rmSync).toHaveBeenCalledWith(partial, { force: true });
      expect(prune).not.toHaveBeenCalled();

      const result = await service.createBackup();
      expect(result.success).toBe(true);
      expect(mockFs.renameSync).toHaveBeenCalledWith(
        expect.stringMatching(/\.dump\.partial$/),
        path.resolve(result.backupPath!),
      );
      expect(prune).toHaveBeenCalledWith(7);
    });

    it('keeps the newest three managed backups and leaves manual dumps alone', () => {
      const service = buildService({ BACKUP_DIR: '/backups' });
      const files = [
        `${archiveName}-today.dump`,
        `${archiveName}-older.dump`,
        `${archiveName}-old.dump`,
        `${archiveName}-oldest.dump`,
        'manual.dump',
      ];
      mockReadDir.mockReturnValue(files);
      mockFs.statSync.mockImplementation((file) => {
        const days = [0, 8, 9, 10, 20][
          files.indexOf(String(file).split(/[\\/]/).at(-1)!)
        ];
        return {
          size: 5_000,
          birthtime: new Date(Date.now() - days * 86_400_000),
        } as fs.Stats;
      });
      expect(service.cleanupOldBackups(7)).toBe(1);
      expect(mockFs.unlinkSync).toHaveBeenCalledTimes(1);
      expect(mockFs.unlinkSync).toHaveBeenCalledWith(
        path.join(path.resolve('/backups'), `${archiveName}-oldest.dump`),
      );
    });

    it('removes only incomplete upgrade archives after an interrupted process', () => {
      const service = buildService({ BACKUP_DIR: '/backups' });
      mockReadDir.mockReturnValue([
        `${archiveName}-x.dump.partial`,
        `${archiveName}-y.dump`,
        'idenplane-backup-x.dump.partial',
        'unrelated.partial',
      ]);
      service.cleanupPartialBackups();
      expect(mockFs.rmSync).toHaveBeenCalledTimes(1);
      expect(mockFs.rmSync).toHaveBeenCalledWith(
        path.join(path.resolve('/backups'), `${archiveName}-x.dump.partial`),
        { force: true },
      );
    });

    it('lists only .dump archives', async () => {
      const service = buildService({ BACKUP_DIR: '/backups' });
      mockReadDir.mockReturnValue([
        `${archiveName}-new.dump`,
        'idenplane-backup-new.dump',
        'idenplane-backup-legacy.sql.gz', // never actually gzip, unrestorable
        'notes.txt',
      ]);
      mockFs.statSync.mockReturnValue({
        size: 1000,
        birthtime: new Date(),
      } as fs.Stats);

      const listed = service.listBackups().map((b) => b.filename);

      expect(listed).toEqual([`${archiveName}-new.dump`]);
    });
  });

  it('sets a configurable timeout that kills a stalled pg_dump', async () => {
    const service = buildService({ PG_BACKUP_TIMEOUT_MS: '42000' });
    await service.createBackup();
    expect(findCall('pg_dump')?.[2]).toMatchObject({
      timeout: 42000,
      killSignal: 'SIGKILL',
    });
  });

  it('checks ownership with the same PostgreSQL role as a restore', async () => {
    const service = buildService({
      DATABASE_URL: 'postgresql://app:p@db/idenplane',
      PGUSER: 'restore_role',
      PGHOST: undefined,
      PG_TOOLS_TIMEOUT_MS: '7000',
    });
    mockExec.mockImplementationOnce((...args) =>
      args.at(-1)(null, {
        stdout: 'The restore role cannot drop TABLE public.users.\n',
      }),
    );

    await expect(service.checkRestorePermissions()).resolves.toEqual([
      'The restore role cannot drop TABLE public.users.',
    ]);
    const probe = findCall('psql')!;
    expect(callToString(probe)).toContain('-U restore_role');
    expect(callToString(probe)).toContain("pg_has_role(owner, 'USAGE')");
    expect(probe[2]).toMatchObject({ timeout: 7000, killSignal: 'SIGKILL' });
  });

  describe('verifyBackup', () => {
    it('reads the archive table of contents, not just the file size', async () => {
      const service = buildService({
        BACKUP_DIR: '/backups',
        PG_TOOLS_TIMEOUT_MS: '12000',
      });

      expect(await service.verifyBackup(archivePath)).toBe(true);

      const args = callToString(findCall('pg_restore')!);
      expect(args).toContain('--list');
      expect(findCall('pg_restore')?.[2]).toMatchObject({
        timeout: 12000,
        killSignal: 'SIGKILL',
      });
    });

    it('rejects an archive whose table of contents cannot be read', async () => {
      // A file truncated by a full disk still passes a size check but has no
      // readable TOC — and this runs immediately before a rollback trusts it.
      const service = buildService({ BACKUP_DIR: '/backups' });
      mockExec.mockImplementation((...args) => {
        args.at(-1)(
          new Error('pg_restore: error: did not find magic string'),
          '',
          '',
        );
      });

      expect(await service.verifyBackup(archivePath)).toBe(false);
    });

    it('rejects a missing or trivially small file without shelling out', async () => {
      const service = buildService({ BACKUP_DIR: '/backups' });
      mockLstat.mockReturnValue({ isFile: () => false });

      expect(await service.verifyBackup(archivePath)).toBe(false);
      expect(mockExec).not.toHaveBeenCalled();
    });
  });

  describe('client tool selection (pgBinDir)', () => {
    const noPgBinDir = { PG_BIN_DIR: undefined };
    // path.join uses backslashes when the suite runs on Windows.
    const posix = (p: unknown) => String(p).split('\\').join('/');

    it('uses PATH while the server major is unknown', async () => {
      const service = buildService(noPgBinDir);
      expect(service.pgBinDir()).toBeNull();
      await service.clientMajorVersion();
      expect(mockExec.mock.calls[0][0]).toBe('pg_dump');
    });

    it('uses the Alpine directory for the server major when it is installed', async () => {
      const service = buildService(noPgBinDir);
      mockFs.existsSync.mockImplementation(
        (p) => posix(p) === '/usr/libexec/postgresql17/pg_dump',
      );
      service.setServerMajor(17);

      expect(service.pgBinDir()).toBe('/usr/libexec/postgresql17');
      await service.createBackup('t');
      const dump = mockExec.mock.calls.find((c) =>
        String(c[0]).endsWith('pg_dump'),
      );
      expect(posix(dump?.[0])).toBe('/usr/libexec/postgresql17/pg_dump');
    });

    it('falls back to the Debian directory, then to PATH', async () => {
      const service = buildService(noPgBinDir);
      mockFs.existsSync.mockImplementation(
        (p) => posix(p) === '/usr/lib/postgresql/16/bin/pg_dump',
      );
      service.setServerMajor(16);
      expect(service.pgBinDir()).toBe('/usr/lib/postgresql/16/bin');

      mockFs.existsSync.mockReturnValue(false);
      expect(service.pgBinDir()).toBeNull();
    });

    it('lets PG_BIN_DIR override the detected directory', async () => {
      const service = buildService({ PG_BIN_DIR: '/opt/pg/bin' });
      service.setServerMajor(17);
      expect(service.pgBinDir()).toBe('/opt/pg/bin');
    });
  });

  describe('pgToolsAvailable', () => {
    it('reports available when all client tools respond', async () => {
      expect((await buildService().pgToolsAvailable()).available).toBe(true);
    });

    it('reports unavailable, naming the missing binary', async () => {
      const service = buildService();
      mockExec.mockImplementation((cmd: string, ...args) => {
        args.at(-1)(cmd === 'psql' ? new Error('ENOENT') : null, '', '');
      });

      const { available, detail } = await service.pgToolsAvailable();

      expect(available).toBe(false);
      expect(detail).toContain('psql');
    });
  });
});
