import { describe, it, expect, vi, afterEach } from 'vitest';
import { calculateJwkThumbprint, compactVerify, decodeProtectedHeader, importJWK, type JWK } from 'jose';
import { DpopSigner, MemoryDpopKeyStore, dpopAccessTokenHash, dpopHtu } from '../dpop.js';
import { IdenplaneClient } from '../client.js';

const TOKEN_URL = 'https://id.example.com/realms/acme/protocol/openid-connect/token';
const USERINFO_URL = 'https://id.example.com/realms/acme/protocol/openid-connect/userinfo';

/** Verifies a proof with its own header key, the way the server does. */
async function verified(proof: string) {
  const header = decodeProtectedHeader(proof);
  const key = await importJWK(header.jwk as JWK, 'ES256');
  const { payload } = await compactVerify(proof, key);
  return { header, claims: JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown> };
}

function base64urlJson(value: unknown): string {
  return btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function jwt(payload: Record<string, unknown>): string {
  return `${base64urlJson({ alg: 'RS256' })}.${base64urlJson(payload)}.sig`;
}

describe('DpopSigner', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('signs an RFC 9449 proof: typ, ES256, a public jwk, htm, htu, iat, jti', async () => {
    const signer = new DpopSigner();
    const { header, claims } = await verified(await signer.proof('post', `${TOKEN_URL}?x=1#frag`));
    expect(header).toMatchObject({ typ: 'dpop+jwt', alg: 'ES256' });
    expect(Object.keys(header.jwk as object).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    expect(claims).toMatchObject({ htm: 'POST', htu: TOKEN_URL });
    expect(typeof claims['jti']).toBe('string');
    expect(Math.abs((claims['iat'] as number) - Date.now() / 1000)).toBeLessThan(5);
    expect(claims).not.toHaveProperty('ath');
  });

  it('uses a fresh jti for every proof, with the same key', async () => {
    const signer = new DpopSigner();
    const a = await verified(await signer.proof('GET', USERINFO_URL));
    const b = await verified(await signer.proof('GET', USERINFO_URL));
    expect(a.claims['jti']).not.toBe(b.claims['jti']);
    expect(a.header.jwk).toEqual(b.header.jwk);
  });

  it('adds ath for an access token', async () => {
    const signer = new DpopSigner();
    const { claims } = await verified(await signer.proof('GET', USERINFO_URL, 'the-token'));
    expect(claims['ath']).toBe(await dpopAccessTokenHash('the-token'));
  });

  it('computes ath as in RFC 9449 §7.1', async () => {
    await expect(dpopAccessTokenHash('Kz~8mXK1EalYznwH-LC-1fBAo.4Ljp~zsPE_NeO.gxU')).resolves.toBe(
      'fUHyO2r2Z3DZ53EsNrWBb0xWXoaNy59IiKCAqksmQEo',
    );
  });

  it('reports the RFC 7638 thumbprint of its key', async () => {
    const signer = new DpopSigner();
    const { header } = await verified(await signer.proof('POST', TOKEN_URL));
    await expect(signer.thumbprint()).resolves.toBe(await calculateJwkThumbprint(header.jwk as JWK));
  });

  it('creates the private key non-extractable, and keeps it in the store', async () => {
    const store = new MemoryDpopKeyStore();
    await new DpopSigner(store).proof('POST', TOKEN_URL);
    const keys = await store.load();
    expect(keys?.privateKey.extractable).toBe(false);
    await expect(globalThis.crypto.subtle.exportKey('jwk', keys!.privateKey)).rejects.toThrow();

    // A signer on the same store (the next page load) reuses the key.
    const again = new DpopSigner(store);
    await expect(again.thumbprint()).resolves.toBe(await new DpopSigner(store).thumbprint());
  });

  it('uses a new key after reset()', async () => {
    const signer = new DpopSigner();
    const before = await signer.thumbprint();
    await signer.reset();
    expect(await signer.thumbprint()).not.toBe(before);
  });

  it('strips query and fragment from htu', () => {
    expect(dpopHtu('https://a.example.com/p/q?x=1#y')).toBe('https://a.example.com/p/q');
  });

  describe('fetch()', () => {
    const response = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), { status, headers });

    it('sends the proof and, for a resource, the DPoP scheme', async () => {
      const fetchMock = vi.fn().mockResolvedValue(response(200, {}));
      vi.stubGlobal('fetch', fetchMock);
      await new DpopSigner().fetch(USERINFO_URL, {}, 'tok');
      const headers = fetchMock.mock.calls[0][1].headers as Headers;
      expect(headers.get('Authorization')).toBe('DPoP tok');
      const { claims } = await verified(headers.get('DPoP')!);
      expect(claims).toMatchObject({ htm: 'GET', htu: USERINFO_URL });
    });

    it('retries once with the nonce of a use_dpop_nonce answer (§8)', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(response(400, { error: 'use_dpop_nonce' }, { 'DPoP-Nonce': 'n-1' }))
        .mockResolvedValueOnce(response(200, { access_token: 'a' }, { 'DPoP-Nonce': 'n-2' }));
      vi.stubGlobal('fetch', fetchMock);
      const signer = new DpopSigner();

      const res = await signer.fetch(TOKEN_URL, { method: 'POST' });
      expect(res.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const first = await verified((fetchMock.mock.calls[0][1].headers as Headers).get('DPoP')!);
      const second = await verified((fetchMock.mock.calls[1][1].headers as Headers).get('DPoP')!);
      expect(first.claims).not.toHaveProperty('nonce');
      expect(second.claims['nonce']).toBe('n-1');

      // The newest nonce goes into the next proof.
      const { claims } = await verified(await signer.proof('POST', TOKEN_URL));
      expect(claims['nonce']).toBe('n-2');
    });

    it('retries a resource that answers 401 use_dpop_nonce (§9)', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          response(401, {}, { 'DPoP-Nonce': 'r-1', 'WWW-Authenticate': 'DPoP error="use_dpop_nonce"' }),
        )
        .mockResolvedValueOnce(response(200, {}));
      vi.stubGlobal('fetch', fetchMock);
      const res = await new DpopSigner().fetch(USERINFO_URL, {}, 'tok');
      expect(res.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('does not retry any other error', async () => {
      const fetchMock = vi.fn().mockResolvedValue(response(400, { error: 'invalid_grant' }));
      vi.stubGlobal('fetch', fetchMock);
      const res = await new DpopSigner().fetch(TOKEN_URL, { method: 'POST' });
      expect(res.status).toBe(400);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});

describe('IdenplaneClient with dpop: true', () => {
  const discovery = {
    issuer: 'https://id.example.com/realms/acme',
    authorization_endpoint: 'https://id.example.com/realms/acme/protocol/openid-connect/auth',
    token_endpoint: TOKEN_URL,
    userinfo_endpoint: USERINFO_URL,
    jwks_uri: 'https://id.example.com/realms/acme/protocol/openid-connect/certs',
  };
  const config = {
    url: 'https://id.example.com',
    realm: 'acme',
    clientId: 'spa',
    redirectUri: 'https://app.example.com/callback',
    storage: 'memory' as const,
  };

  function stubServer(tokenResponse: Record<string, unknown>) {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('.well-known')) return Promise.resolve(new Response(JSON.stringify(discovery)));
      if (url === TOKEN_URL) return Promise.resolve(new Response(JSON.stringify(tokenResponse)));
      if (url === USERINFO_URL) return Promise.resolve(new Response(JSON.stringify({ sub: 'u-1' })));
      return Promise.resolve(new Response('{}', { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  const exp = () => Math.floor(Date.now() / 1000) + 3600;

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends a proof with the refresh token grant', async () => {
    const fetchMock = stubServer({ access_token: jwt({ sub: 'u-1', exp: exp() }), token_type: 'DPoP' });
    const client = new IdenplaneClient({ ...config, dpop: true, autoRefresh: false });
    (client as any).storage.set('refresh_token', 'rt');
    await client.refreshTokens();

    const call = fetchMock.mock.calls.find(([url]) => url === TOKEN_URL)!;
    const { claims } = await verified((call[1].headers as Headers).get('DPoP')!);
    expect(claims).toMatchObject({ htm: 'POST', htu: TOKEN_URL });
  });

  it('calls UserInfo with the DPoP scheme for a bound token, and Bearer for an unbound one', async () => {
    const fetchMock = stubServer({});
    const client = new IdenplaneClient({ ...config, dpop: true });
    const jkt = await client.getDpopThumbprint();

    const bound = jwt({ sub: 'u-1', exp: exp(), cnf: { jkt } });
    (client as any).storage.set('access_token', bound);
    await client.fetchUserInfo();
    let call = fetchMock.mock.calls.find(([url]) => url === USERINFO_URL)!;
    let headers = new Headers(call[1].headers);
    expect(headers.get('Authorization')).toBe(`DPoP ${bound}`);
    const { claims } = await verified(headers.get('DPoP')!);
    expect(claims['ath']).toBe(await dpopAccessTokenHash(bound));

    fetchMock.mockClear();
    const plain = jwt({ sub: 'u-1', exp: exp() });
    (client as any).storage.set('access_token', plain);
    await client.fetchUserInfo();
    call = fetchMock.mock.calls.find(([url]) => url === USERINFO_URL)!;
    headers = new Headers(call[1].headers);
    expect(headers.get('Authorization')).toBe(`Bearer ${plain}`);
    expect(headers.get('DPoP')).toBeNull();
  });

  it('makes proofs for your own API with the current token', async () => {
    stubServer({});
    const client = new IdenplaneClient({ ...config, dpop: true });
    await expect(client.createDpopProof('GET', 'https://api.example.com/orders')).resolves.toBeNull();
    const token = jwt({ sub: 'u-1', exp: exp() });
    (client as any).storage.set('access_token', token);
    const { claims } = await verified((await client.createDpopProof('GET', 'https://api.example.com/orders'))!);
    expect(claims).toMatchObject({ htm: 'GET', htu: 'https://api.example.com/orders' });
    expect(claims['ath']).toBe(await dpopAccessTokenHash(token));
  });

  it('sends no proof when dpop is off', async () => {
    const fetchMock = stubServer({ access_token: jwt({ sub: 'u-1', exp: exp() }), token_type: 'Bearer' });
    const client = new IdenplaneClient({ ...config, autoRefresh: false });
    (client as any).storage.set('refresh_token', 'rt');
    await client.refreshTokens();
    const call = fetchMock.mock.calls.find(([url]) => url === TOKEN_URL)!;
    expect(new Headers(call[1].headers).get('DPoP')).toBeNull();
    await expect(client.getDpopThumbprint()).resolves.toBeNull();
  });
});
