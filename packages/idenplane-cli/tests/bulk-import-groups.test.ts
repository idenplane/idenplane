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
  const write = t.mock.method(process.stdout, 'write', () => true);
  const program = new Command().exitOverride();
  registerUserCommands(program);
  try {
    await program.parseAsync(['node', 'idenplane', 'user', 'bulk-import', '--realm', 'acme', '--file', file, ...args]);
  } finally {
    write.mock.restore();
  }
  return { requests, created, output };
}

test('CSV import adds a user to semicolon-separated groups and skips only the row with a missing group', async (t) => {
  const csv = `username,email,groups
alice,alice@example.com,/Engineering/Backend; On-call; backend-id
bob,,On-call;Missing
carol,,`;
  const { requests, created, output } = await importUsers(t, 'users.csv', csv, ['--json']);
  assert.deepEqual(requests, [
    `GET ${groupsPath}`,
    `POST ${usersPath}`,
    `PUT ${usersPath}/alice-id/groups/backend-id`,
    `PUT ${usersPath}/alice-id/groups/on-call-id`,
    `POST ${usersPath}`,
  ]);
  assert.deepEqual(created, [{ username: 'alice', email: 'alice@example.com' }, { username: 'carol' }]);
  assert.deepEqual(JSON.parse(output[output.length - 1]), {
    imported: 2,
    failed: 1,
    errors: [{ row: 2, username: 'bob', error: 'Group "Missing" not found.' }],
  });
});

test('CSV dry-run validates groups and reports an invalid row without writing', async (t) => {
  const csv = 'username,groups\nalice,On-call\nbob,Missing\ncarol,';
  const { requests, output } = await importUsers(t, 'users.csv', csv, ['--dry-run']);
  assert.deepEqual(requests, [`GET ${groupsPath}`]);
  assert.match(output.join('\n'), /row 2 \(bob\): Group "Missing" not found/);
  assert.match(output.join('\n'), /Dry run complete\. 2 valid, 1 invalid\./);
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
  assert.match(output.join('\n'), /row 2 \(bob\): Invalid "groups" field/);
});

test('a failed membership write is reported and the next group assignment is attempted', async (t) => {
  const csv = 'username,groups\nalice,Backend;On-call\nbob,';
  const { requests, output } = await importUsers(t, 'users.csv', csv, ['--json'], 'backend-id');
  assert.deepEqual(requests, [
    `GET ${groupsPath}`,
    `POST ${usersPath}`,
    `PUT ${usersPath}/alice-id/groups/backend-id`,
    `PUT ${usersPath}/alice-id/groups/on-call-id`,
    `POST ${usersPath}`,
  ]);
  const result = JSON.parse(output[output.length - 1]);
  assert.equal(result.imported, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.errors[0].row, 1);
  assert.match(result.errors[0].error, /User created, but group assignment failed for "Backend"/);
});

test('CSV import without a groups column makes no group requests', async (t) => {
  const { requests, created } = await importUsers(t, 'users.csv', 'username,firstName\nalice,Alice');
  assert.deepEqual(requests, [`POST ${usersPath}`]);
  assert.deepEqual(created, [{ username: 'alice', firstName: 'Alice' }]);
});
