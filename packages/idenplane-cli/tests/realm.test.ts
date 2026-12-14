import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripVTControlCharacters } from 'node:util';
import { Command } from 'commander';
import { registerRealmCommands } from '../src/commands/realm.js';

const realm = {
  id: 'realm-id',
  name: 'demo',
  displayName: 'Demo realm',
  enabled: false,
  loginTheme: 'custom-theme',
  tokenSettings: { lifespan: 300 },
};

test('realm list, get, and create show three table columns and preserve the full JSON', async (t) => {
  const env = { IDENPLANE_SERVER_URL: 'http://idenplane.test', ADMIN_API_KEY: 'example-admin-key' };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const fetch = t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const value = new URL(input).pathname === '/admin/realms' && init.method === 'GET' ? [realm] : realm;
    return new Response(JSON.stringify(value));
  });
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(stripVTControlCharacters(line)));
  const run = (...args: string[]) => {
    const program = new Command().exitOverride();
    registerRealmCommands(program);
    output.length = 0;
    return program.parseAsync(['node', 'idenplane', 'realm', ...args]);
  };

  for (const args of [['list'], ['get', 'demo'], ['create', 'demo', '--disabled']]) {
    await run(...args);
    assert.deepEqual(output[0].trim().split(/\s+/), ['NAME', 'DISPLAYNAME', 'ENABLED']);
    assert.match(output[2], /demo\s+Demo realm\s+false/);
    assert.doesNotMatch(output.join('\n'), /realm-id|custom-theme|tokenSettings/);

    await run(...args, '--json');
    assert.deepEqual(JSON.parse(output[0]), args[0] === 'list' ? [realm] : realm);
  }

  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url, init] }) => `${init.method} ${new URL(url).pathname}`), [
    'GET /admin/realms', 'GET /admin/realms',
    'GET /admin/realms/demo', 'GET /admin/realms/demo',
    'POST /admin/realms', 'POST /admin/realms',
  ]);
});
