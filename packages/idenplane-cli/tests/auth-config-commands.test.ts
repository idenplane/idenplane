import { after, afterEach, before, beforeEach, mock, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { Command } from 'commander';

const testHome = mkdtempSync(join(os.tmpdir(), 'idenplane-cli-auth-'));
const envKeys = ['IDENPLANE_SERVER_URL', 'AUTHME_SERVER_URL', 'ADMIN_API_KEY', 'IDENPLANE_TOKEN', 'AUTHME_TOKEN'];
let savedEnv: Array<string | undefined>;
let config: typeof import('../src/config.js');
let registerAuthCommands: typeof import('../src/commands/auth.js')['registerAuthCommands'];
let registerConfigCommands: typeof import('../src/commands/config.js')['registerConfigCommands'];

before(async () => {
  // The config module resolves its paths on import. Keep test credentials in a temporary directory.
  const homedir = mock.method(os, 'homedir', () => testHome);
  syncBuiltinESMExports();
  try {
    config = await import('../src/config.js');
    ({ registerAuthCommands } = await import('../src/commands/auth.js'));
    ({ registerConfigCommands } = await import('../src/commands/config.js'));
  } finally {
    homedir.mock.restore();
    syncBuiltinESMExports();
  }
});

beforeEach(() => {
  savedEnv = envKeys.map((key) => process.env[key]);
  for (const key of envKeys) delete process.env[key];
});

afterEach(() => {
  envKeys.forEach((key, i) => {
    if (savedEnv[i] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[i];
  });
  config.clearConfig();
});

after(() => rmSync(testHome, { recursive: true, force: true }));

const saved = { serverUrl: 'http://saved.test', accessToken: 'saved-token', defaultRealm: 'demo' };
const server = 'http://idenplane.test';
const passwordLogin = ['login', '--server', server, '--username', 'alice', '--password', 'example-password'];

function setup(t: TestContext) {
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(stripVTControlCharacters(line)));
  return {
    output,
    run: (...args: string[]) => {
      const program = new Command().exitOverride();
      registerAuthCommands(program);
      registerConfigCommands(program);
      return program.parseAsync(['node', 'idenplane', ...args]);
    },
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

test('login rejects an MFA enrolment requirement before saving credentials', async (t) => {
  const { run, output } = setup(t);
  t.mock.method(globalThis, 'fetch', async () => json({
    access_token: 'restricted-token', mfa_enrolment_required: true,
  }));
  await assert.rejects(run(...passwordLogin), /Enrol MFA in the admin console or use --api-key/);
  assert.equal(config.loadConfig(), null);
  assert.doesNotMatch(output.join('\n'), /Logged in/);
});

test('API-key login validates the supplied server and key before replacing saved credentials', async (t) => {
  const { run } = setup(t);
  config.saveConfig(saved);
  process.env.IDENPLANE_SERVER_URL = 'http://env.test';
  process.env.ADMIN_API_KEY = 'env-key';
  let accepted = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, `${server}/admin/auth/me`);
    assert.equal(new Headers(init.headers).get('x-admin-api-key'), 'candidate-key');
    assert.equal(config.loadConfig()?.accessToken, saved.accessToken);
    return accepted ? json({ kind: 'api-key' }) : json({ message: 'Invalid API key' }, 401);
  });

  const args = ['login', '--server', server, '--api-key', 'candidate-key'];
  await assert.rejects(run(...args), /401: Invalid API key/);
  assert.equal(config.loadConfig()?.serverUrl, saved.serverUrl);
  assert.equal(config.loadConfig()?.accessToken, saved.accessToken);

  accepted = true;
  await run(...args);
  assert.equal(config.loadConfig()?.serverUrl, server);
  assert.equal(config.loadConfig()?.apiKey, 'candidate-key');
});

test('config validate rejects an unverified required MFA session', async (t) => {
  const { run, output } = setup(t);
  config.saveConfig(saved);
  let verified = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, `${saved.serverUrl}/admin/auth/me`);
    assert.equal(new Headers(init.headers).get('Authorization'), `Bearer ${saved.accessToken}`);
    return json({ username: 'alice', mfa: { enrolled: verified, required: true, verified } });
  });

  await assert.rejects(run('config', 'validate'), /Config validation failed: Admin MFA is required/);
  assert.doesNotMatch(output.join('\n'), /Authenticated as/);
  verified = true;
  await run('config', 'validate');
  assert.match(output.join('\n'), /Authenticated as/);
});

test('config show --json returns null when there are no credentials', async (t) => {
  const { run, output } = setup(t);
  await run('config', 'show', '--json');
  assert.equal(JSON.parse(output.join('\n')), null);
  await run('config', 'show');
  assert.match(output.at(-1)!, /No config found/);
});

test('config show and validate use environment auth with no file or over saved credentials', async (t) => {
  const { run, output } = setup(t);
  process.env.IDENPLANE_SERVER_URL = server;
  process.env.ADMIN_API_KEY = 'env-key';
  const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, _init: RequestInit) => json({ kind: 'api-key' }));

  await run('config', 'show', '--json');
  assert.deepEqual(JSON.parse(output[0]), {
    source: 'env', serverUrl: server, defaultRealm: '(not set)', apiKey: '<redacted>',
  });
  await run('config', 'validate');
  assert.equal(fetch.mock.calls[0].arguments[0], `${server}/admin/auth/me`);
  assert.equal(new Headers(fetch.mock.calls[0].arguments[1].headers).get('x-admin-api-key'), 'env-key');

  config.saveConfig(saved);
  delete process.env.ADMIN_API_KEY;
  process.env.IDENPLANE_TOKEN = 'env-token';
  await run('config', 'show', '--json');
  assert.deepEqual(JSON.parse(output.at(-1)!), {
    source: 'env', serverUrl: server, defaultRealm: '(not set)', accessToken: '<redacted>',
  });
  await run('config', 'validate');
  const [url, init] = fetch.mock.calls[1].arguments;
  assert.equal(url, `${server}/admin/auth/me`);
  assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer env-token');
  assert.doesNotMatch(output.join('\n'), /env-key|env-token|saved-token|saved\.test/);
});

test('config show identifies the encrypted config.json and redacts its credentials', async (t) => {
  const { run, output } = setup(t);
  config.saveConfig(saved);
  await run('config', 'show', '--json');
  const display = JSON.parse(output[0]);
  assert.equal(display.source, 'file');
  assert.equal(display.accessToken, '<redacted>');
  assert.equal(display.configFile, '~/.idenplane/config.json (credentials encrypted at rest)');
  assert.doesNotMatch(output[0], /saved-token/);
});

test('login connection failures include the request URL and network cause for either credential', async (t) => {
  const { run } = setup(t);
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const refused = new Error('connect ECONNREFUSED');
    const cause = url.endsWith('/me') ? new AggregateError([refused]) : refused;
    throw new TypeError('fetch failed', { cause });
  });
  await assert.rejects(run(...passwordLogin), /http:\/\/idenplane\.test\/admin\/auth\/login.*ECONNREFUSED/);
  await assert.rejects(run('login', '--server', server, '--api-key', 'candidate-key'),
    /http:\/\/idenplane\.test\/admin\/auth\/me.*ECONNREFUSED/);
  assert.equal(config.loadConfig(), null);
});

test('whoami shows API key as the identity and keeps the JSON response', async (t) => {
  const { run, output } = setup(t);
  process.env.IDENPLANE_SERVER_URL = server;
  process.env.ADMIN_API_KEY = 'env-key';
  const me = { kind: 'api-key', userId: 'api-key:admin', username: null, mfa: null, roles: ['super-admin'] };
  t.mock.method(globalThis, 'fetch', async () => json(me));
  await run('whoami');
  assert.match(output.join('\n'), /identity\s+API key/);
  assert.doesNotMatch(output.join('\n'), /username|mfa/);
  await run('whoami', '--json');
  assert.deepEqual(JSON.parse(output.at(-1)!), me);
});
