import { afterEach, describe, expect, it, vi } from 'vitest';
import { calculateJwkThumbprint, compactVerify, decodeProtectedHeader, importJWK, type JWK } from 'jose';
import { IdenplaneClient } from '../client.js';

const ORIGIN = 'https://app.example.com';
const PROTOCOL = 'https://id.example.com/realms/acme/protocol/openid-connect';
const AUTHORIZE = `${PROTOCOL}/auth`;
const TOKEN_URL = `${PROTOCOL}/token`;

/** Just enough IndexedDB for IndexedDbDpopKeyStore (values kept as they are). */
function fakeIndexedDb() {
  const data = new Map<string, unknown>();
  const request = (result: unknown) => {
    const req: { result?: unknown; onsuccess?: () => void; onerror?: () => void } = { result };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  };
  const store = {
    get: (key: string) => request(data.get(key)),
    put: (value: unknown, key: string) => {
      data.set(key, value);
      return request(undefined);
    },
    delete: (key: string) => {
      data.delete(key);
      return request(undefined);
    },
  };
  const db = {
    createObjectStore: () => store,
    transaction: () => ({ objectStore: () => store }),
    close: () => undefined,
  };
  return { open: () => request(db) };
}

/**
 * A browser with a document that "loads" the silent-refresh iframe: once the
 * iframe is in the page and has a src, the IdP answers with a code, the way
 * handleSilentCallback() posts it to the parent window.
 */
function stubBrowser() {
  const values = new Map<string, string>();
  const sessionStorage = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => void values.set(k, v),
    removeItem: (k: string) => void values.delete(k),
  };
  const listeners = new Set<(event: unknown) => void>();
  const authorizeUrls: URL[] = [];
  vi.stubGlobal('sessionStorage', sessionStorage);
  vi.stubGlobal('indexedDB', fakeIndexedDb());
  vi.stubGlobal('window', {
    sessionStorage,
    location: { href: `${ORIGIN}/`, origin: ORIGIN },
    history: { replaceState: vi.fn() },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      if (type === 'message') listeners.delete(fn);
    },
  });
  const iframe: { style: Record<string, string>; src?: string } = { style: {} };
  Object.defineProperty(iframe, 'src', {
    set(src: string) {
      const url = new URL(src);
      authorizeUrls.push(url);
      setTimeout(() => {
        const data = { type: 'idenplane:silent_callback', code: 'c-1', state: url.searchParams.get('state') };
        for (const fn of [...listeners]) fn({ origin: ORIGIN, data });
      });
    },
  });
  vi.stubGlobal('document', {
    createElement: () => iframe,
    body: { appendChild: vi.fn(), removeChild: vi.fn() },
  });
  return { authorizeUrls, values };
}

function jwt(payload: Record<string, unknown>): string {
  const part = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${part({ alg: 'ES256' })}.${part(payload)}.sig`;
}

function stubServer(issueIdToken?: () => string) {
  const fetchMock = vi.fn().mockImplementation((url: string) => {
    if (url.includes('.well-known')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            issuer: 'https://id.example.com/realms/acme',
            authorization_endpoint: AUTHORIZE,
            token_endpoint: TOKEN_URL,
            dpop_signing_alg_values_supported: ['ES256'],
          }),
        ),
      );
    }
    if (url === TOKEN_URL) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            access_token: jwt({ sub: 'u-1', exp: Math.floor(Date.now() / 1000) + 3600 }),
            id_token: issueIdToken?.(),
            refresh_token: 'refresh-token',
            token_type: 'DPoP',
            expires_in: 3600,
          }),
        ),
      );
    }
    return Promise.resolve(new Response('{}', { status: 404 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function newClient(config: Partial<ConstructorParameters<typeof IdenplaneClient>[0]> = {}) {
  return new IdenplaneClient({
    url: 'https://id.example.com',
    realm: 'acme',
    clientId: 'spa',
    redirectUri: `${ORIGIN}/callback`,
    silentRedirectUri: `${ORIGIN}/silent`,
    storage: 'sessionStorage',
    refreshStrategy: 'silent',
    autoRefresh: false,
    dpop: true,
    ...config,
  });
}

async function proofKeyThumbprint(proof: string): Promise<string> {
  const jwk = decodeProtectedHeader(proof).jwk as JWK;
  await compactVerify(proof, await importJWK(jwk, 'ES256'));
  return calculateJwkThumbprint(jwk);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('silent refresh ID token nonce', () => {
  it('accepts the requested nonce once and preserves the session on replay', async () => {
    const { authorizeUrls, values } = stubBrowser();
    // Both exchanges return the nonce from the first iframe.
    stubServer(() => jwt({ sub: 'u-1', nonce: authorizeUrls[0].searchParams.get('nonce') }));
    const onTokenRefresh = vi.fn();
    const client = newClient({ dpop: false, onTokenRefresh });

    await client.refreshTokens();
    const first = authorizeUrls[0].searchParams.get('nonce');
    expect(first).toBeTruthy();
    expect(client.getIdTokenClaims()?.nonce).toBe(first);
    const saved = new Map(values);

    await expect(client.refreshTokens()).rejects.toThrow(/nonce/i);
    expect(authorizeUrls[1].searchParams.get('nonce')).not.toBe(first);
    expect(values).toEqual(saved);
    expect(onTokenRefresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing nonce', jwt({ sub: 'u-1' })],
    ['mismatched nonce', jwt({ sub: 'u-1', nonce: 'another-request' })],
    ['malformed ID token', 'not-a-jwt'],
  ])('rejects a %s without storing or publishing tokens', async (_, idToken) => {
    const { values } = stubBrowser();
    stubServer(() => idToken);
    const onTokenRefresh = vi.fn();
    const client = newClient({ dpop: false, onTokenRefresh });
    client.on('tokenRefreshed', onTokenRefresh);

    await expect(client.refreshTokens()).rejects.toThrow(/nonce/i);
    expect(onTokenRefresh).not.toHaveBeenCalled();
    expect(values.size).toBe(0);
    expect(client.getAccessToken()).toBeNull();
    expect(client.getIdTokenClaims()).toBeNull();
  });
});

describe('silent refresh (hidden iframe, prompt=none) with DPoP', () => {
  it('binds the code with dpop_jkt and exchanges it with a DPoP proof of the same key', async () => {
    const { authorizeUrls } = stubBrowser();
    const fetchMock = stubServer();
    const client = newClient();

    await client.refreshTokens();

    const jkt = await client.getDpopThumbprint();
    expect(authorizeUrls).toHaveLength(1);
    expect(authorizeUrls[0].searchParams.get('prompt')).toBe('none');
    expect(authorizeUrls[0].searchParams.get('dpop_jkt')).toBe(jkt);

    const [, init] = fetchMock.mock.calls.find(([url]) => url === TOKEN_URL)!;
    const body = new URLSearchParams(init.body as string);
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('redirect_uri')).toBe(`${ORIGIN}/silent`);
    const proof = new Headers(init.headers).get('DPoP')!;
    expect(proof).toBeTruthy();
    expect(await proofKeyThumbprint(proof)).toBe(jkt);
    expect(client.getAccessToken()).toBeTruthy();
  });

  it('sends a proof but no dpop_jkt when the key lives only as long as the page', async () => {
    const { authorizeUrls } = stubBrowser();
    const fetchMock = stubServer();
    const client = newClient({ storage: 'memory' });

    await client.refreshTokens();

    expect(authorizeUrls[0].searchParams.has('dpop_jkt')).toBe(false);
    const [, init] = fetchMock.mock.calls.find(([url]) => url === TOKEN_URL)!;
    const proof = new Headers(init.headers).get('DPoP')!;
    expect(await proofKeyThumbprint(proof)).toBe(await client.getDpopThumbprint());
  });

  it('sends neither without dpop', async () => {
    const { authorizeUrls } = stubBrowser();
    const fetchMock = stubServer();

    await newClient({ dpop: false }).refreshTokens();

    expect(authorizeUrls[0].searchParams.has('dpop_jkt')).toBe(false);
    const [, init] = fetchMock.mock.calls.find(([url]) => url === TOKEN_URL)!;
    expect(new Headers(init.headers).has('DPoP')).toBe(false);
  });
});
