import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerClientCommands } from '../src/commands/client.js';
import { registerRoleCommands } from '../src/commands/role.js';

function mockAdmin(t: TestContext) {
  const vars = {
    IDENPLANE_SERVER_URL: 'https://idenplane.test',
    ADMIN_API_KEY: 'example-admin-key',
  };
  for (const [key, value] of Object.entries(vars)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }

  const fetch = t.mock.method(globalThis, 'fetch', async (_input: string | URL | Request, _init?: RequestInit) =>
    Response.json({ clientSecret: 'new-secret' }),
  );
  const log = t.mock.method(console, 'log', (..._args: unknown[]) => {});
  const program = new Command().exitOverride();
  registerClientCommands(program);
  registerRoleCommands(program);
  return { fetch, log, program };
}

test('client rotate-secret POSTs to regenerate-secret', async (t) => {
  const { fetch, log, program } = mockAdmin(t);
  await program.parseAsync(['node', 'idenplane', 'client', 'rotate-secret', 'my-app/api', '--realm', 'demo', '--json']);

  assert.equal(fetch.mock.callCount(), 1);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(new URL(url as string).pathname, '/admin/realms/demo/clients/my-app%2Fapi/regenerate-secret');
  assert.equal((init as RequestInit).method, 'POST');
  assert.deepEqual(JSON.parse(log.mock.calls[0].arguments[0] as string), { clientSecret: 'new-secret' });
});

test('role get sends a role name as a single URL segment', async (t) => {
  const { fetch, program } = mockAdmin(t);
  await program.parseAsync(['node', 'idenplane', 'role', 'get', 'docs/read?internal', '--realm', 'demo', '--json']);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(new URL(url as string).pathname, '/admin/realms/demo/roles/docs%2Fread%3Finternal');
  assert.equal((init as RequestInit).method, 'GET');
});
