/**
 * Smoke test: spawns the MCP server and verifies all 21 tools are listed.
 * Does NOT require a running Idenplane instance: a stand-in answers the
 * permissions lookup the server makes at startup with a full-access key.
 * tools/list does not invoke handlers, so no other call is made.
 *
 * Run: node tests/smoke.mjs
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { startFakeIdenplane } from './fake-idenplane.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverPath = join(__dirname, '..', 'dist', 'index.js');

const EXPECTED_TOOLS = [
  'list_realms',
  'get_realm',
  'create_realm',
  'list_clients',
  'create_client',
  'list_users',
  'get_user',
  'create_user',
  'set_user_roles',
  'list_roles',
  'assign_role',
  'list_groups',
  'get_group',
  'create_group',
  'update_group',
  'delete_group',
  'add_group_member',
  'remove_group_member',
  'list_active_sessions',
  'revoke_session',
  'query_audit_events',
];

describe('MCP server smoke test', () => {
  it('lists all 21 expected tools without a live Idenplane instance', async () => {
    const idenplane = await startFakeIdenplane();
    const transport = new StdioClientTransport({
      command: 'node',
      args: [serverPath],
      env: {
        ...process.env,
        IDENPLANE_URL: idenplane.url,
        IDENPLANE_ADMIN_TOKEN: 'dummy',
      },
    });

    const client = new Client({ name: 'smoke-test-client', version: '0.0.1' });
    await client.connect(transport);

    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      const expected = [...EXPECTED_TOOLS].sort();

      assert.deepEqual(
        names,
        expected,
        `Expected tools: ${expected.join(', ')}\nGot: ${names.join(', ')}`,
      );
    } finally {
      await client.close();
      await idenplane.close();
    }
  });
});
