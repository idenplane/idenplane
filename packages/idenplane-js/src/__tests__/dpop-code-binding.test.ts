import { afterEach, describe, expect, it, vi } from 'vitest';
import { calculateJwkThumbprint, compactVerify, decodeProtectedHeader, importJWK, type JWK } from 'jose';
import { IdenplaneClient } from '../client.js';
import { DpopSigner, MemoryDpopKeyStore, type DpopKeyStore } from '../dpop.js';

const PROTOCOL = 'https://id.example.com/realms/acme/protocol/openid-connect';
const AUTHORIZE = `${PROTOCOL}/auth`;
const TOKEN_URL = `${PROTOCOL}/token`;
const PAR_URL = `${PROTOCOL}/ext/par/request`;
const REQUEST_URI = 'urn:ietf:params:oauth:request_uri:abc';

/**
 * Just enough IndexedDB for IndexedDbDpopKeyStore: one object store whose
 * values are kept as they are (a CryptoKeyPair, as structured clone keeps it).
 * With `failWrites`, every put fails, as in a browser that refuses storage.
 */
function fakeIndexedDb(failWrites = false) {
  const data = new Map<string, unknown>();
  const request = (result: unknown, fail = false) => {
    const req: { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void } = { result };
    queueMicrotask(() => {
      if (fail) {
        req.error = new Error('QuotaExceededError');
        req.onerror?.();
      } else {
        req.onsuccess?.();
      }
    });
    return req;
  };
  const store = {
    get: (key: string) => request(data.get(key)),
    put: (value: unknown, key: string) => {
      if (!failWrites) data.set(key, value);
      return request(undefined, failWrites);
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
  return { open: () => request(db), data };
}

/** A browser: sessionStorage and a location the SDK navigates by setting href. */
function stubBrowser(indexedDb: ReturnType<typeof fakeIndexedDb>) {
  const values = new Map<string, string>();
  const location = { href: 'https://app.example.com/' };
  const sessionStorage = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => void values.set(k, v),
    removeItem: (k: string) => void values.delete(k),
  };
  vi.stubGlobal('sessionStorage', sessionStorage);
  vi.stubGlobal('window', {
    sessionStorage,
    location,
    history: { replaceState: vi.fn() },
  });
  vi.stubGlobal('indexedDB', indexedDb);
  return location;
}

function discovery(extra: Record<string, unknown> = {}) {
  return new Response(
    JSON.stringify({
      issuer: 'https://id.example.com/realms/acme',
      authorization_endpoint: AUTHORIZE,
      token_endpoint: TOKEN_URL,
      pushed_authorization_request_endpoint: PAR_URL,
      dpop_signing_alg_values_supported: ['ES256'],
      ...extra,
    }),
  );
}

function newClient(config: Partial<ConstructorParameters<typeof IdenplaneClient>[0]> = {}) {
  return new IdenplaneClient({
    url: 'https://id.example.com',
    realm: 'acme',
    clientId: 'spa',
    redirectUri: 'https://app.example.com/callback',
    storage: 'sessionStorage',
    autoRefresh: false,
    dpop: true,
    ...config,
  });
}

/** The thumbprint of the key a proof is signed with, once its signature checks out. */
async function proofKeyThumbprint(proof: string): Promise<string> {
  const jwk = decodeProtectedHeader(proof).jwk as JWK;
  await compactVerify(proof, await importJWK(jwk, 'ES256'));
  return calculateJwkThumbprint(jwk);
}

function jwt(payload: Record<string, unknown>): string {
  const part = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${part({ alg: 'ES256' })}.${part(payload)}.sig`;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('dpop_jkt: binding the authorization code to the DPoP key (RFC 9449 §10)', () => {
  it('sends the thumbprint of the key the callback page redeems the code with', async () => {
    const indexedDb = fakeIndexedDb();
    const location = stubBrowser(indexedDb);
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('.well-known')) return Promise.resolve(discovery());
      if (url === TOKEN_URL) {
        return Promise.resolve(
          new Response(JSON.stringify({
            access_token: jwt({ sub: 'u-1', exp: Math.floor(Date.now() / 1000) + 3600 }),
            token_type: 'DPoP', expires_in: 3600 })),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const loginPage = newClient();
    await loginPage.login();
    const redirect = new URL(location.href);
    expect(`${redirect.origin}${redirect.pathname}`).toBe(AUTHORIZE);
    const dpopJkt = redirect.searchParams.get('dpop_jkt');
    expect(dpopJkt).toBe(await loginPage.getDpopThumbprint());

    // The redirect comes back to a new page, with a new client object that
    // finds the key in IndexedDB.
    const callbackPage = newClient();
    location.href = `https://app.example.com/callback?code=c-1&state=${redirect.searchParams.get('state')}`;
    await expect(callbackPage.handleCallback()).resolves.toBe(true);
    const tokenCall = fetchMock.mock.calls.find(([url]) => url === TOKEN_URL)!;
    const proof = new Headers(tokenCall[1].headers).get('DPoP')!;
    expect(await proofKeyThumbprint(proof)).toBe(dpopJkt);
  });

  it('sends a DPoP proof and dpop_jkt to the PAR endpoint, and retries once with a nonce', async () => {
    const location = stubBrowser(fakeIndexedDb());
    let pushes = 0;
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('.well-known')) return Promise.resolve(discovery());
      if (url === PAR_URL) {
        pushes += 1;
        if (pushes === 1) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'use_dpop_nonce' }), {
              status: 400,
              headers: { 'DPoP-Nonce': 'n-1' },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ request_uri: REQUEST_URI, expires_in: 60 }), { status: 201 }),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = newClient({ pushedAuthorizationRequests: true });
    await client.login();

    const jkt = await client.getDpopThumbprint();
    const pushCalls = fetchMock.mock.calls.filter(([url]) => url === PAR_URL);
    expect(pushCalls).toHaveLength(2);
    const [, retry] = pushCalls[1];
    expect(new URLSearchParams(retry.body as string).get('dpop_jkt')).toBe(jkt);
    const proof = new Headers(retry.headers).get('DPoP')!;
    expect(await proofKeyThumbprint(proof)).toBe(jkt);
    const payload = JSON.parse(atob(proof.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    expect(payload).toMatchObject({ htm: 'POST', htu: PAR_URL, nonce: 'n-1' });
    expect(new Headers(retry.headers).get('Content-Type')).toBe('application/x-www-form-urlencoded');
    // The browser gets only client_id and the request_uri.
    expect(Object.fromEntries(new URL(location.href).searchParams)).toEqual({
      client_id: 'spa',
      request_uri: REQUEST_URI,
    });
  });

  it('does not bind the code when the key lives only as long as the page', async () => {
    // storage: 'memory' keeps the key in memory: the callback page would
    // have another key, so the code is left unbound (the tokens are still
    // bound at the code exchange).
    const location = stubBrowser(fakeIndexedDb());
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('.well-known')) return Promise.resolve(discovery());
      if (url === PAR_URL) {
        return Promise.resolve(
          new Response(JSON.stringify({ request_uri: REQUEST_URI, expires_in: 60 }), { status: 201 }),
        );
      }
      return Promise.resolve(new Response('{}', { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    await newClient({ storage: 'memory' }).login();
    expect(new URL(location.href).searchParams.has('dpop_jkt')).toBe(false);

    await newClient({ storage: 'memory', pushedAuthorizationRequests: true }).login();
    const [, push] = fetchMock.mock.calls.find(([url]) => url === PAR_URL)!;
    expect(new URLSearchParams(push.body as string).has('dpop_jkt')).toBe(false);
    expect(new Headers(push.headers).has('DPoP')).toBe(false);
  });

  it('does not bind the code when the browser refuses to store the key', async () => {
    const location = stubBrowser(fakeIndexedDb(true));
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) =>
        Promise.resolve(url.includes('.well-known') ? discovery() : new Response('{}', { status: 404 })),
      ),
    );

    await newClient().login();
    expect(new URL(location.href).searchParams.has('dpop_jkt')).toBe(false);
  });

  it('sends no dpop_jkt without dpop', async () => {
    const location = stubBrowser(fakeIndexedDb());
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) =>
        Promise.resolve(url.includes('.well-known') ? discovery() : new Response('{}', { status: 404 })),
      ),
    );

    await newClient({ dpop: false }).login();
    expect(new URL(location.href).searchParams.has('dpop_jkt')).toBe(false);
  });
});

describe('DpopSigner.codeBindingThumbprint', () => {
  it('is the thumbprint for a store that outlives the page, null for memory', async () => {
    const saved: { keys: CryptoKeyPair | null } = { keys: null };
    const persistent: DpopKeyStore = {
      persistent: true,
      load: async () => saved.keys,
      save: async (keys) => void (saved.keys = keys),
      clear: async () => void (saved.keys = null),
    };
    const signer = new DpopSigner(persistent);
    expect(await signer.codeBindingThumbprint()).toBe(await signer.thumbprint());
    // A new page loads the same key and binds to it too.
    expect(await new DpopSigner(persistent).codeBindingThumbprint()).toBe(await signer.thumbprint());

    expect(await new DpopSigner(new MemoryDpopKeyStore()).codeBindingThumbprint()).toBeNull();
  });
});
