// Run after npm run build. Every invocation starts the packaged entry point in
// a fresh process, including the reads that verify a previous command's writes.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const server = (process.env.IDENPLANE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const apiKey = process.env.IDENPLANE_ADMIN_TOKEN || process.env.ADMIN_API_KEY || 'dev-admin-key';
const username = process.env.ADMIN_USER || 'admin';
const password = process.env.ADMIN_PASSWORD;
const keyEnv = { IDENPLANE_SERVER_URL: server, ADMIN_API_KEY: apiKey };

async function skipReason() {
  try {
    const res = await fetch(`${server}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok ? false : `${server}/health returned ${res.status}`;
  } catch {
    return `No Idenplane server reachable at ${server}. Start one and set IDENPLANE_URL.`;
  }
}

let home;
const realms = new Set();

async function run(args, { dir = home, env = {}, exit = 0 } = {}) {
  // Allow only explicit credentials. In particular, inherited IDENPLANE_* or
  // legacy AUTHME_* variables must never mask a broken saved login.
  assert.ok(dir, 'CLI commands need a temporary home');
  const options = {
    cwd: dir,
    env: { HOME: dir, USERPROFILE: dir, NO_COLOR: '1', ...env },
    timeout: 45_000,
    maxBuffer: 8 * 1024 * 1024,
  };
  const { code, stdout, stderr } = await new Promise((resolve) => {
    const child = execFile(process.execPath, [entry, ...args], options, (err, stdout, stderr) => {
      // execFile's Error includes the whole command line, possibly a password.
      resolve({ code: err ? err.signal ?? err.code : 0, stdout, stderr });
    });
    child.stdin.end();
  });
  const command = args[0] === 'login' ? 'login' : args.slice(0, 2).join(' ');
  assert.equal(code, exit, `${command} exited with ${code}: ${stderr || stdout}`);
  return { stdout, stderr };
}

const cli = async (...args) => (await run(args)).stdout;
const json = async (...args) => JSON.parse(await cli(...args, '--json'));

async function errorOutput(args, options) {
  const { stdout, stderr } = await run(args, { ...options, exit: 1 });
  assert.equal(stdout, '');
  return stderr.trim();
}

// Use the admin API independently of the CLI for fixtures, read-back and cleanup.
async function admin(method, path, body, expected = { GET: 200, POST: 201, DELETE: 204 }[method]) {
  const res = await fetch(`${server}/admin/realms${path}`, {
    method,
    headers: { 'x-admin-api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (method === 'DELETE' && res.status === 404) return;
  if (res.status !== expected) {
    assert.fail(`${method} /admin/realms${path} returned ${res.status}: ${text}`);
  }
  if (res.ok && res.status !== 204) return JSON.parse(text);
}

const checkDeleted = (path) => admin('GET', path, undefined, 404);

function realmName() {
  const name = `cli-it-${randomUUID()}`;
  // Register before creation, even if the command writes and then fails to print.
  realms.add(name);
  return name;
}

async function createRealm() {
  const name = realmName();
  await admin('POST', '', { name });
  return name;
}

function checkRecord(record, fields) {
  assert.ok(record && typeof record.id === 'string' && record.id, 'Expected a record with an id');
  for (const [key, value] of Object.entries(fields)) {
    assert.deepEqual(record[key], value, key);
  }
}

function importUser(prefix) {
  const username = `${prefix}-${randomUUID()}`;
  return { username, email: `${username}@example.com` };
}

async function checkUsers(realm, expected) {
  const { users, total } = await admin('GET', `/${realm}/users`);
  assert.equal(total, expected.length);
  for (const fields of expected) {
    checkRecord(users.find((user) => user.username === fields.username), fields);
  }
}

async function checkList(resource, key, fields, ...options) {
  const args = [resource, 'list', ...options];
  const lines = (await cli(...args)).trimEnd().split(/\r?\n/);
  const result = await json(...args);
  if (resource === 'user') {
    assert.equal(lines.shift(), 'Total: 1');
    assert.equal(result.total, 1);
    assert.equal(result.users.length, 1);
  }
  const [header, separator, ...rows] = lines;
  assert.ok(header.split(/\s+/).includes(key.toUpperCase()), `Missing ${key} in ${header}`);
  assert.match(separator, /^-+$/);
  assert.ok(rows.some((row) => row.split(/\s+/).includes(fields[key])), `Missing ${fields[key]} in table`);
  const records = resource === 'user' ? result.users : result;
  checkRecord(records.find((item) => item.id === fields.id), fields);
}

async function checkLogin(dir, secret, kind) {
  const config = join(dir, '.idenplane', 'config.json');
  const key = join(dir, '.idenplane', 'key');
  const raw = readFileSync(config, 'utf8');
  const stored = JSON.parse(raw);
  assert.equal(stored.serverUrl, server);
  assert.equal(stored.version, 1);
  for (const field of ['iv', 'authTag', 'ciphertext']) {
    assert.ok(typeof stored[field] === 'string' && stored[field].length > 0, field);
  }
  assert.ok(!('apiKey' in stored || 'accessToken' in stored || 'password' in stored));
  assert.ok(!raw.includes(JSON.stringify(secret)), 'Credential written in cleartext');
  assert.ok(statSync(key).size > 0);
  if (process.platform !== 'win32') {
    for (const path of [config, key]) assert.equal(statSync(path).mode & 0o777, 0o600);
  }
  const shown = JSON.parse((await run(['config', 'show', '--json'], { dir })).stdout);
  assert.equal(shown.source, 'file');
  assert.equal(shown.serverUrl, server);
  const credential = kind === 'api-key' ? 'apiKey' : 'accessToken';
  assert.ok(shown[credential] === '<redacted>', `config show must redact ${credential}`);
  const me = JSON.parse((await run(['whoami', '--json'], { dir })).stdout);
  assert.equal(me.kind, kind);
  if (kind === 'user') assert.equal(me.username, username);
}

describe('idenplane CLI against a live server', { skip: await skipReason() }, () => {
  before(() => {
    assert.ok(existsSync(entry), 'Run npm run build in packages/idenplane-cli first');
    home = mkdtempSync(join(tmpdir(), 'idenplane-cli-live-'));
  });

  after(async () => {
    // Deleting each disposable realm also removes its users and mappings.
    const errors = [];
    for (const name of realms) {
      try {
        await admin('DELETE', `/${name}`);
      } catch (error) {
        errors.push(error);
      }
    }
    if (home) rmSync(home, { recursive: true, force: true });
    if (errors.length) throw new AggregateError(errors, 'Failed to clean up CLI test realms');
  });

  it('uses an environment API key without saving it', async () => {
    const dir = mkdtempSync(join(home, 'env-'));
    const me = JSON.parse((await run(['whoami', '--json'], { dir, env: keyEnv })).stdout);
    assert.equal(me.kind, 'api-key');
    assert.equal(existsSync(join(dir, '.idenplane', 'config.json')), false);
  });

  it('saves an encrypted API key, reuses it and clears it on logout', async () => {
    const dir = mkdtempSync(join(home, 'key-'));
    await run(['login', '--server', server, '--api-key', apiKey], { dir });
    await checkLogin(dir, apiKey, 'api-key');
    await run(['logout'], { dir });
    assert.equal(existsSync(join(dir, '.idenplane', 'config.json')), false);
    assert.equal(existsSync(join(dir, '.idenplane', 'key')), false);
  });

  it('exits 1 and identifies an unknown realm on stderr', async () => {
    const name = `missing-${randomUUID()}`;
    const error = await errorOutput(['realm', 'get', name], { env: keyEnv });
    assert.equal(error, `Error 404: Realm '${name}' not found`);
  });

  it('exits 1 on bad credentials without saving a login', async () => {
    const dir = mkdtempSync(join(home, 'invalid-'));
    const error = await errorOutput([
      'login', '--server', server, '--username', `missing-${randomUUID()}`, '--password', 'wrong-password',
    ], { dir });
    assert.match(error, /^Login failed: Invalid credentials$/i);
    assert.equal(existsSync(join(dir, '.idenplane', 'config.json')), false);
  });

  it('exits 1 on an invalid API key without saving it', async () => {
    const dir = mkdtempSync(join(home, 'invalid-key-'));
    const error = await errorOutput(['login', '--server', server, '--api-key', randomUUID()], { dir });
    assert.match(error, /^Error 401: Invalid or missing admin credentials$/i);
    assert.equal(existsSync(join(dir, '.idenplane', 'config.json')), false);
  });

  it('exits 1 and reports a refused connection to a closed loopback port', async () => {
    const listener = createServer();
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const { port } = listener.address();
    const closed = once(listener, 'close');
    listener.close();
    await closed;

    const url = `http://127.0.0.1:${port}`;
    const error = await errorOutput(['login', '--server', url, '--api-key', 'unused']);
    assert.ok(error.includes(`Request to ${url}/admin/auth/me failed:`), error);
    assert.match(error, /ECONNREFUSED/);
  });

  describe('commands using a saved login', () => {
    before(async () => {
      // CI supplies both. A local server with only a static key can run the same commands.
      const credentials = password
        ? ['--username', username, '--password', password]
        : ['--api-key', apiKey];
      await cli('login', '--server', server, ...credentials);
    });

    it('reloads the encrypted credentials in a new process', async () => {
      await checkLogin(home, password || apiKey, password ? 'user' : 'api-key');
      assert.match(await cli('config', 'validate'), /Server is reachable\. Authenticated as/);
    });

    it('creates, reads, lists, updates and deletes a realm', async () => {
      const name = realmName();
      const created = await json('realm', 'create', name, '--display-name', 'CLI test');
      const fields = { id: created.id, name, displayName: 'CLI test', enabled: true };
      checkRecord(created, fields);
      checkRecord(await json('realm', 'get', name), fields);
      await checkList('realm', 'name', fields);

      const changed = { ...fields, displayName: 'Renamed realm' };
      checkRecord(await json('realm', 'update', name, '--display-name', changed.displayName), changed);
      checkRecord(await json('realm', 'get', name), changed);
      await cli('realm', 'delete', name, '--yes');
      await checkDeleted(`/${name}`);
      realms.delete(name);
    });

    it('manages a user by username and ID and lists a filtered page', async () => {
      const realm = await createRealm();
      const scope = ['--realm', realm];
      const username = `reader-${randomUUID()}`;
      const email = `${username}@example.com`;
      await admin('POST', `/${realm}/users`, { username: `other-${randomUUID()}` });
      const created = await json('user', 'create', username, ...scope, '--email', email, '--disabled');
      const fields = { id: created.id, username, email, enabled: false };
      checkRecord(created, fields);
      checkRecord(await json('user', 'get', username, ...scope), fields);
      await checkList('user', 'username', fields, ...scope, '--search', username, '--max', '1');

      const changed = { ...fields, firstName: 'Ada', enabled: true };
      checkRecord(await json('user', 'update', username, ...scope, '--first-name', 'Ada', '--enable'), changed);
      checkRecord(await json('user', 'get', created.id, ...scope), changed);
      await cli('user', 'delete', created.id, ...scope, '--yes');
      await checkDeleted(`/${realm}/users/${created.id}`);
    });

    it('manages a group and adds and removes a member', async () => {
      const realm = await createRealm();
      const scope = ['--realm', realm];
      const user = await admin('POST', `/${realm}/users`, { username: `member-${randomUUID()}` });
      const name = `team-${randomUUID()}`;
      const created = await json('group', 'create', name, ...scope);
      const fields = { id: created.id, name, parentId: null };
      checkRecord(created, fields);
      checkRecord(await json('group', 'get', `/${name}`, ...scope), fields);
      await checkList('group', 'name', fields, ...scope);

      const changed = { ...fields, name: `${name}-new` };
      checkRecord(await json('group', 'update', name, ...scope, '--name', changed.name), changed);
      checkRecord(await json('group', 'get', created.id, ...scope), changed);
      await cli('group', 'add-member', changed.name, user.username, ...scope);
      const members = await json('group', 'members', created.id, ...scope);
      assert.equal(members.length, 1);
      checkRecord(members[0], { id: user.id, username: user.username });
      await cli('group', 'remove-member', created.id, user.id, ...scope);
      assert.deepEqual(await json('group', 'members', changed.name, ...scope), []);

      await cli('group', 'delete', changed.name, ...scope, '--yes');
      await checkDeleted(`/${realm}/groups/${created.id}`);
    });

    it('manages a realm role and verifies assignment and removal through the admin API', async () => {
      const realm = await createRealm();
      const scope = ['--realm', realm];
      const user = await admin('POST', `/${realm}/users`, { username: `assignee-${randomUUID()}` });
      const name = `reader-${randomUUID()}`;
      const created = await json('role', 'create', name, ...scope, '--description', 'Read');
      const fields = { id: created.id, name, description: 'Read' };
      checkRecord(created, fields);
      checkRecord(await json('role', 'get', name, ...scope), fields);
      await checkList('role', 'name', fields, ...scope);

      const changed = { ...fields, description: 'Read reports' };
      checkRecord(await json('role', 'update', name, ...scope, '--description', changed.description), changed);
      checkRecord(await json('role', 'get', name, ...scope), changed);
      const mappings = `/${realm}/users/${user.id}/role-mappings/realm`;
      await cli('role', 'assign', user.username, name, ...scope);
      const roles = await admin('GET', mappings);
      checkRecord(roles.find((role) => role.id === created.id), changed);
      await cli('role', 'unassign', user.id, name, ...scope);
      assert.ok(!(await admin('GET', mappings)).some((role) => role.id === created.id));

      await cli('role', 'delete', name, ...scope, '--yes');
      await checkDeleted(`/${realm}/roles/${name}`);
    });

    it('manages a client and preserves redirect URIs across an update', async () => {
      const realm = await createRealm();
      const scope = ['--realm', realm];
      const clientId = `app-${randomUUID()}`;
      const redirectUris = ['https://app.example.com/callback', 'https://app.example.com/other'];
      const created = await json('client', 'create', clientId, ...scope,
        '--type', 'PUBLIC', '--name', 'App', '--redirect-uris', ...redirectUris);
      const fields = { id: created.id, clientId, clientType: 'PUBLIC', name: 'App', redirectUris, enabled: true };
      checkRecord(created, fields);
      checkRecord(await json('client', 'get', clientId, ...scope), fields);
      await checkList('client', 'clientId', fields, ...scope);

      const changed = { ...fields, name: 'Updated app', enabled: false };
      checkRecord(await json('client', 'update', clientId, ...scope, '--disable', '--name', changed.name), changed);
      checkRecord(await json('client', 'get', clientId, ...scope), changed);
      await cli('client', 'delete', clientId, ...scope, '--yes');
      await checkDeleted(`/${realm}/clients/${clientId}`);
    });

    it('imports two CSV users and assigns the requested group', async () => {
      const realm = await createRealm();
      const group = await admin('POST', `/${realm}/groups`, { name: `staff-${randomUUID()}` });
      const first = importUser('first');
      const second = importUser('second');
      const file = join(home, 'users.csv');
      writeFileSync(file, [
        'username,email,groups',
        `${first.username},${first.email},${group.name}`,
        `${second.username},${second.email},`,
      ].join('\n'));

      const out = await cli('user', 'bulk-import', '--realm', realm, '--file', file);
      await checkUsers(realm, [first, second]);
      assert.match(out, /Imported: 2\b/);
      const members = await admin('GET', `/${realm}/groups/${group.id}/members`);
      assert.equal(members.length, 1);
      checkRecord(members[0], first);
    });

    it('imports the CSV enabled column as a boolean', async () => {
      const realm = await createRealm();
      const user = importUser('disabled');
      const file = join(home, 'disabled.csv');
      writeFileSync(file, `username,email,enabled\n${user.username},${user.email},false\n`);
      await cli('user', 'bulk-import', '--realm', realm, '--file', file);
      await checkUsers(realm, [{ ...user, enabled: false }]);
    });

    it('imports a JSON user file and prints a machine-readable summary', async () => {
      const realm = await createRealm();
      const user = { ...importUser('json'), enabled: false };
      const file = join(home, 'users.json');
      writeFileSync(file, JSON.stringify([user]));
      const out = await cli('user', 'bulk-import', '--realm', realm, '--file', file, '--json');
      await checkUsers(realm, [user]);
      assert.deepEqual(JSON.parse(out), { imported: 1, failed: 0, errors: [] });
    });

    it('imports and exports an Idenplane realm with a user', async () => {
      const name = realmName();
      const user = importUser('native');
      const file = join(home, 'realm.json');
      writeFileSync(file, JSON.stringify({ version: 2, realm: { name }, users: [user] }));
      const result = await json('realm', 'import', file);
      assert.equal(result.realmName, name);
      assert.equal(result.usersImported, 1);
      await checkUsers(name, [user]);

      const exported = await json('realm', 'export', name, '--include-users');
      assert.equal(exported.realm.name, name);
      assert.deepEqual(exported.users.map((entry) => entry.username), [user.username]);
    });

    const migrationFixtures = {
      keycloak: (user, realm) => ({ realm, users: [user] }),
      auth0: (user) => ({ users: [{ user_id: `auth0|${user.username}`, ...user }] }),
      zitadel: ({ username, email }) => ({
        users: [{ userId: '1', username, human: { email: { email } } }],
      }),
      authentik: (user) => ({ users: { results: [{ pk: 1, ...user }] } }),
    };
    for (const [source, makeExport] of Object.entries(migrationFixtures)) {
      it(`migrate ${source} creates the exported user`, async () => {
        // Keycloak can create the realm. The other importers require an existing one.
        const realm = source === 'keycloak' ? realmName() : await createRealm();
        const user = importUser(source);
        const file = join(home, `${source}.json`);
        writeFileSync(file, JSON.stringify(makeExport(user, realm)));
        const args = source === 'keycloak' ? [] : ['--realm', realm];
        const out = await cli('migrate', source, '--file', file, ...args);
        await checkUsers(realm, [user]);
        assert.ok(out.includes(`Migration Report (${source})`));
        assert.match(out, /Dry run: false/);
        assert.match(out, /users: 1 created/);
        assert.match(out, /Total: \d+ created, 0 failed/);
      });
    }

    it('prints the migration report as a single JSON document with --json', async () => {
      const realm = realmName();
      const user = importUser('keycloak');
      const file = join(home, 'keycloak-report.json');
      writeFileSync(file, JSON.stringify(migrationFixtures.keycloak(user, realm)));
      const out = await cli('migrate', 'keycloak', '--file', file, '--json');
      await checkUsers(realm, [user]);
      const report = JSON.parse(out);
      assert.equal(report.source, 'keycloak');
      assert.equal(report.dryRun, false);
      assert.deepEqual(report.summary.users, { created: 1, skipped: 0, failed: 0 });
      assert.deepEqual(report.errors, []);
    });

    it('exits 1 when the migration report identifies a missing target realm', async () => {
      // The migration endpoint can return HTTP 200 with errors in the report.
      const realm = realmName();
      const file = join(home, 'missing-target.json');
      writeFileSync(file, JSON.stringify(migrationFixtures.auth0(importUser('missing'))));
      const { stdout, stderr } = await run([
        'migrate', 'auth0', '--file', file, '--realm', realm,
      ], { exit: 1 });
      const output = stdout + stderr;
      assert.ok(output.includes(realm));
      assert.match(output, /does not exist|not found/i);
    });

    // Keep the upgrade checks read-only. Deployment and rollback shell out to npx.
    it('previews the database upgrade without applying migrations', async () => {
      const out = await cli('upgrade', '--dry-run');
      assert.match(out, /Server version\s+: \S+/);
      assert.match(out, /Database is already up to date|Dry run complete/);
    });

    it('reads upgrade history from the server', async () => {
      const out = await cli('upgrade:status', '--limit', '1');
      assert.match(out, /No upgrade audit entries found|Showing 1 of \d+ entries/);
    });

    it('reports pending migrations as JSON, including when there are none', async () => {
      const preview = await json('upgrade', '--dry-run');
      assert.equal(preview.dryRun, true);
      assert.ok(Array.isArray(preview.pendingMigrations));
    });

    it('prints the requested page of upgrade history as JSON', async () => {
      const { entries, total } = await json('upgrade:status', '--limit', '1');
      assert.ok(Number.isInteger(total) && total >= 0);
      assert.ok(Array.isArray(entries));
      assert.equal(entries.length, Math.min(total, 1));
    });
  });

  it('computes a plugin manifest from a local fixture', async () => {
    const plugins = join(home, 'plugins');
    const plugin = join(plugins, 'fixture');
    mkdirSync(plugin, { recursive: true });
    const source = 'export default {};\n';
    writeFileSync(join(plugin, 'index.js'), source);
    const manifest = JSON.parse(await cli('plugins', 'hash', plugins));
    assert.deepEqual(manifest, { fixture: createHash('sha256').update(source).digest('hex') });
  });
});
