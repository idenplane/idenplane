/**
 * Tool filtering: the server offers only the tools the admin key's own
 * permissions allow, as GET /admin/auth/permissions reports them, and only
 * the read tools with IDENPLANE_MCP_READ_ONLY=true. Uses a stand-in for the
 * admin API (no running Idenplane needed).
 *
 * Run: node --test tests/tool-filter.mjs
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ALL_PERMISSIONS, startFakeIdenplane } from './fake-idenplane.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverPath = join(__dirname, '..', 'dist', 'index.js');

const READ_TOOLS = [
  'get_client',
  'get_group',
  'get_realm',
  'get_user',
  'get_user_roles',
  'list_active_sessions',
  'list_clients',
  'list_group_members',
  'list_groups',
  'list_realms',
  'list_role_members',
  'list_roles',
  'list_user_groups',
  'list_users',
  'query_audit_events',
];

/** The read-only preset of the admin console (every realm-data read). */
const READ_ONLY_PRESET = [
  'realms', 'users', 'groups', 'roles', 'clients', 'sessions', 'events',
  'identity-providers', 'authentication', 'authorization', 'organizations',
].map((r) => `${r}:read`);

/** Starts the MCP server against a stand-in and returns its tool names. */
async function toolsFor(answer, env = {}) {
  const idenplane = await startFakeIdenplane(answer);
  const client = new Client({ name: 'tool-filter-test', version: '0.0.1' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: 'node',
        args: [serverPath],
        env: {
          ...process.env,
          IDENPLANE_URL: idenplane.url,
          IDENPLANE_ADMIN_TOKEN: 'dummy',
          IDENPLANE_MCP_READ_ONLY: '',
          ...env,
        },
        stderr: 'pipe',
      }),
    );
    const { tools } = await client.listTools();
    return { names: tools.map((t) => t.name).sort(), requests: idenplane.requests };
  } finally {
    await client.close().catch(() => {});
    await idenplane.close();
  }
}

describe('MCP tool filtering by the key permissions', () => {
  it('offers every tool to a full-access key, asking with the configured key', async () => {
    const { names, requests } = await toolsFor({ permissions: ALL_PERMISSIONS });
    assert.equal(names.length, 33);
    assert.deepEqual(requests[0], {
      method: 'GET',
      url: '/admin/auth/permissions',
      key: 'dummy',
    });
  });

  it('offers only the read tools to a key with the read-only preset', async () => {
    const { names } = await toolsFor({ permissions: READ_ONLY_PRESET });
    assert.deepEqual(names, READ_TOOLS);
  });

  it('offers only the read tools with IDENPLANE_MCP_READ_ONLY, whatever the key holds', async () => {
    const { names } = await toolsFor(
      { permissions: ALL_PERMISSIONS },
      { IDENPLANE_MCP_READ_ONLY: 'true' },
    );
    assert.deepEqual(names, READ_TOOLS);
  });

  it('offers the tools of each permission held, a write including its read', async () => {
    const { names } = await toolsFor({ permissions: ['users:write'] });
    assert.deepEqual(names, [
      'add_group_member',
      'assign_role',
      'create_user',
      'delete_user',
      'get_user',
      'get_user_roles',
      'list_realms',
      'list_user_groups',
      'list_users',
      'remove_group_member',
      'remove_user_roles',
      'set_user_password',
      'set_user_roles',
      'update_user',
    ]);
  });

  for (const [permission, extraTools] of [
    ['users:read', ['get_user', 'get_user_roles', 'list_user_groups', 'list_users']],
    ['groups:read', ['get_group', 'list_group_members', 'list_groups']],
    ['roles:read', ['list_role_members', 'list_roles']],
    ['sessions:write', ['list_active_sessions', 'revoke_session', 'revoke_user_sessions']],
    ['clients:read', ['get_client', 'list_clients']],
    ['clients:write', ['create_client', 'delete_client', 'get_client', 'list_clients', 'update_client']],
  ]) {
    it(`offers only the tools permitted by ${permission}`, async () => {
      const { names } = await toolsFor({ permissions: [permission] });
      assert.deepEqual(names, ['list_realms', ...extraTools].sort());
    });
  }

  it('offers only the realm list to a key with no matching permission', async () => {
    const { names } = await toolsFor({ permissions: ['system:read'] });
    assert.deepEqual(names, ['list_realms']);
  });

  it('does not offer realm creation to a key restricted to specific realms', async () => {
    const { names } = await toolsFor({ permissions: ['realms:write'], allRealms: false });
    assert.deepEqual(names, ['get_realm', 'list_realms']);
  });

  it('offers every tool against a server that predates scoped keys (404)', async () => {
    const { names } = await toolsFor({ status: 404 });
    assert.equal(names.length, 33);
  });

  it('does not start when the key is refused', async () => {
    await assert.rejects(toolsFor({ status: 401 }));
  });
});
