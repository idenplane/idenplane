import { appOrigin, clientId, postLogoutRedirectUri, redirectUri } from '../src/registration';

const server = process.env.IDENPLANE_URL?.replace(/\/+$/, '');
const realm = process.env.VITE_IDENPLANE_REALM;
const realmPath = `/admin/realms/${realm}`;
export const issuer = `${server}/realms/${realm}`;

async function admin(method: string, path: string, body?: object) {
  const token = process.env.IDENPLANE_ADMIN_TOKEN;
  if (!server || !realm || !token) throw new Error('Run bash e2e-frameworks/vue/ci.sh');

  const response = await fetch(server + path, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    headers: { 'x-admin-api-key': token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`${method} ${path} returned ${response.status} ${await response.text()}`);
  }
  return response;
}

export async function sessionTypes(userId: string) {
  const response = await admin('GET', `${realmPath}/users/${userId}/sessions`);
  const sessions: { type: string }[] = await response.json();
  return sessions.map((session) => session.type).sort();
}

export default async function setup() {
  const teardown = async () => {
    await admin('DELETE', realmPath);
  };

  await admin('POST', '/admin/realms', { name: realm });
  try {
    await admin('POST', `${realmPath}/clients`, {
      clientId,
      clientType: 'PUBLIC',
      grantTypes: ['authorization_code', 'refresh_token'],
      redirectUris: [redirectUri],
      postLogoutRedirectUris: [postLogoutRedirectUri],
      webOrigins: [appOrigin],
    });
    const username = `user-${realm}`;
    const password = `Vue-42!${crypto.randomUUID()}`;
    const response = await admin('POST', `${realmPath}/users`, {
      username,
      password,
      temporary: false,
      enabled: true,
      email: `${username}@example.test`,
      emailVerified: true,
    });
    const { id } = await response.json();
    if (typeof id !== 'string' || !id) throw new Error('User creation returned no ID');
    process.env.VUE_TEST_USER = JSON.stringify({ id, username, password });
    return teardown;
  } catch (error) {
    // Playwright only registers the returned teardown after setup succeeds.
    await teardown();
    throw error;
  }
}
