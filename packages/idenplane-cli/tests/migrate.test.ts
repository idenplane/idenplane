import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Command } from 'commander';
import { registerMigrateCommand } from '../src/commands/migrate.js';
import type { MigrationReport } from '../src/types.js';

const SERVER_URL = 'http://idenplane.test';

const REPORT: MigrationReport = {
  source: 'authentik',
  dryRun: true,
  startedAt: '2026-11-17T10:00:00.000Z',
  completedAt: '2026-11-17T10:00:01.000Z',
  summary: { users: { created: 2, skipped: 1, failed: 0 } },
  errors: [],
  warnings: [{ entity: 'user', message: "User 'ak-outpost-x' was not imported" }],
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'idenplane-cli-migrate-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function run(
  args: string[],
  credential: 'ADMIN_API_KEY' | 'IDENPLANE_TOKEN' = 'ADMIN_API_KEY',
  report: MigrationReport = REPORT,
) {
  const keys = ['IDENPLANE_SERVER_URL', 'ADMIN_API_KEY', 'IDENPLANE_TOKEN', 'AUTHME_TOKEN'];
  const previous = keys.map((key) => process.env[key]);
  for (const key of keys) delete process.env[key];
  process.env.IDENPLANE_SERVER_URL = SERVER_URL;
  process.env[credential] = 'example-credential';

  const calls: { url: URL; init: RequestInit; body: Record<string, unknown> }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: new URL(String(input)), init, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(report));
  };
  const program = new Command();
  program.exitOverride();
  registerMigrateCommand(program);

  let out = '';
  const originalWrite = process.stdout.write;
  process.stdout.write = ((chunk: string) => {
    out += chunk;
    return true;
  }) as typeof process.stdout.write;
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await program.parseAsync(['node', 'idenplane', ...args]);
    return { calls, out, exitCode: process.exitCode };
  } finally {
    process.exitCode = previousExitCode;
    process.stdout.write = originalWrite;
    globalThis.fetch = originalFetch;
    keys.forEach((key, i) => {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    });
  }
}

test('migrate authentik posts the file to /admin/migration/authentik', async () => {
  const file = join(dir, 'authentik-export.json');
  const data = {
    users: { pagination: { next: 0 }, results: [{ pk: 1, username: 'alice' }] },
    groups: [{ pk: 'g', name: 'staff' }],
  };
  writeFileSync(file, JSON.stringify(data));

  const { calls, out } = await run(['migrate', 'authentik', '--file', file, '--realm', 'my-realm', '--dry-run']);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, '/admin/migration/authentik');
  assert.deepEqual(calls[0].body, { data, dryRun: true, targetRealm: 'my-realm', addMembershipsToExistingUsers: false });
  assert.match(out, /Importing Authentik data into realm 'my-realm' \(dry run\)/);
  assert.match(out, /Migration Report \(authentik\)/);
  assert.match(out, /ak-outpost-x/);
});

test('migrate authentik --add-memberships-to-existing-users opts in', async () => {
  const file = join(dir, 'authentik-export.json');
  writeFileSync(file, '{}');
  const { calls } = await run(['migrate', 'authentik', '--file', file, '--realm', 'r', '--add-memberships-to-existing-users']);
  assert.equal(calls[0].body.addMembershipsToExistingUsers, true);
});

test('migrate authentik --json prints the report as JSON', async () => {
  const file = join(dir, 'authentik-export.json');
  writeFileSync(file, '{}');
  const { calls, out, exitCode } = await run(['migrate', 'authentik', '--file', file, '--realm', 'r', '--json']);
  assert.equal(calls[0].body.dryRun, false);
  assert.deepEqual(JSON.parse(out), REPORT);
  assert.equal(exitCode, undefined, 'warnings alone should not fail a migration');
});

test('a missing target realm in an HTTP 200 report fails even with zero failed users', async () => {
  const file = join(dir, 'auth0-export.json');
  writeFileSync(file, '{}');
  const report: MigrationReport = {
    ...REPORT, source: 'auth0', dryRun: false,
    summary: { users: { created: 0, skipped: 0, failed: 0 } },
    errors: [{ entity: 'realm', name: 'missing', error: 'Target realm does not exist' }],
  };
  const { out, exitCode } = await run(
    ['migrate', 'auth0', '--file', file, '--realm', 'missing'], 'ADMIN_API_KEY', report,
  );
  assert.match(out, /missing: Target realm does not exist/);
  assert.equal(exitCode, 1);
});

test('any error entry sets exit code 1 and preserves the complete dry-run JSON report', async () => {
  const file = join(dir, 'keycloak-export.json');
  writeFileSync(file, '{}');
  const report: MigrationReport = {
    ...REPORT, source: 'keycloak',
    errors: [{ entity: 'user', name: 'alice', error: 'Invalid user' }],
  };
  const { out, exitCode } = await run(
    ['migrate', 'keycloak', '--file', file, '--dry-run', '--json'], 'ADMIN_API_KEY', report,
  );
  assert.deepEqual(JSON.parse(out), report);
  assert.equal(exitCode, 1);
});

test('migrate authentik requires --realm', async () => {
  const file = join(dir, 'authentik-export.json');
  writeFileSync(file, '{}');
  const originalWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    await assert.rejects(run(['migrate', 'authentik', '--file', file]), /--realm/);
  } finally {
    process.stderr.write = originalWrite;
  }
});

test('the other importers still post to their own endpoints', async () => {
  const file = join(dir, 'export.json');
  writeFileSync(file, JSON.stringify({ realm: 'kc' }));
  for (const source of ['keycloak', 'auth0', 'zitadel']) {
    const { calls } = await run(['migrate', source, '--file', file, '--realm', 'r']);
    assert.equal(calls[0].url.pathname, `/admin/migration/${source}`);
    assert.deepEqual(calls[0].body, { data: { realm: 'kc' }, dryRun: false, targetRealm: 'r' });
  }
});

test('all migrate subcommands send environment API keys or bearer tokens', async () => {
  const file = join(dir, 'export.json');
  writeFileSync(file, '{}');
  for (const source of ['keycloak', 'auth0', 'zitadel', 'authentik']) {
    for (const credential of ['ADMIN_API_KEY', 'IDENPLANE_TOKEN'] as const) {
      const { calls } = await run(['migrate', source, '--file', file, '--realm', 'demo'], credential);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url.href, `${SERVER_URL}/admin/migration/${source}`);
      assert.equal(calls[0].init.method, 'POST');
      const headers = new Headers(calls[0].init.headers);
      if (credential === 'ADMIN_API_KEY') {
        assert.equal(headers.get('x-admin-api-key'), 'example-credential');
        assert.equal(headers.get('Authorization'), null);
      } else {
        assert.equal(headers.get('Authorization'), 'Bearer example-credential');
        assert.equal(headers.get('x-admin-api-key'), null);
      }
    }
  }
});
