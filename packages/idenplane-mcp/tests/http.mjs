/** Streamable HTTP against a fake master realm. Run after building dist/index.js. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID, webcrypto } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } from 'jose';
import { startFakeIdenplane } from './fake-idenplane.mjs';

if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const resource = 'https://connector.example.com/mcp';
const issuer = 'https://auth.example.com/realms/master';
const metadata = '/.well-known/oauth-protected-resource';
const challenge = `resource_metadata="https://connector.example.com${metadata}/mcp"`;
const read = 'idenplane-mcp:read';
const write = 'idenplane-mcp:write';
const oauth = {
  clientId: 'idenplane-mcp-server',
  clientSecret: randomUUID() + ':+%',
  audience: 'idenplane-admin-api',
  grants: new Map(),
};
const now = () => Math.floor(Date.now() / 1000);
let key;
let fake;
let http;

function environment() {
  return {
    IDENPLANE_MCP_TRANSPORT: 'http',
    IDENPLANE_URL: fake.url,
    IDENPLANE_PUBLIC_URL: 'https://auth.example.com/',
    IDENPLANE_MCP_PUBLIC_URL: resource,
    IDENPLANE_MCP_CLIENT_SECRET: oauth.clientSecret,
    HOST: '127.0.0.1',
  };
}

async function launch(extra = {}) {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [entry], {
    env: { ...environment(), PORT: String(port), ...extra },
    stdio: 'ignore',
  });
  const exited = once(child, 'exit');
  const close = async () => {
    child.kill();
    await exited;
  };
  for (let attempt = 0; attempt < 200 && child.exitCode === null; attempt++) {
    const res = await fetch(url + '/healthz', { signal: AbortSignal.timeout(500) }).catch(() => null);
    if (res?.ok && await res.text() === 'ok') return { url, close };
    await sleep(50);
  }
  await close();
  throw new Error('HTTP server did not become healthy');
}

function sign(claims, signingKey = key) {
  return new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'test' }).sign(signingKey);
}

function claims(overrides = {}) {
  return { iss: issuer, aud: resource, exp: now() + 600, scope: read, jti: randomUUID(), ...overrides };
}

async function grant(overrides = {}, options = {}) {
  const payload = claims(overrides);
  const incoming = await sign(payload);
  const token = await sign({ ...payload, aud: oauth.audience, exp: options.exp ?? payload.exp });
  oauth.grants.set(incoming, { id: payload.jti, token, permissions: ['users:read'], ...options });
  return incoming;
}

function post(token, { method = 'tools/list', params = {}, headers, body, url = http.url + '/mcp' } = {}) {
  return fetch(url, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      ...(token && { Authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: body ?? JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
}

async function rpc(token, options) {
  const response = await post(token, options);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('mcp-session-id'), null);
  const { result } = await response.json();
  assert.ok(result);
  return result;
}

function names(result) {
  return result.tools.map((t) => t.name).sort();
}

const exchanges = () => fake.requests.filter((r) => r.url.endsWith('/token')).length;

describe('Remote MCP', () => {
  before(async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    key = privateKey;
    oauth.jwks = { keys: [{ ...await exportJWK(publicKey), kid: 'test', alg: 'ES256' }] };
    fake = await startFakeIdenplane({
      oauth,
      respond: ({ url }) => {
        if (url === '/admin/realms') return { body: [{ id: '1', name: 'example' }] };
        return { status: 403, body: { message: 'This action is not allowed through an AI connector' } };
      },
    });
    http = await launch();
  });

  after(async () => {
    await http?.close();
    await fake?.close();
  });

  it('serves both public discovery documents, health and no other routes', async () => {
    for (const path of [metadata, metadata + '/mcp']) {
      const res = await fetch(http.url + path);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        resource, authorization_servers: [issuer], scopes_supported: [read, write],
        bearer_methods_supported: ['header'], resource_name: 'Idenplane',
      });
    }
    assert.equal((await fetch(http.url + '/unknown')).status, 404);
    for (const method of ['GET', 'DELETE']) {
      const res = await fetch(http.url + '/mcp', { method });
      assert.equal(res.status, 405);
      assert.equal(res.headers.get('allow'), 'POST');
    }
    assert.equal(fake.requests.length, 0);
  });

  it('refuses unlisted origins before authentication', async () => {
    const res = await post(undefined, { headers: { Origin: 'https://app.example.com' } });
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('www-authenticate'), null);
  });

  it('challenges missing credentials with the path-specific public metadata URL', async () => {
    const res = await post();
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('www-authenticate'), `Bearer ${challenge}`);
    assert.ok((await res.json()).error_description);
  });

  it('rejects invalid claims, signatures and algorithms before exchange', async () => {
    const count = exchanges();
    const other = await generateKeyPair('ES256');
    const tokens = [
      'malformed',
      await sign(claims({ aud: resource + '/' })),
      await sign(claims({ iss: fake.url + '/realms/master' })),
      await sign(claims({ exp: now() - 60 })),
      await sign(claims({ exp: undefined })),
      await sign(claims(), other.privateKey),
      new UnsecuredJWT(claims()).encode(),
      await new SignJWT(claims()).setProtectedHeader({ alg: 'HS256' }).sign(Buffer.alloc(32)),
    ];
    for (const token of tokens) {
      const res = await post(token);
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('www-authenticate'), `Bearer ${challenge}, error="invalid_token"`);
      assert.equal((await res.json()).error, 'invalid_token');
    }
    assert.equal(exchanges(), count);
  });

  it('challenges insufficient scope without exchanging', async () => {
    const count = exchanges();
    const res = await post(await sign(claims({ scope: 'openid idenplane-mcp:reader' })));
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('www-authenticate'), `Bearer error="insufficient_scope", scope="${read}", ${challenge}`);
    assert.equal((await res.json()).error, 'insufficient_scope');
    assert.equal(exchanges(), count);
  });

  it('initializes without a session and accepts notifications on a fresh POST', async () => {
    const token = await grant();
    const result = await rpc(token, {
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'http-smoke', version: '1' },
      },
    });
    assert.equal(result.serverInfo.name, 'idenplane-mcp');
    assert.equal(result.serverInfo.title, 'Idenplane');
    assert.equal(result.serverInfo.websiteUrl, 'https://idenplane.com');
    assert.deepEqual(result.serverInfo.icons, [
      { src: 'https://auth.example.com/favicon.svg', mimeType: 'image/svg+xml' },
      { src: 'https://auth.example.com/apple-touch-icon.png', mimeType: 'image/png', sizes: ['180x180'] },
    ]);
    const res = await post(token, {
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    assert.equal(res.status, 202);
  });

  it('isolates read and write callers and honors narrower admin permissions', async () => {
    const reader = await grant({ aud: ['other', resource] });
    const writer = await grant({ scope: write }, { permissions: ['users:write'] });
    const limited = await grant({ scope: write }, { permissions: ['groups:read'] });
    const [a, b, c] = await Promise.all([rpc(reader), rpc(writer), rpc(limited)]);
    assert.deepEqual(names(a), ['get_user', 'get_user_roles', 'list_realms', 'list_user_groups', 'list_users']);
    assert.ok(names(b).includes('create_user'));
    assert.ok(!names(b).includes('create_group'));
    assert.deepEqual(names(c), ['get_group', 'list_group_members', 'list_groups', 'list_realms']);
    assert.equal(fake.requests.filter((r) => r.url.endsWith('/certs')).length, 1);
  });

  it('uses only the exchanged bearer for permissions and tools, reusing one exchange', async () => {
    const token = await grant();
    const start = fake.requests.length;
    await rpc(token);
    const result = await rpc(token, { method: 'tools/call', params: { name: 'list_realms', arguments: {} } });
    assert.deepEqual(JSON.parse(result.content[0].text), [{ id: '1', name: 'example' }]);
    const calls = fake.requests.slice(start);
    assert.deepEqual(calls.map((r) => r.url), [
      '/realms/master/protocol/openid-connect/token', '/admin/auth/permissions', '/admin/realms',
    ]);
    assert.ok(calls.slice(1).every((r) => r.delegated && r.key === undefined && r.grantId === oauth.grants.get(token).id));
  });

  it('shares one in-flight exchange across concurrent requests', async () => {
    const token = await grant();
    const count = exchanges();
    await Promise.all([rpc(token), rpc(token)]);
    assert.equal(exchanges(), count + 1);
  });

  it('reports ceiling refusals as tool errors', async () => {
    const result = await rpc(await grant(), {
      method: 'tools/call', params: { name: 'get_user', arguments: { realmName: 'master', userId: 'one' } },
    });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /HTTP 403: .*not allowed through an AI connector/);
  });

  it('does not cache within 30 seconds of either expiry', async () => {
    for (const token of [await grant({ exp: now() + 25 }, { exp: now() + 600 }), await grant({}, { exp: now() + 25 })]) {
      const count = exchanges();
      await rpc(token);
      await rpc(token);
      assert.equal(exchanges(), count + 2);
    }
  });

  it('distinguishes exchange refusal from outage and never returns upstream details', async () => {
    for (const status of [400, 401, 503]) {
      const token = await grant({}, { status });
      const res = await post(token);
      assert.equal(res.status, status === 503 ? 502 : 401);
      if (status !== 503) assert.match(res.headers.get('www-authenticate'), /error="invalid_token"/);
      const text = await res.text();
      assert.ok(!text.includes('private exchange detail') && !text.includes(token) && !text.includes(oauth.clientSecret));
      delete oauth.grants.get(token).status;
      await rpc(token);
    }
  });

  it('never grants legacy full access on a missing permissions endpoint', async () => {
    assert.equal((await post(await grant({}, { permissionsStatus: 404 }))).status, 502);
  });

  it('refuses to pass through a subject token returned by a broken exchange endpoint', async () => {
    const token = await grant();
    oauth.grants.get(token).token = token;
    const start = fake.requests.length;
    assert.equal((await post(token)).status, 502);
    assert.ok(!fake.requests.slice(start).some((r) => r.url.startsWith('/admin/')));
  });

  it('limits JSON bodies and handles malformed JSON', async () => {
    const token = await grant();
    assert.equal((await post(token, { body: '{' })).status, 400);
    assert.equal((await post(token, { body: ' '.repeat(1024 * 1024 + 1) })).status, 413);
  });

  it('supports a custom path, an allowed origin and forced read-only access', async () => {
    const path = '/custom/mcp';
    const aud = 'https://connector.example.com' + path;
    const second = await launch({
      IDENPLANE_MCP_PUBLIC_URL: aud,
      IDENPLANE_MCP_ALLOWED_ORIGINS: 'https://other.example.com, https://app.example.com',
      IDENPLANE_MCP_READ_ONLY: 'yes',
    });
    try {
      const token = await grant({ aud, scope: write }, { permissions: ['users:write'] });
      const tools = names(await rpc(token, { url: second.url + path, headers: { Origin: 'https://app.example.com' } }));
      assert.ok(tools.includes('get_user') && !tools.includes('create_user'));
      assert.equal((await fetch(second.url + '/mcp')).status, 404);
      assert.equal((await (await fetch(second.url + metadata + path)).json()).resource, aud);
    } finally {
      await second.close();
    }
  });

  for (const [name, value] of [
    ['IDENPLANE_ADMIN_TOKEN', 'unused'],
    ['IDENPLANE_MCP_CLIENT_SECRET', undefined],
    ['IDENPLANE_PUBLIC_URL', 'http://auth.example.com'],
    ['IDENPLANE_MCP_PUBLIC_URL', 'http://connector.example.com/mcp'],
    ['IDENPLANE_MCP_ALLOWED_ORIGINS', '*'],
    ['PORT', 'invalid'],
    ['IDENPLANE_MCP_TRANSPORT', 'unknown'],
  ]) {
    it(`refuses invalid startup configuration for ${name}`, () => {
      const env = environment();
      if (value === undefined) delete env[name];
      else env[name] = value;
      const child = spawnSync(process.execPath, [entry], { env, encoding: 'utf8', timeout: 10_000 });
      assert.equal(child.status, 1);
      assert.ok(child.stderr.includes(name) && !child.stderr.includes(oauth.clientSecret));
    });
  }
});
