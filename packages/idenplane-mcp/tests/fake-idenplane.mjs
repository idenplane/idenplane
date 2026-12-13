/**
 * A stand-in for the Idenplane admin API, for the tests that need no real
 * server: it answers `GET /admin/auth/permissions` (who am I, in
 * permissions) as told, records every request, and answers 404 to the rest.
 */

import { createServer } from 'node:http';

/** Every permission a full-access key reports. */
export const ALL_PERMISSIONS = [
  'realms', 'users', 'groups', 'roles', 'clients', 'sessions', 'events',
  'identity-providers', 'authentication', 'authorization', 'organizations',
  'impersonation', 'system', 'admin-accounts', 'api-keys',
].flatMap((r) => [`${r}:read`, `${r}:write`]);

/**
 * @param {{ status?: number, permissions?: string[], name?: string, allRealms?: boolean }} [answer]
 *   What `/admin/auth/permissions` returns (default: 200 with every permission).
 * @returns {Promise<{ url: string, requests: { method: string, url: string, key: string | undefined }[], close: () => Promise<void> }>}
 */
export async function startFakeIdenplane(answer = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, key: req.headers['x-admin-api-key'] });
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && req.url === '/admin/auth/permissions') {
      const status = answer.status ?? 200;
      res.statusCode = status;
      res.end(
        JSON.stringify(
          status === 200
            ? {
                kind: 'api-key',
                scoped: true,
                apiKey: { id: 'k1', name: answer.name ?? 'test-key', expiresAt: null, allowedIps: [] },
                permissions: answer.permissions ?? ALL_PERMISSIONS,
                allRealms: answer.allRealms ?? true,
                realms: [],
              }
            : { statusCode: status, message: 'refused' },
        ),
      );
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ statusCode: 404, message: 'Not found' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
