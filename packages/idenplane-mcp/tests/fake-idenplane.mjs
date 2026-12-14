/**
 * A stand-in for the Idenplane admin API, for the tests that need no real
 * server: it answers `GET /admin/auth/permissions` (who am I, in
 * permissions) as told, records every request, and answers other routes as
 * directed by the test (404 by default).
 */

import { createServer } from 'node:http';

/** Every permission a full-access key reports. */
export const ALL_PERMISSIONS = [
  'realms', 'users', 'groups', 'roles', 'clients', 'sessions', 'events',
  'identity-providers', 'authentication', 'authorization', 'organizations',
  'impersonation', 'system', 'admin-accounts', 'api-keys',
].flatMap((r) => [`${r}:read`, `${r}:write`]);

/**
 * @param {{ status?: number, permissions?: string[], name?: string, allRealms?: boolean, respond?: Function }} [answer]
 *   What `/admin/auth/permissions` returns (default: 200 with every permission),
 *   and an optional responder for the other routes.
 */
export async function startFakeIdenplane(answer = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = { method: req.method, url: req.url, key: req.headers['x-admin-api-key'] };
    if (chunks.length) request.body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(request);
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
    const reply = answer.respond?.(request);
    if (reply) {
      res.statusCode = reply.status ?? 200;
      for (const [name, value] of Object.entries(reply.headers ?? {})) res.setHeader(name, value);
      res.end(JSON.stringify(reply.body));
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
