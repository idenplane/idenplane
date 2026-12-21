import { afterEach, describe, expect, it, vi } from 'vitest';
import { IdenplaneClient } from '../client.js';

const config = { url: 'http://localhost:3000', realm: 'test', clientId: 'browser', redirectUri: 'http://localhost:3001/callback', autoRefresh: false };

function jwt(claims: Record<string, unknown> = {}) {
  const payload = { sub: 'user', exp: Math.floor(Date.now() / 1000) + 3600, ...claims };
  const encoded = btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return 'eyJhbGciOiJSUzI1NiJ9.' + encoded + '.signature';
}

function setup(issueIdToken: (nonce: string) => string | undefined = (nonce) => jwt({ nonce })) {
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } };
  const location = { href: 'http://localhost:3001/' };
  vi.stubGlobal('sessionStorage', storage);
  vi.stubGlobal('window', { sessionStorage: storage, location, history: { replaceState: vi.fn() } });
  let nonce: string;
  const fetchMock = vi.fn(async (url: string) => ({
    ok: true,
    json: async () => url.includes('.well-known') ? {
      authorization_endpoint: config.url + '/authorize',
      token_endpoint: config.url + '/token',
      end_session_endpoint: config.url + '/logout',
    } : {
      access_token: jwt(),
      id_token: issueIdToken(nonce),
      refresh_token: 'disposable-refresh',
      token_type: 'Bearer',
      expires_in: 3600,
    },
  }));
  vi.stubGlobal('fetch', fetchMock);
  async function begin() {
    const client = new IdenplaneClient(config); await client.login();
    const params = new URL(location.href).searchParams;
    const state = params.get('state')!;
    nonce = params.get('nonce')!;
    location.href = config.redirectUri + '?code=disposable-code&state=' + state;
    return { client, state, nonce };
  }
  return { values, storage, location, fetchMock, begin };
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('short-lived browser login transactions', () => {
  it('survives a new SDK instance after navigation without persisting tokens', async () => {
    const { values, begin } = setup();
    const { nonce } = await begin();
    expect(nonce).toBeTruthy();
    expect(values.size).toBe(1);
    const freshClient = new IdenplaneClient(config);
    expect(await freshClient.handleCallback()).toBe(true);
    expect(freshClient.getAccessToken()).toBeTruthy();
    expect(freshClient.getIdTokenClaims()?.nonce).toBe(nonce);
    expect(values.size).toBe(0);
    expect(new IdenplaneClient(config).getAccessToken()).toBeNull();
  });

  it.each([
    ['missing nonce', jwt()],
    ['mismatched nonce', jwt({ nonce: 'another-login' })],
    ['malformed ID token', 'not-a-jwt'],
  ])('consumes the transaction without storing or publishing tokens for a %s', async (_, idToken) => {
    const { values, begin } = setup(() => idToken);
    await begin();
    const onLogin = vi.fn();
    const onError = vi.fn();
    const client = new IdenplaneClient({ ...config, storage: 'sessionStorage', onLogin, onError });
    client.on('authenticated', onLogin);

    await expect(client.handleCallback()).rejects.toThrow(/nonce/i);
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
    expect(onLogin).not.toHaveBeenCalled();
    expect(values.size).toBe(0);
    expect(client.getAccessToken()).toBeNull();
    expect(client.getIdTokenClaims()).toBeNull();
  });

  it('rejects an ID token if neither the old transaction nor the token has a nonce', async () => {
    const { values, begin } = setup(() => jwt());
    const { client } = await begin();
    const [[key, raw]] = [...values];
    const transaction = JSON.parse(raw);
    delete transaction.nonce;
    values.set(key, JSON.stringify(transaction));

    await expect(client.handleCallback()).rejects.toThrow(/nonce/i);
    expect(values.size).toBe(0);
    expect(client.isAuthenticated()).toBe(false);
  });

  it('accepts a code exchange without an ID token', async () => {
    const { begin } = setup(() => undefined);
    const { client } = await begin();
    await expect(client.handleCallback()).resolves.toBe(true);
    expect(client.getAccessToken()).toBeTruthy();
    expect(client.getIdTokenClaims()).toBeNull();
  });

  it('clears a pending login only when the OAuth error has matching state', async () => {
    const { begin, values, fetchMock } = setup();
    const { state } = await begin();
    const client = new IdenplaneClient(config);
    const callback = config.redirectUri + '?error=access_denied&state=';

    await expect(client.handleCallback(callback + 'other')).resolves.toBe(false);
    expect(values.size).toBe(1);
    await expect(client.handleCallback(callback + state)).resolves.toBe(false);
    expect(values.size).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports the OAuth error even when transaction storage is blocked', async () => {
    const { storage } = setup();
    storage.getItem = () => { throw new Error('storage denied'); };
    const onError = vi.fn();
    const client = new IdenplaneClient({ ...config, onError });

    await expect(client.handleCallback(config.redirectUri + '?error=access_denied&state=s')).resolves.toBe(false);
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error('access_denied'));
  });

  it('rejects transactions older than ten minutes before exchanging a code', async () => {
    vi.useFakeTimers();const { begin, fetchMock } = setup(); await begin();
    vi.setSystemTime(Date.now() + 600001);
    expect(await new IdenplaneClient(config).handleCallback()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a mismatched state without destroying the pending valid login', async () => {
    const { begin, location, values, fetchMock } = setup(); const { state } = await begin();
    location.href = config.redirectUri + '?code=disposable-code&state=attacker';
    const client = new IdenplaneClient(config);
    expect(await client.handleCallback()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);expect(values.size).toBe(1);
    location.href = config.redirectUri + '?code=disposable-code&state=' + state;
    expect(await client.handleCallback()).toBe(true);
  });

  it.each([{ clientId: 'other-client' }, { realm: 'other-realm' }, { redirectUri: 'http://localhost:3001/other' }, { url: 'http://localhost:4000' }])('isolates identities: %j', async other => {
    const { begin } = setup();await begin();
    expect(await new IdenplaneClient({ ...config, ...other }).handleCallback()).toBe(false);
    expect(await new IdenplaneClient(config).handleCallback()).toBe(true);
  });

  it('does not navigate when browser storage is blocked', async () => {
    const { storage, location } = setup();
    storage.setItem = () => { throw new Error('storage denied'); };
    await expect(new IdenplaneClient(config).login()).rejects.toThrow('storage denied');
    expect(location.href).toBe('http://localhost:3001/');
  });

  it('rejects corrupt transaction data', async () => {
    const { values, begin, fetchMock } = setup();await begin();
    for (const key of values.keys()) values.set(key, '{invalid');
    expect(await new IdenplaneClient(config).handleCallback()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('removes a pending transaction on logout', async () => {
    const { begin, values } = setup();const { client } = await begin();
    await client.logout();expect(values.size).toBe(0);
  });
});
