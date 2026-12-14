/**
 * Real pg_dump / pg_restore round-trip.
 *
 * Every other test of DatabaseBackupService mocks child_process, so they prove
 * the argument vector is *built* correctly and nothing about whether it *works*.
 * That gap matters here: the service's central defect (idenplane#1150) was that
 * it wrote a pg_dump custom-format archive into a file named .sql.gz and then
 * tried to gunzip it on restore — a mistake no amount of argv assertion catches,
 * because the argv was fine.
 *
 * This exercises the real binaries against a real server, in a scratch database
 * created and dropped per run. It never touches the application's own database.
 *
 * Skipped, loudly, when pg_dump/pg_restore are unavailable — a test that
 * silently no-ops is worse than one that does not exist.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import { DatabaseBackupService } from '../src/upgrade/database-backup.service';

const pgToolsPresent = (): boolean => {
  for (const tool of ['pg_dump', 'pg_restore', 'psql']) {
    try {
      execFileSync(tool, ['--version'], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      return false;
    }
  }
  return true;
};

const adminUrl =
  process.env['TEST_DATABASE_URL'] ||
  process.env['DATABASE_URL'] ||
  'postgresql://postgres:testpass123@localhost:5432/postgres';

const HAVE_TOOLS = pgToolsPresent();
// CI sets REQUIRE_PG_TOOLS so that a runner without the binaries fails
// here instead of skipping: a skipped run reports green while proving
// nothing about backup and restore.
if (!HAVE_TOOLS && process.env['REQUIRE_PG_TOOLS']) {
  throw new Error(
    '[upgrade-backup-roundtrip] REQUIRE_PG_TOOLS is set but pg_dump, pg_restore or psql is not on PATH.',
  );
}
const describeMaybe = HAVE_TOOLS ? describe : describe.skip;

if (!HAVE_TOOLS) {
  // eslint-disable-next-line no-console
  console.warn(
    '[upgrade-backup-roundtrip] SKIPPED: pg_dump/pg_restore not on PATH. ' +
      'Install postgresql-client to exercise the real backup/restore path.',
  );
}

describeMaybe('upgrade backup/restore round-trip (real pg tools)', () => {
  const scratchDb = `idenplane_bkp_rt_${process.pid}`;
  let backupDir: string;
  let service: DatabaseBackupService;
  let scratchUrl: string;
  const savedEnv: Record<string, string | undefined> = {};

  const adminClient = () => new Client({ connectionString: adminUrl });

  const withScratch = async <T>(fn: (c: Client) => Promise<T>): Promise<T> => {
    const c = new Client({ connectionString: scratchUrl });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  };

  beforeAll(async () => {
    const base = new URL(adminUrl);
    base.pathname = `/${scratchDb}`;
    scratchUrl = base.toString();

    const admin = adminClient();
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${scratchDb}"`);
    await admin.query(`CREATE DATABASE "${scratchDb}"`);
    await admin.end();

    await withScratch(async (c) => {
      await c.query(`
        CREATE TABLE realms (
          id text PRIMARY KEY,
          name text NOT NULL UNIQUE,
          enabled boolean NOT NULL DEFAULT true
        )
      `);
      await c.query(`
        CREATE TABLE users (
          id text PRIMARY KEY,
          realm_id text NOT NULL REFERENCES realms(id),
          username text NOT NULL
        )
      `);
      await c.query('CREATE TABLE upgrade_audit_log (id text PRIMARY KEY)');
      await c.query(
        `INSERT INTO realms (id, name) VALUES ('r1', 'master'), ('r2', 'tenant')`,
      );
      await c.query(
        `INSERT INTO users (id, realm_id, username) VALUES ('u1','r1','admin'), ('u2','r2','alice')`,
      );
    });

    backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'idenplane-bkp-'));

    // The service reads its connection details from the environment, so point
    // it at the scratch database only — never the app's own.
    for (const k of [
      'DATABASE_URL',
      'BACKUP_DIR',
      'PGHOST',
      'PGPORT',
      'PGUSER',
      'PGPASSWORD',
    ]) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    process.env['DATABASE_URL'] = scratchUrl;
    process.env['BACKUP_DIR'] = backupDir;

    service = new DatabaseBackupService();
  }, 60_000);

  afterAll(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }

    try {
      const admin = adminClient();
      await admin.connect();
      // Terminate our own lingering sessions so DROP DATABASE is not blocked.
      await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [scratchDb],
      );
      await admin.query(`DROP DATABASE IF EXISTS "${scratchDb}"`);
      await admin.end();
    } catch {
      /* best effort */
    }

    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }, 60_000);

  it('reports the pg tools as available', async () => {
    expect((await service.pgToolsAvailable()).available).toBe(true);
  });

  it('writes a real custom-format archive without blocking the event loop', async () => {
    const backup = service.createBackup('roundtrip');
    const eventLoopResponded = await Promise.race([
      backup.then(() => false),
      new Promise<boolean>((resolve) => setImmediate(() => resolve(true))),
    ]);
    const result = await backup;

    expect(eventLoopResponded).toBe(true);

    expect(result.success).toBe(true);
    expect(result.backupPath).toMatch(/\.dump$/);
    expect(fs.existsSync(result.backupPath!)).toBe(true);

    // The assertion the whole slice turns on: pg_dump -Fc emits a custom-format
    // archive beginning "PGDMP". The previous code named this .sql.gz and then
    // gunzipped it on restore, which cannot work — gzip starts 1f 8b.
    const head = fs.readFileSync(result.backupPath!).subarray(0, 5).toString();
    expect(head).toBe('PGDMP');
  }, 60_000);

  it('verifies a good archive and rejects a corrupt one', async () => {
    const good = await service.createBackup('verify-good');
    expect(await service.verifyBackup(good.backupPath!)).toBe(true);

    // More than 1 KiB but with no readable archive header.
    const corrupt = good.backupPath!.replace(/\.dump$/, '-corrupt.dump');
    fs.writeFileSync(corrupt, Buffer.alloc(2048));
    expect(await service.verifyBackup(corrupt)).toBe(false);
  }, 60_000);

  it('restores data deleted after the backup was taken', async () => {
    const backup = await service.createBackup('restore-me');
    expect(backup.success).toBe(true);

    await withScratch(async (c) => {
      await c.query(`DELETE FROM users WHERE id = 'u2'`);
      const { rows } = await c.query(`SELECT count(*)::int AS n FROM users`);
      expect(rows[0].n).toBe(1);
    });

    const restore = await service.restoreBackup(backup.backupPath!);
    expect(restore.success).toBe(true);

    await withScratch(async (c) => {
      const { rows } = await c.query(`SELECT username FROM users ORDER BY id`);
      expect(rows.map((r) => r.username)).toEqual(['admin', 'alice']);
    });
  }, 120_000);

  it('restores into a populated database without duplicating rows', async () => {
    // Restoring twice must leave the same rows in the clean schema each time.
    const backup = await service.createBackup('idempotent');

    expect((await service.restoreBackup(backup.backupPath!)).success).toBe(
      true,
    );
    expect((await service.restoreBackup(backup.backupPath!)).success).toBe(
      true,
    );

    await withScratch(async (c) => {
      const realms = await c.query(`SELECT count(*)::int AS n FROM realms`);
      const users = await c.query(`SELECT count(*)::int AS n FROM users`);
      expect(realms.rows[0].n).toBe(2);
      expect(users.rows[0].n).toBe(2);
    });
  }, 120_000);

  it('lists the archives it created', () => {
    const listed = service.listBackups();

    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((b) => b.filename.endsWith('.dump'))).toBe(true);
  });
});
