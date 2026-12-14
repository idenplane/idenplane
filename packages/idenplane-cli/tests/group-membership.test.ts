import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerGroupCommands } from '../src/commands/group.js';

const groupsPath = '/admin/realms/acme/groups';
const usersPath = '/admin/realms/acme/users';
const groups = [
  { id: 'backend-id', name: 'Backend', parentId: 'engineering-id' },
  { id: 'engineering-id', name: 'Engineering', parentId: null },
];

function setup(t: TestContext, handle: (url: URL, method: string, init: RequestInit) => Response) {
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
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    requests.push(`${method} ${url.pathname}${url.search}`);
    return handle(url, method, init);
  });

  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  const program = new Command().exitOverride();
  registerGroupCommands(program);
  return {
    requests,
    output,
    run: (...args: string[]) => program.parseAsync(['node', 'idenplane', 'group', ...args, '--realm', 'acme']),
  };
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

test('add-member resolves the full group path and exact username before issuing PUT', async (t) => {
  const { run, requests } = setup(t, (url, method) => {
    if (url.pathname === groupsPath) return json(groups);
    if (url.pathname === `${usersPath}/alice`) return json({ message: 'User not found' }, 404);
    if (url.pathname === usersPath) {
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        username: 'alice', exact: 'true', first: '0', max: '50',
      });
      return json({ users: [{ id: 'other-id', username: 'Alice' }, { id: 'user-id', username: 'alice' }], total: 2 });
    }
    assert.equal(method, 'PUT');
    assert.equal(url.pathname, `${usersPath}/user-id/groups/backend-id`);
    return new Response(null, { status: 200 });
  });
  await run('add-member', '/Engineering/Backend', 'alice');
  assert.deepEqual(requests, [
    `GET ${groupsPath}`,
    `GET ${usersPath}/alice`,
    `GET ${usersPath}?username=alice&exact=true&first=0&max=50`,
    `PUT ${usersPath}/user-id/groups/backend-id`,
  ]);
});

test('remove-member accepts IDs and issues DELETE', async (t) => {
  const { run, requests } = setup(t, (url) => {
    if (url.pathname === groupsPath) return json(groups);
    if (url.pathname === `${usersPath}/user-id`) return json({ id: 'user-id', username: 'alice' });
    return new Response(null, { status: 204 });
  });
  await run('remove-member', 'backend-id', 'user-id');
  assert.deepEqual(requests, [
    `GET ${groupsPath}`,
    `GET ${usersPath}/user-id`,
    `DELETE ${usersPath}/user-id/groups/backend-id`,
  ]);
});

test('members resolves a group name and prints the unpaged member list as JSON', async (t) => {
  const members = [{ id: 'user-id', username: 'alice' }];
  const { run, requests, output } = setup(t, (url) => json(url.pathname === groupsPath ? groups : members));
  await run('members', 'Backend', '--json');
  assert.deepEqual(requests, [`GET ${groupsPath}`, `GET ${groupsPath}/backend-id/members`]);
  assert.deepEqual(JSON.parse(output[0]), members);
});

test('members rejects a path with the wrong parent', async (t) => {
  const { run, requests } = setup(t, () => json(groups));
  await assert.rejects(run('members', '/Other/Backend'), /Group "\/Other\/Backend" not found/);
  assert.deepEqual(requests, [`GET ${groupsPath}`]);
});

test('remove-member rejects an unknown username without changing membership', async (t) => {
  const { run, requests } = setup(t, (url) => {
    if (url.pathname === groupsPath) return json(groups);
    if (url.pathname === usersPath) return json({ users: [{ id: 'other-id', username: 'Alice' }], total: 1 });
    return json({ message: 'User not found' }, 404);
  });
  await assert.rejects(run('remove-member', 'Backend', 'alice'), /User "alice" not found/);
  assert.equal(requests.length, 3);
  assert.ok(requests.every((request) => request.startsWith('GET ')));
});

test('group list applies --search locally because the API accepts no search parameter', async (t) => {
  const { run, requests, output } = setup(t, () => json(groups));
  await run('list', '--search', 'BACK', '--json');
  assert.deepEqual(requests, [`GET ${groupsPath}`]);
  assert.deepEqual(JSON.parse(output[0]), [groups[0]]);
});

test('group get, update, and delete accept a name, path, or ID', async (t) => {
  const { run, requests } = setup(t, (url, method) => {
    if (url.pathname === groupsPath) return json(groups);
    return method === 'DELETE' ? new Response(null, { status: 204 }) : json(groups[0]);
  });
  await run('get', 'Backend', '--json');
  await run('update', '/Engineering/Backend', '--name', 'Platform', '--json');
  await run('delete', 'backend-id', '--yes');
  assert.deepEqual(requests, [
    `GET ${groupsPath}`, `GET ${groupsPath}/backend-id`,
    `GET ${groupsPath}`, `PUT ${groupsPath}/backend-id`,
    `GET ${groupsPath}`, `DELETE ${groupsPath}/backend-id`,
  ]);
});

test('group create resolves the parent name or nested path to a parent ID', async (t) => {
  const parents: string[] = [];
  const { run } = setup(t, (_url, method, init) => {
    if (method === 'GET') return json(groups);
    assert.equal(method, 'POST');
    parents.push(JSON.parse(String(init.body)).parentId);
    return json({ id: 'new-id' }, 201);
  });
  await run('create', 'Services', '--parent', 'Engineering');
  await run('create', 'Databases', '--parent', '/Engineering/Backend');
  await run('create', 'Storage', '--parent', 'backend-id');
  assert.deepEqual(parents, ['engineering-id', 'backend-id', 'backend-id']);
});

test('group delete rejects an ambiguous name before issuing a delete', async (t) => {
  const { run, requests } = setup(t, () => json([
    ...groups,
    { id: 'other-id', name: 'Backend', parentId: null },
  ]));
  await assert.rejects(run('delete', 'Backend', '--yes'), /Group name "Backend" is ambiguous/);
  assert.deepEqual(requests, [`GET ${groupsPath}`]);
});
