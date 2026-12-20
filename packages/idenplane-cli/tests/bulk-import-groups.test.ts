import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerUserCommands } from '../src/commands/user.js';

const groupsPath = '/admin/realms/acme/groups';
const usersPath = '/admin/realms/acme/users';
const groups = [
  { id: 'backend-id', name: 'Backend', parentId: 'engineering-id' },
  { id: 'engineering-id', name: 'Engineering', parentId: null },
  { id: 'on-call-id', name: 'On-call', parentId: null },
];

async function importUsers(
  t: TestContext,
  filename: string,
  content: string,
  args: string[] = [],
  failedGroupId?: string,
) {
  const dir = mkdtempSync(join(tmpdir(), 'idenplane-cli-import-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, filename);
  writeFileSync(file, content);

  const env = { IDENPLANE_SERVER_URL: 'http://idenplane.test', ADMIN_API_KEY: 'example-admin-key' };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }

  const requests: string[] = [];
  const created: Array<{ username: string }> = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input);
    requests.push(`${init.method} ${url.pathname}${url.search}`);
    if (url.pathname === groupsPath && init.method === 'GET') {
      return new Response(JSON.stringify(groups));
    }
    if (url.pathname === usersPath && init.method === 'POST') {
      const body = JSON.parse(String(init.body));
      created.push(body);
      return new Response(JSON.stringify({ id: `${body.username}-id` }), { status: 201 });
    }
    if (failedGroupId && url.pathname.endsWith(`/groups/${failedGroupId}`)) {
      return new Response(JSON.stringify({ message: 'Group is unavailable' }), { status: 404 });
    }
    return new Response(null, { status: 200 });
  });

  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  const write = t.mock.method(process.stdout, 'write', (chunk: string) => {
    output.push(String(chunk));
    return true;
  });
  const program = new Command().exitOverride();
  registerUserCommands(program);
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    await program.parseAsync(['node', 'idenplane', 'user', 'bulk-import', '--realm', 'acme', '--file', file, ...args]);
    return { requests, created, output, exitCode: process.exitCode };
  } finally {
    process.exitCode = previousExitCode;
    write.mock.restore();
  }
}

test('CSV import adds a user to semicolon-separated groups and skips only the row with a missing group', async (t) => {
  const csv = `username,email,groups
alice,alice@example.com,/Engineering/Backend; On-call; backend-id
bob,,On-call;Missing
carol,,`;
  const { requests, created, output, exitCode } = await importUsers(t, 'users.csv', csv, ['--json']);
  assert.deepEqual(requests, [
    `GET ${groupsPath}`,
    `POST ${usersPath}`,
    `PUT ${usersPath}/alice-id/groups/backend-id`,
    `PUT ${usersPath}/alice-id/groups/on-call-id`,
    `POST ${usersPath}`,
  ]);
  assert.deepEqual(created, [{ username: 'alice', email: 'alice@example.com' }, { username: 'carol' }]);
  assert.deepEqual(JSON.parse(output.join('\n')), {
    imported: 2,
    failed: 1,
    errors: [{ row: 2, username: 'bob', error: 'Group "Missing" not found.' }],
  });
  assert.equal(exitCode, 1);
});

test('CSV dry-run validates groups and reports an invalid row without writing', async (t) => {
  const csv = 'username,groups\nalice,On-call\nbob,Missing\ncarol,';
  const { requests, output, exitCode } = await importUsers(t, 'users.csv', csv, ['--dry-run']);
  assert.deepEqual(requests, [`GET ${groupsPath}`]);
  assert.match(output.join('\n'), /row 2 \(bob\): Group "Missing" not found/);
  assert.match(output.join('\n'), /Dry run complete\. 2 valid, 1 invalid\./);
  assert.equal(exitCode, 1);
});

test('JSON import accepts a groups array or string and validates the field per row', async (t) => {
  const content = JSON.stringify([
    { username: 'alice', groups: ['backend-id', 'On-call'] },
    { username: 'bob', groups: ['On-call', 42] },
    { username: 'carol', groups: '/Engineering/Backend;On-call' },
  ]);
  const { requests, output } = await importUsers(t, 'users.json', content, ['--json']);
  assert.deepEqual(requests, [
    `GET ${groupsPath}`,
    `POST ${usersPath}`,
    `PUT ${usersPath}/alice-id/groups/backend-id`,
    `PUT ${usersPath}/alice-id/groups/on-call-id`,
    `POST ${usersPath}`,
    `PUT ${usersPath}/carol-id/groups/backend-id`,
    `PUT ${usersPath}/carol-id/groups/on-call-id`,
  ]);
  const result = JSON.parse(output.join('\n'));
  assert.equal(result.errors[0].row, 2);
  assert.equal(result.errors[0].username, 'bob');
  assert.match(result.errors[0].error, /Invalid "groups" field/);
});

test('a failed membership write is reported and the next group assignment is attempted', async (t) => {
  const csv = 'username,groups\nalice,Backend;On-call\nbob,';
  const { requests, output, exitCode } = await importUsers(t, 'users.csv', csv, ['--json'], 'backend-id');
  assert.deepEqual(requests, [
    `GET ${groupsPath}`,
    `POST ${usersPath}`,
    `PUT ${usersPath}/alice-id/groups/backend-id`,
    `PUT ${usersPath}/alice-id/groups/on-call-id`,
    `POST ${usersPath}`,
  ]);
  const result = JSON.parse(output.join('\n'));
  assert.equal(result.imported, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.errors[0].row, 1);
  assert.match(result.errors[0].error, /User created, but group assignment failed for "Backend"/);
  assert.equal(exitCode, 1);
});

test('CSV import without a groups column makes no group requests', async (t) => {
  const { requests, created, exitCode } = await importUsers(t, 'users.csv', 'username,firstName\nalice,Alice');
  assert.deepEqual(requests, [`POST ${usersPath}`]);
  assert.deepEqual(created, [{ username: 'alice', firstName: 'Alice' }]);
  assert.equal(exitCode, undefined);
});

test('bulk import prints its JSON summary and exits 1 when every row is invalid', async (t) => {
  const { requests, output, exitCode } = await importUsers(t, 'users.json', '[{}]', ['--json']);
  assert.deepEqual(requests, []);
  assert.deepEqual(JSON.parse(output.join('\n')), {
    imported: 0, failed: 1, errors: [{ row: 1, error: 'Missing or empty "username" field' }],
  });
  assert.equal(exitCode, 1);
});

test('CSV import converts all boolean spellings and leaves blank fields unset', async (t) => {
  const csv = `username,enabled,emailVerified,temporary
alice, TrUe ,FALSE,1
bob,false,TRUE,0
carol,1,0,YeS
dave,0,1,nO
eve,yEs,NO,
frank,No,yes,
grace, ,,`;
  const { created, output, exitCode } = await importUsers(t, 'users.csv', csv, ['--json']);
  assert.deepEqual(created, [
    { username: 'alice', enabled: true, emailVerified: false, temporary: true },
    { username: 'bob', enabled: false, emailVerified: true, temporary: false },
    { username: 'carol', enabled: true, emailVerified: false, temporary: true },
    { username: 'dave', enabled: false, emailVerified: true, temporary: false },
    { username: 'eve', enabled: true, emailVerified: false },
    { username: 'frank', enabled: false, emailVerified: true },
    { username: 'grace' },
  ]);
  assert.deepEqual(JSON.parse(output.join('\n')), { imported: 7, failed: 0, errors: [] });
  assert.equal(exitCode, undefined);
});

test('invalid CSV booleans fail only their rows, before any group lookup or write', async (t) => {
  const csv = `username,enabled,emailVerified,temporary,groups
alice,maybe,,,On-call
bob,yes,,,
carol,,2,,On-call
dave,,,on,On-call`;
  const { requests, created, output, exitCode } = await importUsers(t, 'users.csv', csv, ['--json']);
  assert.deepEqual(requests, [`POST ${usersPath}`]);
  assert.deepEqual(created, [{ username: 'bob', enabled: true }]);
  const result = JSON.parse(output.join('\n'));
  assert.equal(result.imported, 1);
  assert.equal(result.failed, 3);
  assert.deepEqual(result.errors.map(({ row, username }: { row: number; username: string }) => [row, username]),
    [[1, 'alice'], [3, 'carol'], [4, 'dave']]);
  for (const [i, field] of ['enabled', 'emailVerified', 'temporary'].entries()) {
    assert.ok(result.errors[i].error.includes(`"${field}"`));
    assert.match(result.errors[i].error, /true, false, 1, 0, yes, no/);
  }
  assert.equal(exitCode, 1);
});

test('CSV --dry-run --json validates booleans and returns a single report without writes', async (t) => {
  const csv = 'username,enabled\nalice,0\nbob,sometimes';
  const { requests, output, exitCode } = await importUsers(t, 'users.csv', csv, ['--dry-run', '--json']);
  assert.deepEqual(requests, []);
  const preview = JSON.parse(output.join('\n'));
  assert.equal(preview.dryRun, true);
  assert.equal(preview.valid, 1);
  assert.equal(preview.invalid, 1);
  assert.equal(preview.errors.length, 1);
  assert.equal(preview.errors[0].row, 2);
  assert.match(preview.errors[0].error, /Invalid "enabled"/);
  assert.equal(exitCode, 1);
});

test('JSON user files preserve boolean values and emit only the import summary', async (t) => {
  const users = [{ username: 'alice', enabled: false, emailVerified: true, temporary: false }];
  const { created, output, exitCode } = await importUsers(t, 'users.json', JSON.stringify(users), ['--json']);
  assert.deepEqual(created, users);
  assert.deepEqual(JSON.parse(output.join('\n')), { imported: 1, failed: 0, errors: [] });
  assert.equal(exitCode, undefined);
});

test('CSV boolean spellings in a JSON file produce a row error', async (t) => {
  const users = [{ username: 'alice', enabled: 'no' }, { username: 'bob', enabled: false }];
  const { created, output, exitCode } = await importUsers(t, 'users.json', JSON.stringify(users), ['--json']);
  assert.deepEqual(created, [users[1]]);
  assert.deepEqual(JSON.parse(output.join('\n')), {
    imported: 1, failed: 1, errors: [{ row: 1, username: 'alice', error: 'Invalid "enabled" field. Expected a boolean.' }],
  });
  assert.equal(exitCode, 1);
});
