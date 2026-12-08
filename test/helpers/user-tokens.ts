import { createHash, randomBytes } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { Browser, csrfFrom, useThemeViews } from './browser';

/**
 * A user's tokens, the way an application gets them since 1.0 removed the
 * password grant: the authorization code grant with PKCE, signing in on the
 * hosted login page. For suites that only need a user's tokens (claims,
 * sessions, refresh, introspection...), not the login page itself.
 */
export interface UserTokenOptions {
  realm: string;
  username?: string;
  password?: string;
  clientId?: string;
  /** `null` for a public client (no client authentication). */
  clientSecret?: string | null;
  redirectUri?: string;
  /**
   * The scope to ask for. Left out by default, as a password grant request
   * without one was: the client's default scopes, and every claim.
   */
  scope?: string;
  /** Extra authorization request parameters (e.g. `acr_values`). */
  params?: Record<string, string>;
  /** Reuse a browser (its SSO session, cookies). */
  browser?: Browser;
}

export const TEST_PASSWORD = 'TestPassword123!';
export const TEST_REDIRECT_URI = 'http://localhost:3000/callback';

const viewsReady = new WeakSet<object>();

/** The hosted pages need a view engine, which the test app has not. */
export function ensureThemeViews(app: INestApplication): void {
  if (viewsReady.has(app)) return;
  useThemeViews(app as INestApplication<App>);
  viewsReady.add(app);
}

/** The hidden fields of a hosted form, decoded as a browser would. */
function hiddenFields(html: string): Record<string, string> {
  const form: Record<string, string> = {};
  for (const m of html.matchAll(
    /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
  )) {
    form[m[1]] = m[2]
      .replaceAll('&quot;', '"')
      .replaceAll('&#x3D;', '=')
      .replaceAll('&#x27;', "'")
      .replaceAll('&amp;', '&');
  }
  return form;
}

/**
 * Signs the user in through `/auth` and the login page and returns the
 * authorization response's `Location` (with the code), and the PKCE
 * verifier to redeem it with. Throws with the page when the sign-in stops
 * anywhere else (wrong password, a second factor, a required action...).
 */
export async function authorizeAsUser(
  app: INestApplication,
  opts: UserTokenOptions,
): Promise<{ location: string; codeVerifier: string; browser: Browser }> {
  ensureThemeViews(app);
  const browser = opts.browser ?? new Browser(app as INestApplication<App>);
  const redirectUri = opts.redirectUri ?? TEST_REDIRECT_URI;
  const codeVerifier = randomBytes(32).toString('base64url');
  const qs = new URLSearchParams({
    client_id: opts.clientId ?? 'test-client',
    redirect_uri: redirectUri,
    response_type: 'code',
    ...(opts.scope !== undefined ? { scope: opts.scope } : {}),
    state: randomBytes(8).toString('hex'),
    nonce: randomBytes(8).toString('hex'),
    code_challenge: createHash('sha256')
      .update(codeVerifier)
      .digest('base64url'),
    code_challenge_method: 'S256',
    ...opts.params,
  });
  let res = await browser.get(
    `/realms/${opts.realm}/protocol/openid-connect/auth?${qs.toString()}`,
  );
  let posted = false;
  for (let hop = 0; hop < 10; hop++) {
    const location = res.headers['location'] as string | undefined;
    if (location?.startsWith(redirectUri)) {
      const url = new URL(location);
      if (!url.searchParams.get('code')) {
        throw new Error(`authorization error: ${location}`);
      }
      return { location, codeVerifier, browser };
    }
    if (res.status === 302 && location) {
      res = await browser.get(location);
      continue;
    }
    if (res.status === 200 && !posted && /id="login-form"/.test(res.text)) {
      posted = true;
      res = await browser.post(`/realms/${opts.realm}/login`, {
        ...hiddenFields(res.text),
        username: opts.username ?? 'testuser',
        password: opts.password ?? TEST_PASSWORD,
        _csrf: csrfFrom(res.text),
      });
      continue;
    }
    break;
  }
  throw new Error(
    `sign-in did not reach ${redirectUri} (status ${res.status}): ${res.text?.slice(0, 600)}`,
  );
}

/**
 * The token response for the user: {@link authorizeAsUser}, then the code
 * redeemed at the token endpoint. Returns the supertest response, status
 * unchecked.
 */
export async function userTokenResponse(
  app: INestApplication,
  opts: UserTokenOptions,
): Promise<request.Response> {
  const { location, codeVerifier } = await authorizeAsUser(app, opts);
  const code = new URL(location).searchParams.get('code') as string;
  const clientSecret =
    opts.clientSecret === undefined ? 'test-client-secret' : opts.clientSecret;
  return request(app.getHttpServer())
    .post(`/realms/${opts.realm}/protocol/openid-connect/token`)
    .type('form')
    .send({
      grant_type: 'authorization_code',
      code,
      redirect_uri: opts.redirectUri ?? TEST_REDIRECT_URI,
      code_verifier: codeVerifier,
      client_id: opts.clientId ?? 'test-client',
      ...(clientSecret !== null ? { client_secret: clientSecret } : {}),
    });
}

export interface UserTokens {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  token_type: string;
  expires_in: number;
  scope?: string;
  [key: string]: unknown;
}

/** {@link userTokenResponse}, expecting 200, as the token body. */
export async function userTokens(
  app: INestApplication,
  opts: UserTokenOptions,
): Promise<UserTokens> {
  const res = await userTokenResponse(app, opts);
  if (res.status !== 200) {
    throw new Error(
      `token endpoint answered ${res.status}: ${JSON.stringify(res.body)}`,
    );
  }
  return res.body as UserTokens;
}
