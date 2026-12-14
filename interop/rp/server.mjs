import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { apps, discover, issuer } from '../apps.mjs';

const app = apps[process.argv[2]];
const clientSecret = process.env.INTEROP_CLIENT_SECRET;
const metadata = await discover();
const pending = new Map();
const random = () => randomBytes(32).toString('base64url');
const json = (encoded) => JSON.parse(Buffer.from(encoded, 'base64url').toString());
const cookie = 'interop_rp_state';
const cookieFlags = 'Path=/callback; HttpOnly; SameSite=Lax';

async function readJson(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error(`${new URL(url).pathname} returned HTTP ${response.status}`);
  return response.json();
}

function claims(token, keys) {
  const [header, payload, signature, ...extra] = token.split('.');
  const { alg, kid } = json(header);
  const key = keys.find((entry) => entry.kid === kid && entry.kty === 'RSA');
  if (alg !== 'RS256' || !key || !signature || extra.length ||
      !verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), createPublicKey({ key, format: 'jwk' }),
        Buffer.from(signature, 'base64url'))) {
    throw new Error('Token signature is invalid');
  }
  const result = json(payload);
  if (result.iss !== issuer || typeof result.exp !== 'number' || result.exp <= Date.now() / 1000) {
    throw new Error('Token issuer or expiry is invalid');
  }
  return result;
}

const escapeHtml = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

createServer(async (request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  try {
    const url = new URL(request.url, app.origin);
    if (url.pathname === '/') {
      return response.end('<h1>Interop relying party</h1><a href="/login">Sign in</a>');
    }
    if (url.pathname === '/login') {
      const state = random();
      const nonce = random();
      const verifier = random();
      const now = Date.now();
      for (const [key, attempt] of pending) {
        if (attempt.expires <= now) pending.delete(key);
      }
      pending.set(state, { nonce, verifier, expires: now + 300_000 });
      const authorization = new URL(metadata.authorization_endpoint);
      authorization.search = new URLSearchParams({
        response_type: 'code',
        client_id: app.name,
        redirect_uri: app.callback,
        scope: 'openid profile email roles',
        state,
        nonce,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
      }).toString();
      return response.writeHead(302, {
        Location: authorization.href,
        'Set-Cookie': `${cookie}=${state}; ${cookieFlags}; Max-Age=300`,
      }).end();
    }
    if (url.pathname !== '/callback') return response.writeHead(404).end();

    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const browserState = request.headers.cookie?.split(/;\s*/).find((part) => part.startsWith(`${cookie}=`));
    const attempt = pending.get(state);
    if (!code || browserState !== `${cookie}=${state}` || !attempt || attempt.expires <= Date.now()) {
      throw new Error('The callback does not match the browser’s login request');
    }
    pending.delete(state);
    response.setHeader('Set-Cookie', `${cookie}=; ${cookieFlags}; Max-Age=0`);
    const { id_token: idToken, access_token: accessToken } = await readJson(metadata.token_endpoint, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: app.name,
        client_secret: clientSecret,
        redirect_uri: app.callback,
        code_verifier: attempt.verifier,
        code,
      }),
    });
    const { keys } = await readJson(metadata.jwks_uri);
    const id = claims(idToken, keys);
    const access = claims(accessToken, keys);
    if (id.aud !== app.name || id.nonce !== attempt.nonce || access.azp !== app.name || access.sub !== id.sub) {
      throw new Error('Token audience, nonce or signed-in identity does not match the request');
    }
    response.end(`<h1>Signed in</h1><h2>ID token claims</h2><pre id="id-token-claims">${escapeHtml(JSON.stringify(id, null, 2))}</pre>
      <h2>Realm roles from the access token</h2><pre id="realm-roles">${escapeHtml(JSON.stringify(access.realm_access?.roles ?? []))}</pre>`);
  } catch (error) {
    console.error(error.message);
    response.writeHead(400).end(`<h1>Sign-in failed</h1><p>${escapeHtml(error.message)}</p>`);
  }
}).listen(Number(new URL(app.origin).port), '127.0.0.1');
