import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Command, CommanderError } from 'commander';
import { registerUserCommands } from '../src/commands/user.js';

const ENV = ['IDENPLANE_SERVER_URL', 'ADMIN_API_KEY', 'IDENPLANE_TOKEN'] as const;
let savedEnv: Record<string, string | undefined>;
let originalFetch: typeof fetch;
let urls: string[];

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  process.env.IDENPLANE_SERVER_URL = 'http://idenplane.test';
  process.env.ADMIN_API_KEY = 'example-admin-key';
  delete process.env.IDENPLANE_TOKEN;
  urls = [];
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL) => {
    urls.push(url.toString());
    return new Response(JSON.stringify({ users: [], total: 0 }), { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

async function run(args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeErr: () => {}, writeOut: () => {} });
  registerUserCommands(program);
  const originalLog = console.log;
  console.log = () => {};
  try {
    await program.parseAsync(['node', 'idenplane', ...args]);
  } finally {
    console.log = originalLog;
  }
}

test('user list pages with first/max', async () => {
  await run(['user', 'list', '--realm', 'r', '--first', '40', '--max', '20', '--json']);
  assert.equal(urls.length, 1);
  const url = new URL(urls[0]);
  assert.equal(url.pathname, '/admin/realms/r/users');
  assert.equal(url.searchParams.get('first'), '40');
  assert.equal(url.searchParams.get('max'), '20');
  for (const removed of ['skip', 'limit', 'page']) {
    assert.equal(url.searchParams.has(removed), false, `${removed} must not be sent`);
  }
});

test('user list defaults to first=0, max=50', async () => {
  await run(['user', 'list', '--realm', 'r', '--json']);
  const url = new URL(urls[0]);
  assert.equal(url.searchParams.get('first'), '0');
  assert.equal(url.searchParams.get('max'), '50');
});

for (const flag of ['--skip', '--limit']) {
  test(`user list no longer accepts the removed ${flag}`, async () => {
    await assert.rejects(
      run(['user', 'list', '--realm', 'r', flag, '5']),
      (err: unknown) => err instanceof CommanderError && err.code === 'commander.unknownOption',
    );
    assert.equal(urls.length, 0);
  });
}
