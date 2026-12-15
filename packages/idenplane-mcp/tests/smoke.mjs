/**
 * Smoke test: drives the MCP server against a stand-in for the admin API.
 *
 * Run: node --test tests/smoke.mjs
 */

import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { startFakeIdenplane } from './fake-idenplane.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverPath = join(__dirname, '..', 'dist', 'index.js');

const READ_TOOLS = [
  'list_realms', 'get_realm', 'list_clients', 'get_client', 'list_users', 'get_user',
  'list_roles', 'get_user_roles', 'list_role_members', 'list_groups', 'get_group',
  'list_group_members', 'list_user_groups', 'list_active_sessions', 'query_audit_events',
];
const WRITE_TOOLS = [
  'create_realm', 'create_client', 'update_client', 'create_user', 'assign_role',
  'create_group', 'update_group', 'add_group_member',
];
const DESTRUCTIVE_TOOLS = [
  'update_user', 'delete_user', 'set_user_password', 'set_user_roles', 'remove_user_roles',
  'delete_client', 'delete_group', 'remove_group_member', 'revoke_session', 'revoke_user_sessions',
];
const NOT_IDEMPOTENT = [
  'create_realm', 'create_client', 'create_user', 'create_group', 'set_user_password', 'set_user_roles',
];

const realmName = 'test';
const realmPath = '/admin/realms/test';
const userId = 'user-1';
const userPath = realmPath + '/users/' + userId;
const user = { id: userId, username: 'sara', enabled: true };
const group = { id: 'group-1', name: 'Support' };
const rolesPath = userPath + '/role-mappings';
const role = { id: 'role-1', name: 'Team #1 / Manager?' };
const clientId = 'spa.example#v2';
const clientPath = realmPath + '/clients/spa.example%23v2';
const oidcClient = { id: 'client-1', clientId };
const password = 'Temporary-42-example!';
const urlSettings = {
  redirectUris: ['https://spa.example/callback'],
  webOrigins: ['https://spa.example'],
  postLogoutRedirectUris: ['https://spa.example/signed-out'],
};

describe('MCP server smoke test', () => {
  let idenplane;
  let client;
  let respond;

  before(async () => {
    idenplane = await startFakeIdenplane({ respond: (request) => respond?.(request) });
    client = new Client({ name: 'smoke-test-client', version: '0.0.1' });
    const env = { ...process.env };
    delete env.IDENPLANE_PUBLIC_URL;
    await client.connect(new StdioClientTransport({
      command: 'node',
      args: [serverPath],
      env: {
        ...env,
        IDENPLANE_URL: idenplane.url,
        IDENPLANE_ADMIN_TOKEN: 'dummy',
        IDENPLANE_MCP_READ_ONLY: '',
      },
    }));
  });

  after(async () => {
    await client.close();
    await idenplane.close();
  });

  async function call(name, args = {}) {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return JSON.parse(result.content[0].text);
  }

  async function callError(name, args, pattern) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, pattern);
  }

  it('advertises the brand without icon URLs when stdio has no public URL', () => {
    const info = client.getServerVersion();
    assert.equal(info.title, 'Idenplane');
    assert.equal(info.websiteUrl, 'https://idenplane.com');
    assert.equal(info.icons, undefined);
  });

  it('lists all expected tools with annotations and description prefixes', async () => {
    const { tools } = await client.listTools();
    const expected = [...READ_TOOLS, ...WRITE_TOOLS, ...DESTRUCTIVE_TOOLS].sort();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), expected);
    for (const { name, annotations, description } of tools) {
      assert.ok(annotations?.title?.trim(), name);
      const readOnly = READ_TOOLS.includes(name);
      const destructive = DESTRUCTIVE_TOOLS.includes(name);
      assert.equal(annotations.readOnlyHint, readOnly, name);
      assert.equal(annotations.destructiveHint, destructive, name);
      assert.equal(annotations.idempotentHint, !NOT_IDEMPOTENT.includes(name), name);
      assert.equal(annotations.openWorldHint, false, name);
      if (!readOnly) assert.ok(description.startsWith(destructive ? '[DESTRUCTIVE]' : '[WRITE]'), name);
    }
  });

  const userArgs = { realmName, userId };
  const clientArgs = { realmName, clientId };
  const page = { first: 10, max: 5 };
  const readUser = { method: 'GET', url: rolesPath + '/realm' };
  const cases = [
    {
      name: 'update_user', args: { ...userArgs, enabled: false, emailVerified: true, lastName: null },
      requests: [{ method: 'PATCH', url: userPath, body: { enabled: false, emailVerified: true, lastName: null } }],
      replies: [{ body: { ...user, enabled: false, emailVerified: true, lastName: null } }],
      result: { ...user, enabled: false, emailVerified: true, lastName: null },
    },
    {
      name: 'delete_user', args: userArgs,
      requests: [{ method: 'DELETE', url: userPath }],
      replies: [{ status: 204 }],
      result: { deleted: true, userId },
    },
    {
      name: 'set_user_password', args: { ...userArgs, password },
      requests: [{ method: 'PUT', url: userPath + '/reset-password', body: { password, temporary: true } }],
      replies: [{ status: 204 }],
      result: { userId, passwordUpdated: true, temporary: true },
    },
    {
      name: 'get_user_roles', args: userArgs,
      requests: [readUser, { method: 'GET', url: rolesPath + '/effective' }],
      replies: [{ body: [role] }, { body: { realmRoles: [role.name, 'inherited'], clientRoles: {} } }],
      result: { directRoles: [role], effectiveRoles: { realmRoles: [role.name, 'inherited'], clientRoles: {} } },
    },
    {
      name: 'remove_user_roles', args: { ...userArgs, roleNames: [role.name] },
      requests: [{ method: 'DELETE', url: rolesPath + '/realm', body: { roleNames: [role.name] } }, readUser],
      replies: [{ status: 204 }, { body: [{ name: 'remaining' }] }],
      result: { userId, allAssignedRoles: ['remaining'] },
    },
    {
      name: 'list_user_groups', args: userArgs,
      requests: [{ method: 'GET', url: userPath + '/groups' }],
      replies: [{ body: [group] }],
      result: [group],
    },
    {
      name: 'revoke_user_sessions', args: userArgs,
      requests: [{ method: 'DELETE', url: userPath + '/sessions' }],
      replies: [{ status: 204 }],
      result: { revoked: true, userId },
    },
    {
      name: 'list_group_members', args: { realmName, groupId: group.id, ...page },
      requests: [{ method: 'GET', url: realmPath + '/groups/group-1/members?first=10&max=5' }],
      replies: [{ body: [user] }],
      result: [user],
    },
    {
      name: 'list_role_members', args: { realmName, roleName: role.name, ...page },
      requests: [{ method: 'GET', url: realmPath + '/roles/Team%20%231%20%2F%20Manager%3F/users?first=10&max=5' }],
      replies: [{ body: { users: [user], total: 11 } }],
      result: { users: [user], total: 11 },
    },
    {
      name: 'get_client', args: clientArgs,
      requests: [{ method: 'GET', url: clientPath }],
      replies: [{ body: oidcClient }],
      result: oidcClient,
    },
    {
      name: 'update_client', args: { ...clientArgs, enabled: false, ...urlSettings, webOrigins: [] },
      requests: [{ method: 'PATCH', url: clientPath, body: { enabled: false, ...urlSettings, webOrigins: [] } }],
      replies: [{ body: { ...oidcClient, enabled: false, ...urlSettings, webOrigins: [] } }],
      result: { ...oidcClient, enabled: false, ...urlSettings, webOrigins: [] },
    },
    {
      name: 'delete_client', args: clientArgs,
      requests: [{ method: 'DELETE', url: clientPath }],
      replies: [{ status: 204 }],
      result: { deleted: true, clientId },
    },
  ];

  for (const { name, args, requests, replies, result } of cases) {
    it(`${name} uses the admin API contract and reports a refusal`, async () => {
      const start = idenplane.requests.length;
      respond = () => replies[idenplane.requests.length - start - 1];
      assert.deepEqual(await call(name, args), result);
      assert.deepEqual(
        idenplane.requests.slice(start),
        requests.map((request) => ({ ...request, key: 'dummy' })),
      );

      const beforeError = idenplane.requests.length;
      respond = () => ({ status: 403, body: { message: 'Refused' } });
      await callError(name, args, /HTTP 403: Refused/);
      assert.equal(idenplane.requests.length, beforeError + 1);
    });
  }

  it('rejects dot segments before interpolating client identifiers and role names', async () => {
    const start = idenplane.requests.length;
    await callError('get_client', { realmName, clientId: '..' }, /URL dot segment/);
    await callError('list_role_members', { realmName, roleName: '..' }, /URL dot segment/);
    assert.equal(idenplane.requests.length, start);
  });

  it('create_user defaults to a temporary password only when a password is given', async () => {
    const start = idenplane.requests.length;
    respond = () => ({ status: 201, body: user });
    for (const args of [{}, { password }, { password, temporary: false }, { temporary: true }]) {
      assert.deepEqual(await call('create_user', { realmName, username: user.username, ...args }), user);
    }
    assert.deepEqual(idenplane.requests.slice(start), [
      { username: user.username, enabled: true },
      { username: user.username, enabled: true, password, temporary: true },
      { username: user.username, enabled: true, password, temporary: false },
      { username: user.username, enabled: true },
    ].map((body) => ({ method: 'POST', url: realmPath + '/users', key: 'dummy', body })));
  });

  it('set_user_password passes through temporary: false', async () => {
    respond = () => ({ status: 204 });
    assert.deepEqual(await call('set_user_password', { ...userArgs, password, temporary: false }), {
      userId, passwordUpdated: true, temporary: false,
    });
    assert.deepEqual(idenplane.requests.at(-1).body, { password, temporary: false });
  });

  it('create_client sends URL settings and drops the one-time secret from its output', async () => {
    const args = { realmName, clientId: 'confidential-app', ...urlSettings };
    const created = { ...oidcClient, clientId: args.clientId, ...urlSettings };
    respond = () => ({
      status: 201,
      body: { ...created, clientSecret: 'one-time-value', secretDisplayedOnce: true, secretWarning: 'Store it' },
    });
    assert.deepEqual(await call('create_client', args), created);
    assert.deepEqual(idenplane.requests.at(-1), {
      method: 'POST', url: realmPath + '/clients', key: 'dummy',
      body: { clientId: args.clientId, publicClient: false, ...urlSettings },
    });
  });

  it('list_realms returns summaries while get_realm returns the full realm', async () => {
    const summary = { id: 'realm-1', name: realmName, displayName: 'Test', enabled: true };
    const fullRealm = { ...summary, registrationAllowed: false, accessTokenLifespan: 300 };
    respond = ({ url }) => ({ body: url === '/admin/realms' ? [fullRealm] : fullRealm });
    assert.deepEqual(await call('list_realms'), [summary]);
    assert.deepEqual(await call('get_realm', { realmName }), fullRealm);
  });

  it('query_audit_events returns named and unnamed actors', async () => {
    const adminEvents = [{ id: 'event-1', actorName: 'Operations' }, { id: 'event-2', actorName: null }];
    respond = () => ({ body: adminEvents });
    assert.deepEqual(await call('query_audit_events', { realmName, kind: 'admin' }), { adminEvents });
  });

  for (const [header, delayMs] of [['1', 1000], [undefined, 2000]]) {
    it(`waits ${delayMs} ms before retrying a 429`, async () => {
      const times = [];
      respond = () => {
        times.push(performance.now());
        return times.length === 1
          ? { status: 429, headers: header === undefined ? {} : { 'Retry-After': header } }
          : { body: { name: realmName } };
      };
      assert.deepEqual(await call('get_realm', { realmName }), { name: realmName });
      assert.equal(times.length, 2);
      assert.ok(times[1] - times[0] >= delayMs - 20, `Retried after ${times[1] - times[0]} ms`);
    });
  }

  it('gives up after three retries and tells the agent to slow down', async () => {
    const start = idenplane.requests.length;
    respond = () => ({ status: 429, headers: { 'Retry-After': '0' } });
    await callError('get_realm', { realmName }, /admin key's rate limit was reached.*slow down/i);
    assert.equal(idenplane.requests.length - start, 4);
  });

  it('stops when Retry-After exceeds the wait budget', async () => {
    const start = idenplane.requests.length;
    respond = () => ({ status: 429, headers: { 'Retry-After': '31' } });
    await callError('get_realm', { realmName }, /admin key's rate limit was reached.*slow down/i);
    assert.equal(idenplane.requests.length - start, 1);
  });
});
