/**
 * A stand-in for the Idenplane admin API, for the tests that need no real
 * server: it answers `GET /admin/auth/permissions` (who am I, in
 * permissions) as told, records every request, and answers other routes as
 * directed by the test (404 by default).
 */

import { createServer } from 'node:http';

const OIDC = '/realms/master/protocol/openid-connect';

/** Match the entire RFC 8693 request without recording any credentials. */
function exchange(req, body, oauth) {
  const credentials = `${encodeURIComponent(oauth.clientId)}:${encodeURIComponent(oauth.clientSecret)}`;
  if (req.headers.authorization !== `Basic ${Buffer.from(credentials).toString('base64')}`) {
    return { status: 401 };
  }
  const form = new URLSearchParams(body);
  const grant = oauth.grants.get(form.get('subject_token'));
  if (
    req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/x-www-form-urlencoded') ||
    [...form].length !== 4 || form.get('audience') !== oauth.audience ||
    form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:token-exchange' ||
    form.get('subject_token_type') !== 'urn:ietf:params:oauth:token-type:access_token' || !grant
  ) return { status: 400 };
  if (grant.status) return { status: grant.status, body: { error_description: 'private exchange detail' } };
  grant.issued = true;
  return { status: 200, body: { access_token: grant.token, token_type: 'Bearer' } };
}

/** Every permission a full-access key reports. */
export const ALL_PERMISSIONS = [
  'realms', 'users', 'groups', 'roles', 'clients', 'sessions', 'events',
  'identity-providers', 'authentication', 'authorization', 'organizations',
  'impersonation', 'system', 'admin-accounts', 'api-keys',
].flatMap((r) => [`${r}:read`, `${r}:write`]);

/**
 * @param {{ status?: number, permissions?: string[], name?: string, allRealms?: boolean, respond?: Function, oauth?: object }} [answer]
 *   What `/admin/auth/permissions` returns (default: 200 with every permission),
 *   and an optional responder for the other routes.
 */
export async function startFakeIdenplane(answer = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = { method: req.method, url: req.url, key: req.headers['x-admin-api-key'] };
    requests.push(request);
    res.setHeader('content-type', 'application/json');
    const { oauth } = answer;
    let grant;
    if (oauth) {
      if (req.method === 'GET' && req.url === OIDC + '/certs') {
        res.end(JSON.stringify(oauth.jwks));
        return;
      }
      if (req.url === OIDC + '/token') {
        const reply = exchange(req, Buffer.concat(chunks).toString(), oauth);
        res.writeHead(reply.status).end(JSON.stringify(reply.body ?? {}));
        return;
      }
      // Only an exchanged token is accepted, including for the permissions lookup.
      grant = [...oauth.grants.values()].find((g) => g.issued && req.headers.authorization === `Bearer ${g.token}`);
      request.delegated = !!grant && request.key === undefined;
      if (!request.delegated) {
        res.writeHead(401).end('{}');
        return;
      }
      request.grantId = grant.id;
    }
    if (chunks.length) request.body = JSON.parse(Buffer.concat(chunks).toString());
    if (req.method === 'GET' && req.url === '/admin/auth/permissions') {
      const status = grant?.permissionsStatus ?? answer.status ?? 200;
      res.statusCode = status;
      res.end(
        JSON.stringify(
          status === 200
            ? {
                kind: grant ? 'user' : 'api-key',
                scoped: !grant,
                apiKey: grant ? null : { id: 'k1', name: answer.name ?? 'test-key', expiresAt: null, allowedIps: [] },
                permissions: grant?.permissions ?? answer.permissions ?? ALL_PERMISSIONS,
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
