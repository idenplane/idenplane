import { Idenplane } from '../scripts/ci/lib/idenplane.mjs';

export const realm = 'interop';
export const idenplaneOrigin = 'http://idenplane.localhost:3000';
export const issuer = `${idenplaneOrigin}/realms/${realm}`;
export const discoveryUrl = `${issuer}/.well-known/openid-configuration`;
export const adminRealm = `/realms/${realm}`;
export const tokenLifetime = 60;
export const groupName = 'interop-admins';
export const user = {
  username: 'interop-visitor',
  email: 'interop-visitor@example.test',
  firstName: 'Interop',
  lastName: 'Visitor',
  password: 'Interop-dummy-42!',
  emailVerified: true,
};

function application(name, port, callback, signedOut) {
  const origin = `http://${name}.localhost:${port}`;
  return { name, origin, callback: origin + callback, signedOut: origin + signedOut };
}

export const apps = {
  gitea: application('gitea', 3001, '/user/oauth2/Idenplane/callback', '/user/login'),
  grafana: application('grafana', 3002, '/login/generic_oauth', '/login'),
  nextcloud: application('nextcloud', 3003, '/index.php/apps/user_oidc/code', '/index.php/login'),
  'oauth2-proxy': application('oauth2-proxy', 3004, '/oauth2/callback', '/signed-out'),
  spring: application('spring', 3005, '/login/oauth2/code/idenplane', '/signed-out'),
};

export function adminApi(envFile) {
  if (!process.env.ADMIN_API_KEY) process.loadEnvFile(envFile);
  return new Idenplane(idenplaneOrigin, process.env.ADMIN_API_KEY);
}

export async function discover() {
  const response = await fetch(discoveryUrl, { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error(`OIDC discovery returned HTTP ${response.status}`);
  const metadata = await response.json();
  if (metadata.issuer !== issuer) throw new Error(`Unexpected discovery issuer ${metadata.issuer}`);
  return metadata;
}
