/** Run with npm run test:integration against the same server as verify-token.integration.test.ts. */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { IdenplaneClient, parseJwt, type IdenplaneConfig, type TokenResponse } from '../src/index.js';
import { DiscoveryClient } from '../src/discovery.js';
import { InvalidTokenTypeError, verifyToken } from '../src/server.js';
import { HostedLogin, openTab } from './hosted-login.js';
import { adminFetch, IDENPLANE_URL, skipReason } from './live-server.js';

const REDIRECT = 'https://app.example.test/callback';
const OTHER_REDIRECT = 'https://app.example.test/other';
const SIGNED_OUT = 'https://app.example.test/signed-out';
const SCOPES = ['openid', 'profile', 'email', 'roles'];
const LIFETIME = 120;

function create(path: string, body: object) {
  return adminFetch(path, { method: 'POST', body: JSON.stringify(body) });
}

async function createRealm() {
  const realm = 'js-signin-' + crypto.randomUUID();
  const admin = '/admin/realms/' + realm;
  await create('/admin/realms', { name: realm, accessTokenLifespan: LIFETIME });
  onTestFinished(async () => {
    await adminFetch(admin, { method: 'DELETE' });
  });
  const issuer = IDENPLANE_URL + '/realms/' + realm;
  return { realm, admin, issuer, protocol: issuer + '/protocol/openid-connect' };
}

function callbackClient(config: IdenplaneConfig) {
  const errors: string[] = [];
  const logins: TokenResponse[] = [];
  const client = new IdenplaneClient({
    ...config,
    onError: (error) => errors.push(error.message),
    onLogin: (tokens) => logins.push(tokens),
  });
  return { client, errors, logins };
}

async function authorize(options: {
  storage?: IdenplaneConfig['storage'];
  roles?: boolean;
  changeRequest?: (params: URLSearchParams) => void;
} = {}) {
  const { realm, admin, issuer, protocol } = await createRealm();
  const clientId = 'app-' + realm;
  await create(admin + '/clients', {
    clientId,
    clientType: 'PUBLIC',
    grantTypes: ['authorization_code', 'refresh_token'],
    redirectUris: [REDIRECT, OTHER_REDIRECT],
    postLogoutRedirectUris: [SIGNED_OUT],
  });
  const username = 'user-' + realm;
  const password = 'Test-42!' + crypto.randomUUID();
  const email = username + '@example.com';
  const { id } = await create(admin + '/users', {
    username,
    password,
    email,
    emailVerified: true,
    firstName: 'Zoë',
    lastName: 'Rivera',
  });
  expect(id).toEqual(expect.stringMatching(/\S/));
  if (options.roles) {
    await create(admin + '/roles', { name: 'reader' });
    await create(admin + '/clients/' + clientId + '/roles', { name: 'publish' });
    const mapping = admin + '/users/' + id + '/role-mappings/';
    await create(mapping + 'realm', { roleNames: ['reader'] });
    await create(mapping + 'clients/' + clientId, { roleNames: ['publish'] });
  }

  const tab = openTab(REDIRECT);
  const config: IdenplaneConfig = {
    url: IDENPLANE_URL,
    realm,
    clientId,
    redirectUri: REDIRECT,
    postLogoutRedirectUri: SIGNED_OUT,
    scopes: [...SCOPES],
    autoRefresh: false,
    storage: options.storage,
  };
  const start = new IdenplaneClient(config);
  expect(await start.init()).toBe(false);
  await start.login({ extraParams: { response_mode: 'query' } });
  const url = new URL(window.location.href);
  expect(url.origin + url.pathname).toBe(protocol + '/auth');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: 'code',
    response_mode: 'query',
    scope: SCOPES.join(' '),
    state: expect.stringMatching(/^[\w-]+$/),
    code_challenge_method: 'S256',
    code_challenge: expect.stringMatching(/^[\w-]{43}$/),
  });
  expect(url.searchParams.has('code_verifier')).toBe(false);
  expect(tab.size).toBeGreaterThan(0);

  const nonce = url.searchParams.get('nonce');
  options.changeRequest?.(url.searchParams);
  const hosted = new HostedLogin(issuer);
  const callback = await hosted.signIn(url, username, password);
  window.location.href = callback.href;
  // Reload the application. Only the tab's SDK-written transaction survives navigation.
  const app = callbackClient(config);
  expect(await app.client.init()).toBe(false);
  const profile = {
    sub: id,
    preferred_username: username,
    email,
    email_verified: true,
    given_name: 'Zoë',
    family_name: 'Rivera',
    name: 'Zoë Rivera',
    updated_at: expect.any(Number),
  };
  return { ...app, config, profile, issuer, protocol, tab, hosted, nonce, callback };
}

type SessionTokens = Required<TokenResponse> & { session_state: string };

function checkTokens(client: IdenplaneClient, tokens: TokenResponse): asserts tokens is SessionTokens {
  expect(tokens.token_type).toBe('Bearer');
  expect(tokens.expires_in).toBe(LIFETIME);
  expect(tokens.scope?.split(' ').sort()).toEqual([...SCOPES].sort());
  for (const key of ['refresh_token', 'id_token', 'access_token'] as const) {
    expect(tokens[key], key).toEqual(expect.stringMatching(/\S/));
  }
  expect(client.isAuthenticated()).toBe(true);
  expect(client.getAccessToken()).toBe(tokens.access_token);
  const access = client.getTokenClaims();
  const id = client.getIdTokenClaims();
  expect(access).toEqual(parseJwt(tokens.access_token));
  expect(id).toEqual(parseJwt(tokens.id_token!));
  expect(access?.scope).toBe(tokens.scope);
  expect(access?.sid).toEqual(expect.stringMatching(/\S/));
  // The extra response field that broke the Java SDK (IDENP-77).
  expect(tokens).toHaveProperty('session_state', access!.sid);
  expect(id?.sid).toBe(access!.sid);
}

async function complete(login: Awaited<ReturnType<typeof authorize>>) {
  const { client, callback, errors, logins } = login;
  const accepted = await client.handleCallback(callback.href);
  expect(accepted, errors.join(', ')).toBe(true);
  expect(logins).toHaveLength(1);
  expect(window.location.href).toBe(REDIRECT);
  const [tokens] = logins;
  checkTokens(client, tokens);
  return tokens;
}

// OIDC at_hash and c_hash for a new realm's default signing algorithm (RS256).
function oidcHash(value: string) {
  return createHash('sha256').update(value).digest().subarray(0, 16).toString('base64url');
}

function expectSignedOut(client: IdenplaneClient) {
  expect(client.isAuthenticated()).toBe(false);
  expect(client.getAccessToken()).toBeNull();
  expect(client.getTokenClaims()).toBeNull();
  expect(client.getIdTokenClaims()).toBeNull();
  expect(client.getUserInfo()).toBeNull();
}

async function restoreTab(config: IdenplaneConfig, saved: Map<string, string>) {
  openTab(REDIRECT, saved);
  const client = new IdenplaneClient(config);
  expect(await client.init()).toBe(true);
  return client;
}

async function expectExpiredSession(client: IdenplaneClient) {
  const logout = vi.fn();
  client.on('logout', logout);
  await expect(client.refreshTokens()).rejects.toThrow('Invalid or expired refresh token');
  expect(logout).toHaveBeenCalledWith('session-expired');
  expectSignedOut(client);
}

describe.skipIf(await skipReason())('IdenplaneClient against a live server', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('discovers the realm endpoints and supported OIDC values', async () => {
    const { realm, issuer, protocol } = await createRealm();
    // init() loads the document but exposes only the authentication status.
    const doc = await new DiscoveryClient(IDENPLANE_URL, realm).getConfig();
    expect(doc).toMatchObject({
      issuer,
      authorization_endpoint: protocol + '/auth',
      token_endpoint: protocol + '/token',
      userinfo_endpoint: protocol + '/userinfo',
      jwks_uri: protocol + '/certs',
      end_session_endpoint: protocol + '/logout',
      introspection_endpoint: protocol + '/token/introspect',
      revocation_endpoint: protocol + '/revoke',
      device_authorization_endpoint: protocol + '/auth/device',
      pushed_authorization_request_endpoint: protocol + '/ext/par/request',
      require_pushed_authorization_requests: false,
    });
    const supported = {
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      scopes_supported: SCOPES,
      token_endpoint_auth_methods_supported: ['none'],
      claims_supported: ['iss', 'sub', 'aud', 'nonce', 'preferred_username', 'email'],
      code_challenge_methods_supported: ['S256'],
    };
    for (const field of Object.keys(supported) as (keyof typeof supported)[]) {
      expect(doc[field], field).toEqual(expect.arrayContaining(supported[field]));
      for (const value of doc[field]!) expect(value, field).toEqual(expect.stringMatching(/\S/));
    }
  });

  it('exchanges a hosted PKCE code, exposes the signed-in user and verifies the access token', async () => {
    const login = await authorize({ roles: true });
    const { client, config, issuer, profile, tab, callback } = login;
    const tokens = await complete(login);
    expect(tab.size).toBe(0);
    const common = {
      ...profile,
      iss: issuer,
      aud: config.clientId,
      azp: config.clientId,
      sid: tokens.session_state,
      amr: ['pwd'],
      acr: 'urn:idenplane:acr:password',
      jti: expect.stringMatching(/\S/),
      iat: expect.any(Number),
      exp: expect.any(Number),
    };
    const access = client.getTokenClaims()!;
    expect(access).toMatchObject({
      ...common,
      typ: 'Bearer',
      scope: tokens.scope,
      realm_access: { roles: ['reader'] },
      resource_access: { [config.clientId]: { roles: ['publish'] } },
    });
    expect(access.exp).toBeGreaterThan(access.iat);
    expect(client.getRealmRoles()).toEqual(['reader']);
    expect(client.hasRealmRole('reader')).toBe(true);
    expect(client.getClientRoles(config.clientId)).toEqual(['publish']);
    expect(client.hasClientRole(config.clientId, 'publish')).toBe(true);
    expect(client.hasPermission('publish')).toBe(true);

    const id = client.getIdTokenClaims()!;
    expect(id).toMatchObject({
      ...common,
      typ: 'ID',
      auth_time: expect.any(Number),
      at_hash: oidcHash(tokens.access_token),
      c_hash: oidcHash(callback.searchParams.get('code')!),
    });
    expect(id.exp).toBeGreaterThan(id.iat);
    expect(client.getUserInfo()).toEqual(id);
    const user = await client.fetchUserInfo();
    expect(user).toMatchObject(profile);
    expect(user).not.toHaveProperty('typ');
    expect(client.getUserInfo()).toEqual(user);

    const server = { issuerUrl: config.url, realm: config.realm, audience: config.clientId };
    const verified = await verifyToken(tokens.access_token, server);
    expect(verified).toEqual(access);
    expect(verified.iss).toBe(issuer);
    expect(verified.aud).toBe(config.clientId);
    expect(verified.sub).toBe(profile.sub);
    expect(verified.scope).toBe(tokens.scope);
    await expect(verifyToken(tokens.access_token, { ...server, audience: 'other-app' }))
      .rejects.toMatchObject({ claim: 'aud' });
    await expect(verifyToken(tokens.id_token, server)).rejects.toBeInstanceOf(InvalidTokenTypeError);
  });

  it('binds the ID token to the nonce generated by interactive login()', async () => {
    const login = await authorize();
    await complete(login);
    expect(login.nonce, 'login() authorization request nonce').toEqual(expect.stringMatching(/\S/));
    expect(login.client.getIdTokenClaims()?.nonce).toBe(login.nonce);
  });

  it('rejects a real ID token issued for a substituted nonce', async () => {
    const { callback, client, errors, logins, tab } = await authorize({
      changeRequest: (params) => params.set('nonce', 'substituted-nonce'),
    });
    await expect(client.handleCallback(callback.href)).rejects.toThrow(/nonce/i);
    expect(errors).toEqual([expect.stringMatching(/nonce/i)]);
    expect(tab.size).toBe(0);
    expect(logins).toHaveLength(0);
    expectSignedOut(client);
  });

  it('checks the nonce on silent refresh through the existing hosted SSO session', async () => {
    const login = await authorize({ storage: 'sessionStorage' });
    await complete(login);
    const silent = new IdenplaneClient({
      ...login.config,
      refreshStrategy: 'silent',
      silentRedirectUri: REDIRECT,
    });
    expect(await silent.init()).toBe(true);

    async function refresh(replaceNonce: boolean) {
      const frame = { style: {}, src: '' };
      vi.stubGlobal('document', {
        createElement: () => frame,
        body: { appendChild: vi.fn(), removeChild: vi.fn() },
      });
      try {
        return await Promise.all([
          silent.refreshTokens(),
          login.hosted.loadSilentFrame(frame, replaceNonce),
        ]);
      } catch (error) {
        // Release the SDK listener and timer if the iframe navigation itself failed.
        window.dispatchEvent(new MessageEvent('message', {
          origin: window.location.origin,
          data: { type: 'idenplane:silent_callback', error: 'Frame navigation failed' },
        }));
        throw error;
      }
    }

    const [tokens, nonce] = await refresh(false);
    checkTokens(silent, tokens);
    expect(silent.getIdTokenClaims()?.nonce).toBe(nonce);
    // Keep live tokens out of the failure message if the response is accepted.
    await expect(refresh(true).then(() => 'accepted')).rejects.toThrow(/nonce/i);
    expect(silent.getIdTokenClaims()?.nonce).toBe(nonce);
  });

  it('rejects wrong state without spending the code or losing the pending login', async () => {
    const login = await authorize();
    const wrong = new URL(login.callback);
    wrong.searchParams.set('state', 'wrong-state');
    expect(await login.client.handleCallback(wrong.href)).toBe(false);
    expect(login.errors).toEqual([expect.stringMatching(/state mismatch/i)]);
    expect(login.logins).toHaveLength(0);
    expectSignedOut(login.client);
    await complete(login);
  });

  it('rejects a reused code at the token endpoint and ends its session', async () => {
    const login = await authorize();
    const pending = new Map(login.tab);
    await complete(login);
    // A duplicate tab still has the correct state and verifier, so the replay reaches the server.
    openTab(login.callback.href, pending);
    const replay = callbackClient(login.config);
    expect(await replay.client.init()).toBe(false);
    expect(await replay.client.handleCallback(login.callback.href)).toBe(false);
    expect(replay.errors).toEqual(['Invalid or expired authorization code']);
    expectSignedOut(replay.client);
    await expectExpiredSession(login.client);
  });

  it('rejects an exchange with a different redirect_uri even when both URIs are registered', async () => {
    // The code is issued for the second URI. The SDK sends its original redirect_uri at exchange.
    const { client, callback, errors } = await authorize({
      changeRequest: (params) => params.set('redirect_uri', OTHER_REDIRECT),
    });
    expect(await client.handleCallback(callback.href)).toBe(false);
    expect(errors).toEqual(['redirect_uri mismatch']);
    expectSignedOut(client);
  });

  it('rotates tokens, allows a retry during grace and rejects reuse once the window closes', async () => {
    const login = await authorize({ storage: 'sessionStorage' });
    const { client, config, protocol, tab } = login;
    const first = await complete(login);
    // Prepare a stale tab before the server starts its retry window.
    const original = new Map(tab);
    const grace = Number(process.env['REFRESH_TOKEN_REUSE_GRACE_SECONDS'] ?? 10);
    const retry = grace > 0 ? await restoreTab(config, original) : null;
    const refreshed = vi.fn();
    client.on('tokenRefresh', refreshed);
    const rotated = await client.refreshTokens();
    checkTokens(client, rotated);
    expect(refreshed).toHaveBeenCalledWith(rotated);
    expect(rotated.session_state).toBe(first.session_state);
    expect(rotated.access_token).not.toBe(first.access_token);
    expect(rotated.id_token).not.toBe(first.id_token);
    expect(rotated.refresh_token).not.toBe(first.refresh_token);
    expect(client.getTokenClaims()?.sub).toBe(login.profile.sub);
    expect(client.getIdTokenClaims()?.auth_time).toBe(parseJwt(first.id_token).auth_time);

    if (retry) {
      const retried = await retry.refreshTokens();
      checkTokens(retry, retried);
      expect(retried.session_state).toBe(first.session_state);
      expect(retried.refresh_token).not.toBe(first.refresh_token);
      expect(retried.refresh_token).not.toBe(rotated.refresh_token);
      // Explicit revocation closes all retry windows in the session immediately.
      // There is no standalone revoke() in the JS SDK.
      const revoked = await fetch(protocol + '/revoke', {
        method: 'POST',
        redirect: 'manual',
        body: new URLSearchParams({
          client_id: config.clientId,
          token: retried.refresh_token,
          token_type_hint: 'refresh_token',
        }),
      });
      expect(revoked.status).toBe(200);
      // The SDK must still be able to use its own stored successor.
      const next = await client.refreshTokens();
      checkTokens(client, next);
      expect(next.session_state).toBe(first.session_state);
    }
    await expectExpiredSession(await restoreTab(config, original));
    // Reuse outside grace ends the entire session, including the latest successor.
    await expectExpiredSession(client);
  });

  it('logs out locally, revokes the server session and completes browser sign-out', async () => {
    const login = await authorize({ storage: 'sessionStorage' });
    const { client, config, tab, hosted, protocol } = login;
    const tokens = await complete(login);
    const saved = new Map(tab);
    expect(await client.fetchUserInfo()).toMatchObject(login.profile);
    const logout = vi.fn();
    client.on('logout', logout);
    await client.logout();
    expect(logout).toHaveBeenCalledWith(undefined);
    expectSignedOut(client);
    expect(tab.size).toBe(0);
    const url = new URL(window.location.href);
    expect(url.origin + url.pathname).toBe(protocol + '/logout');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      id_token_hint: tokens.id_token,
      post_logout_redirect_uri: SIGNED_OUT,
    });

    // Prove the SDK's logout POST worked before the browser GET can end the session.
    const stale = await restoreTab(config, saved);
    await expect.poll(() => stale.fetchUserInfo(), { timeout: 3000 }).toBeNull();
    await expectExpiredSession(stale);
    await hosted.signOut(url, SIGNED_OUT);
  });
});
