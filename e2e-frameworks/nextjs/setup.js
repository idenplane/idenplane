import { adminFetch, IDENPLANE_URL } from '../../packages/idenplane-js/integration/live-server.ts';

export const realm = process.env.NEXT_PUBLIC_IDENPLANE_REALM;
export const clientId = process.env.NEXT_PUBLIC_IDENPLANE_CLIENT_ID;
export const redirectUri = process.env.NEXT_PUBLIC_IDENPLANE_REDIRECT_URI;
export const issuer = `${IDENPLANE_URL}/realms/${realm}`;
export const username = `user-${realm}`;
export const email = `${username}@example.test`;
export const password = 'Nextjs-test-42!';

const admin = `/admin/realms/${realm}`;

function create(path, data) {
  return adminFetch(path, {
    method: 'POST',
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(30_000),
  });
}

export function userSessions(userId) {
  return adminFetch(`${admin}/users/${userId}/sessions`, { signal: AbortSignal.timeout(10_000) });
}

async function deleteRealm() {
  await adminFetch(admin, { method: 'DELETE', signal: AbortSignal.timeout(30_000) });
}

export default async function setup() {
  // Match the quickstart's new URL(redirectUri).origin exactly, without '/'.
  const origin = new URL(redirectUri).origin;
  await create('/admin/realms', { name: realm, enabled: true });
  try {
    await create(`${admin}/clients`, {
      clientId,
      clientType: 'PUBLIC',
      enabled: true,
      grantTypes: ['authorization_code', 'refresh_token'],
      redirectUris: [redirectUri],
      postLogoutRedirectUris: [origin],
      webOrigins: [origin],
    });
    const { id } = await create(`${admin}/users`, {
      username, email, password,
      firstName: 'Next',
      lastName: 'Visitor',
      enabled: true,
      emailVerified: true,
      temporary: false,
    });
    if (!id) throw new Error('Idenplane returned no user ID');
    process.env.NEXTJS_TEST_USER_ID = id;
    return deleteRealm;
  } catch (error) {
    // Playwright only registers the returned teardown after setup succeeds.
    try {
      await deleteRealm();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], `Setup and cleanup failed for ${realm}`);
    }
    throw error;
  }
}
