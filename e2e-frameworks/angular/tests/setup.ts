import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect } from '@playwright/test';

export const appOrigin = 'http://localhost:4200';
export const client = {
  url: (process.env['IDENPLANE_URL'] ?? 'http://localhost:3000').replace(/\/+$/, ''),
  clientId: 'angular-app',
  redirectUri: `${appOrigin}/callback`,
  postLogoutRedirectUri: `${appOrigin}/signed-out`,
};

interface TestUser {
  realm: string;
  id: string;
  username: string;
  email: string;
  password: string;
}

export function testUser(): TestUser {
  const data = process.env['ANGULAR_E2E_USER'];
  if (!data) throw new Error('Angular realm setup did not finish');
  return JSON.parse(data);
}

async function admin(method: 'POST' | 'GET' | 'DELETE', path: string, data?: object) {
  const key = process.env['IDENPLANE_ADMIN_TOKEN'];
  if (!key) throw new Error('Set IDENPLANE_ADMIN_TOKEN to the server admin API key');
  const response = await fetch(client.url + path, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    headers: { 'x-admin-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    throw new Error(`${method} ${path} failed (HTTP ${response.status}) ${await response.text()}`);
  }
  return response.status === 204 ? undefined : response.json();
}

export async function sessionTypes({ realm, id }: TestUser) {
  const sessions = await admin('GET', `/admin/realms/${realm}/users/${id}/sessions`) as { type: string }[];
  return sessions.map(session => session.type);
}

export default async function setup() {
  const realm = `angular-${randomUUID()}`;
  const path = `/admin/realms/${realm}`;
  await admin('POST', '/admin/realms', { name: realm });
  const teardown = async () => {
    await admin('DELETE', path);
  };

  try {
    await admin('POST', `${path}/clients`, {
      clientId: client.clientId,
      clientType: 'PUBLIC',
      grantTypes: ['authorization_code', 'refresh_token'],
      redirectUris: [client.redirectUri],
      postLogoutRedirectUris: [client.postLogoutRedirectUri],
      webOrigins: [appOrigin],
    });
    const username = `visitor-${realm}`;
    const email = `${username}@example.test`;
    const password = `Angular-42!${randomUUID()}`;
    const { id } = await admin('POST', `${path}/users`, {
      username,
      email,
      password,
      emailVerified: true,
      temporary: false,
      firstName: 'Angular',
      lastName: 'Visitor',
    }) as { id: string };
    expect(id).toMatch(/\S/);

    // The server reloads its web origins asynchronously after client creation.
    const discovery = `${client.url}/realms/${realm}/.well-known/openid-configuration`;
    await expect.poll(async () => {
      const response = await fetch(discovery, {
        headers: { Origin: appOrigin },
        signal: AbortSignal.timeout(5_000),
        redirect: 'error',
      });
      await response.body?.cancel();
      return response.ok && response.headers.get('access-control-allow-origin');
    }, { message: 'Discovery allows the Angular web origin' }).toBe(appOrigin);

    // Only public client settings go in the static build. Credentials stay in Playwright.
    const configPath = resolve(__dirname, '../dist/angular/browser/config.json');
    await writeFile(configPath, JSON.stringify({ ...client, realm }));
    process.env['ANGULAR_E2E_USER'] = JSON.stringify({ realm, id, username, email, password });
    return teardown;
  } catch (error) {
    // Playwright only registers the returned teardown after successful setup.
    await teardown();
    throw error;
  }
}
