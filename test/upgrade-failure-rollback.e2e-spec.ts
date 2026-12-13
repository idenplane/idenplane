/**
 * The failure path, end to end, against a real database.
 *
 * #1200 proved the backup/restore mechanics in isolation: pg_dump writes a real
 * archive and pg_restore puts deleted rows back. What no test covered was the
 * thing the whole feature exists for — an upgrade that gets past the backup and
 * then fails, and whether the automatic rollback actually runs and completes.
 *
 * That path had three independent defects fixed across #1197-#1199 (the audit
 * row never carried a backupId when it was needed; the archive could not be
 * restored; the health check could never pass), each of which would have made
 * this scenario fail. None of them were caught by a test that mocked the shell.
 *
 * One migration creates a table and the next fails. Both run against a
 * scratch database alongside the real PostgreSQL backup and restore tools.
 *
 * Skipped, loudly, when the pg tools are unavailable.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from 'pg';
import { PrismaService } from '../src/prisma/prisma.service';
import { UpgradeService, UpgradeStage } from '../src/upgrade/upgrade.service';
import { DatabaseBackupService } from '../src/upgrade/database-backup.service';
import { RollbackService } from '../src/upgrade/rollback.service';
import { PreUpgradeValidatorService } from '../src/upgrade/pre-upgrade-validator.service';
import { ConfigCompatibilityService } from '../src/upgrade/config-compatibility.service';
import { UpgradeHealthService } from '../src/upgrade/upgrade-health.service';
import { acquireUpgradeLock } from '../src/upgrade/upgrade-lock';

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
    '[upgrade-failure-rollback] REQUIRE_PG_TOOLS is set but pg_dump, pg_restore or psql is not on PATH.',
  );
}
const describeMaybe = HAVE_TOOLS ? describe : describe.skip;

if (!HAVE_TOOLS) {
  // eslint-disable-next-line no-console
  console.warn(
    '[upgrade-failure-rollback] SKIPPED: pg_dump/pg_restore not on PATH.',
  );
}

describeMaybe('upgrade failure triggers a real rollback', () => {
  const scratchDb = `idenplane_rb_${process.pid}`;
  const restoreRole = `idenplane_restore_${process.pid}`;
  const fixturePass = 'dummy-db-pass';
  let scratchUrl: string;
  let scratchAdminUrl: string;
  let validator: PreUpgradeValidatorService;
  let backupDir: string;
  const projectRoot = process.cwd();
  let prisma: PrismaService;
  let upgradeService: UpgradeService;
  const savedEnv: Record<string, string | undefined> = {};

  const onScratch = async <T>(
    fn: (c: Client) => Promise<T>,
    connectionString = scratchUrl,
  ): Promise<T> => {
    const c = new Client({ connectionString });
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
    scratchAdminUrl = base.toString();
    base.username = restoreRole;
    base.password = fixturePass;
    scratchUrl = base.toString();

    const admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${scratchDb}"`);
    await admin.query(`DROP ROLE IF EXISTS "${restoreRole}"`);
    await admin.query(
      `CREATE ROLE "${restoreRole}" LOGIN NOSUPERUSER PASSWORD '${fixturePass}'`,
    );
    await admin.query(`CREATE DATABASE "${scratchDb}"`);
    await admin.end();

    await onScratch(async (c) => {
      // Mimic a public schema owned by the DBA with CREATE and USAGE granted
      // to the application. Keep distinct schema and default ACLs to check.
      await c.query(`GRANT USAGE, CREATE ON SCHEMA public TO "${restoreRole}"`);
      await c.query(`ALTER DEFAULT PRIVILEGES FOR ROLE "${restoreRole}"
        IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC`);
      await c.query('CREATE SCHEMA rollback_test');
      await c.query(`GRANT USAGE ON SCHEMA rollback_test TO "${restoreRole}"`);
      // Create an unrelated object as the DBA from a successful migration,
      // so it exists at rollback time but was absent from the backup.
      await c.query(`
        CREATE FUNCTION rollback_test.add_reporting_table() RETURNS void
        LANGUAGE SQL SECURITY DEFINER SET search_path = pg_catalog
        AS $$ CREATE TABLE public.rollback_reporting_data (id int) $$
      `);
    }, scratchAdminUrl);

    backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'idenplane-rb-'));

    for (const k of [
      'DATABASE_URL',
      'DATABASE_MIGRATION_URL',
      'BACKUP_DIR',
      'UPGRADE_ALLOW_LIVE_RESTORE',
      'PGHOST',
      'PGPORT',
      'PGUSER',
      'PGPASSWORD',
      'DATABASE_USERNAME',
      'DATABASE_PASSWORD',
    ]) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    process.env['DATABASE_URL'] = scratchUrl;
    process.env['BACKUP_DIR'] = backupDir;
    // The rollback path refuses to restore over a live database unless this is
    // set (#1199) — the scratch database is the only thing it can reach here.
    process.env['UPGRADE_ALLOW_LIVE_RESTORE'] = 'true';

    // Real schema, applied by the real migration runner — invoked the same
    // shell-free way UpgradeService.runDatabaseMigration does.
    execFileSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'migrate',
        'deploy',
        '--schema',
        'prisma/schema.prisma',
      ],
      { env: process.env, stdio: ['pipe', 'pipe', 'pipe'], timeout: 300_000 },
    );

    // PrismaService reads DATABASE_URL (set to the scratch database above) and
    // builds the same PrismaPg driver adapter production uses — Prisma 7 has no
    // `datasources` constructor option.
    prisma = new PrismaService();
    await prisma.$connect();

    const backup = new DatabaseBackupService();
    const rollback = new RollbackService(prisma, backup);
    validator = new PreUpgradeValidatorService(prisma, backup);
    upgradeService = new UpgradeService(
      prisma,
      validator,
      backup,
      new ConfigCompatibilityService(prisma),
      rollback,
      new UpgradeHealthService(prisma),
    );
  }, 300_000);

  afterAll(async () => {
    process.chdir(projectRoot);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }

    try {
      await prisma?.$disconnect();
    } catch {
      /* best effort */
    }

    try {
      const admin = new Client({ connectionString: adminUrl });
      await admin.connect();
      await admin.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [scratchDb],
      );
      await admin.query(`DROP DATABASE IF EXISTS "${scratchDb}"`);
      await admin.query(`DROP ROLE IF EXISTS "${restoreRole}"`);
      await admin.end();
    } catch {
      /* best effort */
    }

    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }, 120_000);

  it('marks an interrupted owner failed without touching an active or legacy record', async () => {
    const tracked = 'interrupted-upgrade';
    const legacy = 'legacy-upgrade';
    await prisma.upgradeAuditLog.createMany({
      data: [
        {
          id: tracked,
          fromVersion: '1.0.0',
          toVersion: '1.1.0',
          status: 'IN_PROGRESS',
          initiatedBy: 'test',
          backupPath: '/backups/interrupted.dump',
          details: {
            holdsUpgradeLock: true,
            note: 'Scheduled maintenance',
            dryRun: false,
            initiatedBy: 'test',
            backup: { size: '8 MB' },
          },
        },
        {
          id: legacy,
          fromVersion: '1.0.0',
          toVersion: '1.1.0',
          status: 'IN_PROGRESS',
          initiatedBy: 'test',
        },
      ],
    });
    const status = async (id: string) =>
      (await prisma.upgradeAuditLog.findUniqueOrThrow({ where: { id } }))
        .status;
    const lock = await acquireUpgradeLock();
    expect(lock).not.toBeNull();
    try {
      await upgradeService.onApplicationBootstrap();
      expect(await status(tracked)).toBe('IN_PROGRESS');
    } finally {
      await lock?.release();
    }
    await upgradeService.onApplicationBootstrap();
    expect(
      await prisma.upgradeAuditLog.findUniqueOrThrow({
        where: { id: tracked },
      }),
    ).toMatchObject({
      status: 'FAILED',
      backupPath: '/backups/interrupted.dump',
      details: {
        holdsUpgradeLock: true,
        note: 'Scheduled maintenance',
        dryRun: false,
        initiatedBy: 'test',
        backup: { size: '8 MB' },
        errorMessage: expect.stringContaining('interrupted'),
      },
    });
    expect(await status(legacy)).toBe('IN_PROGRESS');
    await prisma.upgradeAuditLog.delete({ where: { id: legacy } });
  });

  it('pre-validates a table-owning role and refuses objects owned by the DBA', async () => {
    const permissions = async () =>
      (await validator.validate()).checks.find(
        (check) => check.name === 'restore_permissions',
      );
    expect(await permissions()).toMatchObject({ status: 'pass' });

    await onScratch(async (c) => {
      await c.query('CREATE TABLE public.rollback_permission_probe (id int)');
      await c.query(
        `GRANT ALL ON public.rollback_permission_probe TO "${restoreRole}"`,
      );
    }, scratchAdminUrl);
    try {
      expect(await permissions()).toMatchObject({
        status: 'fail',
        details: expect.stringContaining(
          'cannot drop TABLE public.rollback_permission_probe',
        ),
      });
    } finally {
      await onScratch(
        (c) => c.query('DROP TABLE public.rollback_permission_probe'),
        scratchAdminUrl,
      );
    }
  });

  const schemaPrivileges = () =>
    onScratch(async (c) => {
      const { rows } = await c.query(`
      SELECT n.nspowner, n.nspacl::text AS acl, r.rolsuper AS superuser,
             n.nspowner = r.oid AS owns_schema,
             (SELECT d.defaclacl::text FROM pg_default_acl d
               WHERE d.defaclnamespace = n.oid AND d.defaclrole = r.oid
                 AND d.defaclobjtype = 'r') AS default_acl
      FROM pg_namespace n JOIN pg_roles r ON r.rolname = current_user
      WHERE n.nspname = 'public'
    `);
      return rows[0];
    });

  it('rolls back as a non-superuser that owns its tables but does not own public', async () => {
    const aclBefore = await schemaPrivileges();
    expect(aclBefore).toMatchObject({ superuser: false, owns_schema: false });
    expect(aclBefore.default_acl).toContain('=r/');
    await onScratch(async (c) => {
      await c.query(
        `INSERT INTO realms (id, name, display_name, created_at, updated_at)
         VALUES ('rb-realm', 'rollback-test', 'Rollback Test', now(), now())`,
      );
    });

    const fixture = path.join(backupDir, 'migration-project');
    const prismaDir = path.join(fixture, 'prisma');
    const migrations = path.join(prismaDir, 'migrations');
    const createsTable = '20990101000000_create_rollback_fixture';
    const failsAfter = '20990102000000_fail_rollback_fixture';
    fs.mkdirSync(prismaDir, { recursive: true });
    fs.copyFileSync(
      path.join(projectRoot, 'prisma/schema.prisma'),
      path.join(prismaDir, 'schema.prisma'),
    );
    fs.cpSync(path.join(projectRoot, 'prisma/migrations'), migrations, {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(fixture, 'prisma.config.js'),
      `const { defineConfig } = require(${JSON.stringify(require.resolve('prisma/config'))});
       module.exports = defineConfig({ schema: 'prisma/schema.prisma', datasource: { url: process.env.DATABASE_URL } });`,
    );
    for (const [name, sql] of [
      [
        createsTable,
        `CREATE TYPE public.rollback_state AS ENUM ('queued');
         CREATE TABLE public.rollback_fixture (id int PRIMARY KEY, state public.rollback_state);
         CREATE VIEW public.rollback_fixture_view AS SELECT id FROM public.rollback_fixture;
         CREATE SEQUENCE public.rollback_fixture_sequence;
         CREATE FUNCTION public.rollback_fixture_fn(integer) RETURNS integer
           LANGUAGE SQL AS 'SELECT $1';
         SELECT rollback_test.add_reporting_table();`,
      ],
      [
        failsAfter,
        `DO $$
         BEGIN
           PERFORM 1 FROM public.rollback_fixture;
           RAISE EXCEPTION 'intentional rollback fixture failure';
         END;
         $$;`,
      ],
    ]) {
      fs.mkdirSync(path.join(migrations, name));
      fs.writeFileSync(path.join(migrations, name, 'migration.sql'), sql);
    }

    process.chdir(fixture);
    let result;
    try {
      result = await upgradeService.upgrade('9.9.9', {
        initiatedBy: 'e2e-failure-test',
        force: true,
      });
    } finally {
      process.chdir(projectRoot);
    }

    const stageOf = (s: UpgradeStage) =>
      result.stages.find((x) => x.stage === s);

    // The backup must have been taken before the failure — otherwise there is
    // nothing to roll back to, which was the original defect.
    expect(stageOf(UpgradeStage.BACKUP)?.success).toBe(true);

    const migration = stageOf(UpgradeStage.DATABASE_MIGRATION);
    expect(migration?.success).toBe(false);
    // Reaching the exception proves the first migration's table existed. The
    // DBA-owned table it created is also checked after rollback.
    expect(migration?.details).toContain(failsAfter);
    expect(migration?.details).toContain(
      'intentional rollback fixture failure',
    );

    // …and that failure must have triggered a rollback that completed.
    expect(result.rollbackTriggered).toBe(true);
    expect(stageOf(UpgradeStage.ROLLBACK)).toMatchObject({ success: true });
    expect(result.success).toBe(false);

    // The audit row carries the archive, written at BACKUP rather than at
    // completion — an upgrade that fails never reaches completion.
    const audit = await prisma.upgradeAuditLog.findUnique({
      where: { id: result.upgradeId! },
    });
    expect(audit?.backupId).toBeTruthy();
    expect(audit?.backupPath).toMatch(/\.dump$/);

    // The archive is a real custom-format dump on disk.
    const head = fs.readFileSync(audit!.backupPath!).subarray(0, 5).toString();
    expect(head).toBe('PGDMP');

    // The seeded realm survived the restore.
    await onScratch(async (c) => {
      const { rows } = await c.query(
        `SELECT name FROM realms WHERE id = 'rb-realm'`,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].name).toBe('rollback-test');
      const objects = await c.query(`
        SELECT to_regclass('public.rollback_fixture') AS fixture,
               to_regclass('public.rollback_fixture_view') AS view,
               to_regclass('public.rollback_fixture_sequence') AS sequence,
               to_regtype('public.rollback_state') AS type,
               to_regprocedure('public.rollback_fixture_fn(integer)') AS function,
               to_regclass('public.rollback_reporting_data') AS reporting
      `);
      expect(objects.rows[0]).toMatchObject({
        fixture: null,
        view: null,
        sequence: null,
        type: null,
        function: null,
        reporting: 'rollback_reporting_data',
      });
      const history = await c.query(
        'SELECT migration_name FROM _prisma_migrations WHERE migration_name = ANY($1)',
        [[createsTable, failsAfter]],
      );
      expect(history.rows).toHaveLength(0);
    });
    expect(await schemaPrivileges()).toEqual(aclBefore);
  }, 300_000);
});
