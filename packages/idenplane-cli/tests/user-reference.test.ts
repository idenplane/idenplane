import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerRoleCommands } from '../src/commands/role.js';
import { registerUserCommands } from '../src/commands/user.js';

const users = '/admin/realms/acme/users';
const alice = { id: 'alice-id', username: 'alice' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function setup(t: TestContext) {
  const env = { IDENPLANE_SERVER_URL: 'http://idenplane.test', ADMIN_API_KEY: 'example-admin-key' };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }

  const requests: Array<{ method: string; path: string; body?: unknown }> = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const { pathname, search } = new URL(input);
    const method = init.method ?? 'GET';
    requests.push({ method, path: pathname + search, body: init.body && JSON.parse(String(init.body)) });
    if (method === 'GET' && pathname === users) {
      return json({ users: [{ id: 'other-id', username: 'Alice' }, alice], total: 2 });
    }
    if (pathname === `${users}/alice`) return json({ message: 'User not found' }, 404);
    if (method === 'DELETE') return new Response(null, { status: 204 });
    return json(alice);
  });
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  return {
    requests,
    output,
    run: (...args: string[]) => {
      const program = new Command().exitOverride();
      registerUserCommands(program);
      registerRoleCommands(program);
      return program.parseAsync(['node', 'idenplane', ...args, '--realm', 'acme']);
    },
  };
}

test('user get accepts a case-exact username or an ID', async (t) => {
  const { run, output, requests } = setup(t);
  await run('user', 'get', 'alice', '--json');
  await run('user', 'get', alice.id, '--json');
  assert.deepEqual(output.map((line) => JSON.parse(line)), [alice, alice]);
  assert.deepEqual(requests.map(({ path }) => path), [
    `${users}/alice`, `${users}?username=alice&exact=true&first=0&max=50`, `${users}/${alice.id}`,
  ]);
});

test('user update, delete, and set-password write to the resolved user ID', async (t) => {
  const { run, requests } = setup(t);
  await run('user', 'update', 'alice', '--email', 'alice@example.test');
  await run('user', 'delete', 'alice', '--yes');
  await run('user', 'set-password', 'alice', '--password', 'new-password');
  assert.deepEqual(requests.filter(({ method }) => method !== 'GET'), [
    { method: 'PUT', path: `${users}/${alice.id}`, body: { email: 'alice@example.test' } },
    { method: 'DELETE', path: `${users}/${alice.id}`, body: undefined },
    { method: 'PUT', path: `${users}/${alice.id}/reset-password`, body: { password: 'new-password' } },
  ]);
});

test('role assign, unassign, and remove target the resolved user ID', async (t) => {
  const { run, requests } = setup(t);
  await run('role', 'assign', 'alice', 'reader');
  await run('role', 'unassign', 'alice', 'reader');
  await run('role', 'remove', alice.id, 'reader');
  const path = `${users}/${alice.id}/role-mappings/realm`;
  const body = { roleNames: ['reader'] };
  assert.deepEqual(requests.filter(({ method }) => method !== 'GET'), [
    { method: 'POST', path, body },
    { method: 'DELETE', path, body },
    { method: 'DELETE', path, body },
  ]);
});
