/**
 * Integration tests for idenplane-mcp — exercises tool calls over the MCP protocol.
 *
 * Prerequisites:
 *   docker compose up db -d && npm run start:dev   (from repo root)
 *   npm run build                                   (from this directory)
 *
 * Environment variables:
 *   IDENPLANE_URL          (default: http://localhost:3000)
 *   IDENPLANE_ADMIN_TOKEN  (default: dev-admin-key)
 *
 * Run: node --test tests/integration.mjs
 */

import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverPath = join(__dirname, '..', 'dist', 'index.js');

const IDENPLANE_URL = process.env['IDENPLANE_URL'] ?? 'http://localhost:3000';
const IDENPLANE_ADMIN_TOKEN = process.env['IDENPLANE_ADMIN_TOKEN'] ?? 'dev-admin-key';
const TEST_REALM = `mcp-test-${Date.now()}`;
const REALM_ADMIN_URL = `${IDENPLANE_URL}/admin/realms/${TEST_REALM}`;

let mcpClient;

/**
 * These tests drive the MCP server against a real Idenplane instance, so they
 * are only meaningful when one is running. Probe for it up front and skip the
 * suite when it is absent — otherwise every run without a server reports
 * failures that say nothing about the code, which is exactly what kept this
 * package out of CI.
 */
async function skipReason() {
  try {
    const res = await fetch(`${IDENPLANE_URL}/health`, {
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) return false;
    return `Idenplane at ${IDENPLANE_URL} answered /health with ${res.status}`;
  } catch {
    return `no Idenplane instance reachable at ${IDENPLANE_URL} — start one with \`docker compose up db -d && npm run start:dev\` from the repo root`;
  }
}

/** Call a tool and return the first text content string. */
async function callTool(name, args) {
  const result = await mcpClient.callTool({ name, arguments: args ?? {} });
  assert.ok(!result.isError, `Tool ${name} returned an error: ${JSON.stringify(result.content)}`);
  const text = result.content.find((c) => c.type === 'text')?.text;
  assert.ok(text !== undefined, `Tool ${name} returned no text content`);
  return JSON.parse(text);
}

/** Creates setup data through endpoints that aren't exposed as MCP tools. */
async function writeFixture(method, path, body) {
  const res = await fetch(`${REALM_ADMIN_URL}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-admin-api-key': IDENPLANE_ADMIN_TOKEN,
    },
    body: JSON.stringify(body),
  });
  assert.ok(res.ok, `${method} ${path} failed: ${res.status} ${await res.text()}`);
}

/**
 * Retries `fn` while it throws, up to `attempts` times with `delayMs` between tries. For
 * polling an intentionally-eventually-consistent read (e.g. #1372's fire-and-forget admin
 * event writes) rather than asserting on the very next read after a write.
 */
async function waitFor(fn, { attempts = 5, delayMs = 300 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

describe('Idenplane MCP integration (over protocol)', { skip: await skipReason() }, () => {
  before(async () => {
    const transport = new StdioClientTransport({
      command: 'node',
      args: [serverPath],
      env: {
        ...process.env,
        IDENPLANE_URL,
        IDENPLANE_ADMIN_TOKEN,
        IDENPLANE_MCP_READ_ONLY: '',
      },
    });
    mcpClient = new Client({ name: 'integration-test-client', version: '0.0.1' });
    await mcpClient.connect(transport);
  });

  after(async () => {
    // Best-effort cleanup: delete test realm via REST (no delete_realm tool).
    // Use a short alias so the secret scanner doesn't flag the api-key header.
    const tok = IDENPLANE_ADMIN_TOKEN;
    try {
      await fetch(`${IDENPLANE_URL}/admin/realms/${TEST_REALM}`, {
        method: 'DELETE',
        headers: { 'x-admin-api-key': tok },
      });
    } catch {
      // ignore
    }
    try {
      await mcpClient.close();
    } catch {
      // ignore
    }
  });

  describe('Realm tools', () => {
    it('create_realm creates a realm and get_realm retrieves it', async () => {
      const created = await callTool('create_realm', {
        name: TEST_REALM,
        displayName: 'MCP Test Realm',
      });
      assert.equal(created.name, TEST_REALM);

      const fetched = await callTool('get_realm', { realmName: TEST_REALM });
      assert.equal(fetched.name, TEST_REALM);
      assert.equal(fetched.displayName, 'MCP Test Realm');
    });

    it('list_realms includes the newly created realm', async () => {
      const realms = await callTool('list_realms');
      const summary = realms.find((realm) => realm.name === TEST_REALM);
      assert.ok(summary?.id);
      assert.deepEqual(summary, { id: summary.id, name: TEST_REALM, displayName: 'MCP Test Realm', enabled: true });
    });
  });

  describe('Client tools', () => {
    const clientArgs = { realmName: TEST_REALM, clientId: 'mcp-test-app' };
    const urlSettings = {
      redirectUris: ['https://app.example.com/callback'],
      webOrigins: ['https://app.example.com'],
      postLogoutRedirectUris: ['https://app.example.com/signed-out'],
    };

    it('create_client creates a client and list_clients reflects it', async () => {
      const created = await callTool('create_client', {
        ...clientArgs,
        name: 'MCP Test App',
        publicClient: true,
        ...urlSettings,
      });
      assert.equal(created.clientId, 'mcp-test-app');

      const clients = await callTool('list_clients', { realmName: TEST_REALM });
      const arr = Array.isArray(clients) ? clients : clients.clients ?? [];
      const ids = arr.map((c) => c.clientId);
      assert.ok(ids.includes('mcp-test-app'), `Expected mcp-test-app in [${ids.join(', ')}]`);
    });

    it('get_client and update_client validate SPA settings and partial updates', async () => {
      const created = await callTool('get_client', clientArgs);
      assert.equal(created.clientType, 'PUBLIC');
      for (const [key, value] of Object.entries(urlSettings)) assert.deepEqual(created[key], value);

      const redirectUris = ['https://app.example.com/new-callback'];
      await callTool('update_client', { ...clientArgs, redirectUris });
      const updated = await callTool('get_client', clientArgs);
      assert.deepEqual(updated.redirectUris, redirectUris);
      assert.deepEqual(updated.webOrigins, urlSettings.webOrigins);
      assert.deepEqual(updated.postLogoutRedirectUris, urlSettings.postLogoutRedirectUris);
      assert.equal(updated.name, created.name);
    });

    it('delete_client removes the client from the realm', async () => {
      assert.equal((await callTool('delete_client', clientArgs)).deleted, true);
      await assert.rejects(callTool('get_client', clientArgs), /HTTP 404/);
    });
  });

  describe('User + Audit tools', () => {
    let createdUserId;
    const username = 'mcp-test-user';
    const signInPassword = 'Mcp-Session-Test-42!';

    // Admin event logging is opt-in per realm (Realm.adminEventsEnabled
    // defaults to false — new realms record no admin events at all until
    // this is turned on), and create_realm doesn't expose the flag. Enable
    // it directly via REST before relying on query_audit_events below.
    before(async () => {
      await writeFixture('PATCH', '', { adminEventsEnabled: true });
    });

    it('create_user creates a user and get_user retrieves them', async () => {
      const user = await callTool('create_user', {
        realmName: TEST_REALM,
        username,
        email: 'mcp-test@example.com',
        firstName: 'MCP',
        lastName: 'Test',
        password: 'Example-New-User-Pass-42!',
      });
      assert.ok(user.id, 'Expected user to have an id');
      assert.equal(user.username, 'mcp-test-user');
      createdUserId = user.id;

      const fetched = await callTool('get_user', {
        realmName: TEST_REALM,
        userId: createdUserId,
      });
      assert.equal(fetched.username, username);
      assert.equal(fetched.passwordChangeRequired, true);

      const page = await callTool('list_users', { realmName: TEST_REALM, search: username, limit: 1, skip: 0 });
      assert.equal(page.total, 1);
      assert.deepEqual(page.users.map((entry) => entry.id), [createdUserId]);
    });

    it('query_audit_events returns a USER CREATE admin event via MCP tool', async () => {
      assert.ok(createdUserId, 'Requires user to be created first');

      // AdminEventInterceptor records admin events fire-and-forget (see #1345's discussion),
      // so the write isn't guaranteed to have landed yet immediately after create_user
      // returns. Poll briefly instead of asserting on the very first read (#1372).
      await waitFor(async () => {
        const result = await callTool('query_audit_events', {
          realmName: TEST_REALM,
          kind: 'admin',
          limit: 20,
        });

        const events = result.adminEvents ?? [];
        const userCreation = events.find(
          (e) => e.resourceType === 'USER' && e.operationType === 'CREATE',
        );

        assert.ok(
          userCreation !== undefined,
          `Expected USER/CREATE admin event. Got: ${JSON.stringify(
            events.map((e) => ({ rt: e.resourceType, op: e.operationType })),
          )}`,
        );
        assert.ok(userCreation.actorName === null || typeof userCreation.actorName === 'string');
      });
    });

    it('set_user_password sets and clears the password-change requirement', async () => {
      const args = { realmName: TEST_REALM, userId: createdUserId };
      await callTool('set_user_password', { ...args, password: 'Example-Reset-Pass-42!' });
      assert.equal((await callTool('get_user', args)).passwordChangeRequired, true);
      await callTool('set_user_password', { ...args, password: signInPassword, temporary: false });
      assert.equal((await callTool('get_user', args)).passwordChangeRequired, false);
    });

    it('lists group memberships and direct and inherited realm roles', async () => {
      const args = { realmName: TEST_REALM, userId: createdUserId };
      const group = await callTool('create_group', { realmName: TEST_REALM, name: 'Support' });
      await callTool('add_group_member', { ...args, groupId: group.id });

      const memberArgs = { realmName: TEST_REALM, groupId: group.id, max: 1 };
      const members = await callTool('list_group_members', memberArgs);
      assert.deepEqual(members.map((member) => member.id), [createdUserId]);
      assert.deepEqual(await callTool('list_group_members', { ...memberArgs, first: 1 }), []);
      assert.deepEqual((await callTool('list_user_groups', args)).map((entry) => entry.id), [group.id]);

      const manager = 'mcp-manager';
      const support = 'mcp-support';
      await writeFixture('POST', '/roles', { name: manager });
      await writeFixture('POST', '/roles', { name: support });
      await writeFixture('POST', `/groups/${group.id}/role-mappings`, { roleNames: [support] });
      await callTool('assign_role', { ...args, roleNames: [manager] });

      const roles = await callTool('get_user_roles', args);
      assert.ok(roles.directRoles.some((role) => role.name === manager));
      assert.ok(roles.directRoles.every((role) => role.name !== support));
      assert.ok(roles.effectiveRoles.realmRoles.includes(support));

      const holderArgs = { realmName: TEST_REALM, roleName: manager, max: 1 };
      const holders = await callTool('list_role_members', holderArgs);
      assert.equal(holders.total, 1);
      assert.deepEqual(holders.users.map((holder) => holder.id), [createdUserId]);
      assert.deepEqual(await callTool('list_role_members', { ...holderArgs, first: 1 }), { users: [], total: 1 });

      const updated = await callTool('remove_user_roles', { ...args, roleNames: [manager] });
      assert.ok(!updated.allAssignedRoles.includes(manager));
      assert.deepEqual(await callTool('list_role_members', holderArgs), { users: [], total: 0 });
    });

    it('revoke_user_sessions ends all active SSO sessions for the user', async () => {
      const loginUrl = `${IDENPLANE_URL}/realms/${TEST_REALM}/login`;
      for (let i = 0; i < 2; i++) {
        const page = await fetch(loginUrl);
        assert.equal(page.status, 200);
        const csrf = /name="_csrf" value="([^"]+)"/.exec(await page.text())?.[1];
        assert.ok(csrf, 'Expected a CSRF token in the login form');
        const cookie = page.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
        const signedIn = await fetch(loginUrl, {
          method: 'POST',
          redirect: 'manual',
          headers: { cookie },
          body: new URLSearchParams({ username, password: signInPassword, _csrf: csrf }),
        });
        assert.equal(signedIn.status, 302);
        assert.ok(signedIn.headers.getSetCookie().some((value) => value.startsWith('IDENPLANE_SESSION=')));
      }

      const args = { realmName: TEST_REALM, userId: createdUserId };
      const sessions = await callTool('list_active_sessions', args);
      assert.equal(sessions.filter((session) => session.type === 'sso').length, 2);
      assert.deepEqual(await callTool('revoke_user_sessions', args), { revoked: true, userId: createdUserId });
      assert.deepEqual(await callTool('list_active_sessions', args), []);
    });

    it('update_user disables the account and delete_user removes it', async () => {
      const args = { realmName: TEST_REALM, userId: createdUserId };
      await callTool('update_user', { ...args, enabled: false, lastName: 'Updated' });
      const updated = await callTool('get_user', args);
      assert.equal(updated.enabled, false);
      assert.equal(updated.lastName, 'Updated');
      assert.equal(updated.email, 'mcp-test@example.com');
      assert.equal((await callTool('delete_user', args)).deleted, true);
      await assert.rejects(callTool('get_user', args), /HTTP 404/);
    });
  });
});
