import { afterEach, describe, expect, it, vi } from 'vitest';
import { compactVerify, decodeProtectedHeader, importJWK, type JWK } from 'jose';
import { IdenplaneClient } from '../client.js';
import { dpopAccessTokenHash } from '../dpop.js';

const PROTOCOL = 'https://id.example.com/realms/acme/protocol/openid-connect';
const AUTHORIZE = `${PROTOCOL}/auth`;
const TOKEN_URL = `${PROTOCOL}/token`;
const PAR_URL = `${PROTOCOL}/ext/par/request`;
const USERINFO_URL = `${PROTOCOL}/userinfo`;
const REQUEST_URI = 'urn:ietf:params:oauth:request_uri:abc';

/** Verifies a proof with its own header key, the way the server does. */
async function verified(proof: string) {
  const header = decodeProtectedHeader(proof);
  const key = await importJWK(header.jwk as JWK, 'ES256');
  const { payload } = await compactVerify(proof, key);
  return JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
}

function jwt(payload: Record<string, unknown>): string {
  const part = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${part({ alg: 'ES256' })}.${part(payload)}.sig`;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('IdenplaneClient with pushedAuthorizationRequests and dpop both on', () => {
  it('pushes the request, then redeems the code with a DPoP proof and uses the bound token', async () => {
    const values = new Map<string, string>();
    const location = { href: 'https://app.example.com/' };
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: (k: string) => values.get(k) ?? null,
        setItem: (k: string, v: string) => void values.set(k, v),
        removeItem: (k: string) => void values.delete(k),
      },
      location,
      history: { replaceState: vi.fn() },
    });

    const client = new IdenplaneClient({
      url: 'https://id.example.com',
      realm: 'acme',
      clientId: 'spa',
      redirectUri: 'https://app.example.com/callback',
      storage: 'memory',
      autoRefresh: false,
      pushedAuthorizationRequests: true,
      dpop: true,
    });
    const jkt = await client.getDpopThumbprint();
    const accessToken = jwt({ sub: 'u-1', exp: Math.floor(Date.now() / 1000) + 3600, cnf: { jkt } });

    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('.well-known')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              issuer: 'https://id.example.com/realms/acme',
              authorization_endpoint: AUTHORIZE,
              token_endpoint: TOKEN_URL,
              userinfo_endpoint: USERINFO_URL,
              pushed_authorization_request_endpoint: PAR_URL,
              dpop_signing_alg_values_supported: ['ES256'],
            }),
          ),
        );
      }
      if (url === PAR_URL) {
        return Promise.resolve(
          new Response(JSON.stringify({ request_uri: REQUEST_URI, expires_in: 60 }), { status: 201 }),
        );
      }
      if (url === TOKEN_URL) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: accessToken, token_type: 'DPoP', expires_in: 3600 })),
        );
      }
      if (url === USERINFO_URL) return Promise.resolve(new Response(JSON.stringify({ sub: 'u-1' })));
      return Promise.resolve(new Response('{}', { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    // login(): the parameters go to the PAR endpoint, the browser gets only
    // client_id and the request_uri.
    await client.login();
    const pushCall = fetchMock.mock.calls.find(([url]) => url === PAR_URL)!;
    const pushed = new URLSearchParams(pushCall[1].body as string);
    expect(pushed.get('client_id')).toBe('spa');
    expect(pushed.get('code_challenge_method')).toBe('S256');
    const redirect = new URL(location.href);
    expect(`${redirect.origin}${redirect.pathname}`).toBe(AUTHORIZE);
    expect(Object.fromEntries(redirect.searchParams)).toEqual({ client_id: 'spa', request_uri: REQUEST_URI });

    // The callback: the code is redeemed with the PKCE verifier and a DPoP
    // proof of the client's key.
    location.href = `https://app.example.com/callback?code=c-1&state=${pushed.get('state')}`;
    await expect(client.handleCallback()).resolves.toBe(true);
    const tokenCall = fetchMock.mock.calls.find(([url]) => url === TOKEN_URL)!;
    const form = new URLSearchParams(tokenCall[1].body as string);
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('c-1');
    expect(form.get('code_verifier')).toEqual(expect.any(String));
    const tokenProof = new Headers(tokenCall[1].headers).get('DPoP')!;
    expect(decodeProtectedHeader(tokenProof).jwk).toEqual(expect.objectContaining({ kty: 'EC', crv: 'P-256' }));
    expect(await verified(tokenProof)).toMatchObject({ htm: 'POST', htu: TOKEN_URL });

    // The bound token goes to UserInfo with the DPoP scheme and ath.
    await client.fetchUserInfo();
    const userinfoCall = fetchMock.mock.calls.find(([url]) => url === USERINFO_URL)!;
    const headers = new Headers(userinfoCall[1].headers);
    expect(headers.get('Authorization')).toBe(`DPoP ${accessToken}`);
    expect((await verified(headers.get('DPoP')!))['ath']).toBe(await dpopAccessTokenHash(accessToken));
  });
});
