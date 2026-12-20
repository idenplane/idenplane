import { afterEach, describe, expect, it, vi } from 'vitest';
import { IdenplaneClient } from '../client.js';
import type { IdenplaneConfig } from '../types.js';

const config: IdenplaneConfig = {
  url: 'http://localhost:3000',
  realm: 'test',
  clientId: 'browser',
  redirectUri: 'http://localhost:3001/callback',
  autoRefresh: false,
};

const AUTHORIZE = 'http://localhost:3000/authorize';
const PAR = 'http://localhost:3000/par';
const REQUEST_URI = 'urn:ietf:params:oauth:request_uri:abc';

function setup(
  discovery: Record<string, unknown>,
  parResponse?: { ok: boolean; body: unknown },
) {
  const values = new Map<string, string>();
  const storage = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => {
      values.set(k, v);
    },
    removeItem: (k: string) => {
      values.delete(k);
    },
  };
  const location = { href: 'http://localhost:3001/' };
  vi.stubGlobal('window', {
    sessionStorage: storage,
    location,
    history: { replaceState: vi.fn() },
  });
  const fetchMock = vi.fn(async (url: string) => {
    if (url === PAR) {
      const res = parResponse ?? {
        ok: true,
        body: { request_uri: REQUEST_URI, expires_in: 60 },
      };
      return {
        ok: res.ok,
        status: res.ok ? 201 : 400,
        json: async () => res.body,
      };
    }
    return {
      ok: true,
      json: async () => ({
        authorization_endpoint: AUTHORIZE,
        token_endpoint: 'http://localhost:3000/token',
        ...discovery,
      }),
    };
  });
  vi.stubGlobal('fetch', fetchMock);
  return { location, fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('login() with pushed authorization requests (RFC 9126)', () => {
  it('pushes the request when the realm requires it, and redirects with client_id and request_uri only', async () => {
    const { location, fetchMock } = setup({
      pushed_authorization_request_endpoint: PAR,
      require_pushed_authorization_requests: true,
    });
    await new IdenplaneClient(config).login({ loginHint: 'alice' });

    const [, init] = fetchMock.mock.calls.find(
      ([url]) => url === PAR,
    ) as unknown as [string, RequestInit];
    expect(init.method).toBe('POST');
    const pushed = new URLSearchParams(init.body as string);
    expect(pushed.get('client_id')).toBe('browser');
    expect(pushed.get('code_challenge_method')).toBe('S256');
    expect(pushed.get('nonce')).toBeTruthy();
    expect(pushed.get('login_hint')).toBe('alice');

    const url = new URL(location.href);
    expect(`${url.origin}${url.pathname}`).toBe(AUTHORIZE);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'browser',
      request_uri: REQUEST_URI,
    });
  });

  it('does not push by default when the realm does not require it', async () => {
    const { location, fetchMock } = setup({
      pushed_authorization_request_endpoint: PAR,
    });
    await new IdenplaneClient(config).login();

    expect(fetchMock.mock.calls.some(([url]) => url === PAR)).toBe(false);
    expect(
      new URL(location.href).searchParams.get('code_challenge'),
    ).toBeTruthy();
  });

  it('pushes whenever the server offers PAR with pushedAuthorizationRequests: true', async () => {
    const { location } = setup({ pushed_authorization_request_endpoint: PAR });
    await new IdenplaneClient({
      ...config,
      pushedAuthorizationRequests: true,
    }).login();

    expect(new URL(location.href).searchParams.get('request_uri')).toBe(
      REQUEST_URI,
    );
  });

  it('never pushes with pushedAuthorizationRequests: false, or without a PAR endpoint', async () => {
    const off = setup({
      pushed_authorization_request_endpoint: PAR,
      require_pushed_authorization_requests: true,
    });
    await new IdenplaneClient({
      ...config,
      pushedAuthorizationRequests: false,
    }).login();
    expect(
      new URL(off.location.href).searchParams.get('request_uri'),
    ).toBeNull();

    const none = setup({});
    await new IdenplaneClient({
      ...config,
      pushedAuthorizationRequests: true,
    }).login();
    expect(
      new URL(none.location.href).searchParams.get('request_uri'),
    ).toBeNull();
  });

  it('reports the server error and does not navigate when the push fails', async () => {
    const { location } = setup(
      {
        pushed_authorization_request_endpoint: PAR,
        require_pushed_authorization_requests: true,
      },
      {
        ok: false,
        body: {
          error: 'invalid_request',
          error_description: 'Invalid redirect_uri',
        },
      },
    );
    await expect(new IdenplaneClient(config).login()).rejects.toThrow(
      'Pushed authorization request failed (invalid_request): Invalid redirect_uri',
    );
    expect(location.href).toBe('http://localhost:3001/');
  });
});
