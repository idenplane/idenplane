import { describe, it, expect, vi } from 'vitest';
import { createAuthMiddleware } from '../middleware.js';

// ── Helpers ──────────────────────────────────────────────────────

/** Build a minimal JWT with the given `exp` (unix seconds). */
function makeToken(exp: number): string {
  const header = btoa(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const payload = btoa(JSON.stringify({ sub: 'user-1', exp }))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${payload}.sig`;
}

const FUTURE_TOKEN = makeToken(Math.floor(Date.now() / 1000) + 3600);
const EXPIRED_TOKEN = makeToken(Math.floor(Date.now() / 1000) - 3600);

function makeRequest(overrides: {
  pathname?: string;
  authHeader?: string | null;
  cookieValue?: string | null;
}) {
  const pathname = overrides.pathname ?? '/dashboard';
  return {
    nextUrl: { pathname, searchParams: new URLSearchParams() },
    url: `http://localhost${pathname}`,
    headers: {
      get: (name: string) =>
        name === 'authorization' ? (overrides.authHeader ?? null) : null,
    },
    cookies: {
      get: (name: string) =>
        overrides.cookieValue && name === 'idenplane_access_token'
          ? { value: overrides.cookieValue }
          : undefined,
    },
  };
}

function makeNextResponse() {
  const redirectUrls: string[] = [];

  const NextResponse = {
    redirect: vi.fn((url: URL | string) => {
      redirectUrls.push(url.toString());
      return new Response(null, { status: 302, headers: { Location: url.toString() } });
    }),
    next: vi.fn(() => {
      return new Response(null, { status: 200 });
    }),
    get redirectUrls() {
      return redirectUrls;
    },
  };

  return NextResponse;
}

// ── Tests ─────────────────────────────────────────────────────────

describe('createAuthMiddleware config validation', () => {
  const base = { realm: 'test', clientId: 'test-app' };

  it('allows http:// for localhost', () => {
    expect(() => createAuthMiddleware({ ...base, serverUrl: 'http://localhost:3000' })).not.toThrow();
  });

  it('accepts https:// URLs', () => {
    expect(() => createAuthMiddleware({ ...base, serverUrl: 'https://auth.example.com' })).not.toThrow();
  });

  it('rejects http:// for a non-loopback host', () => {
    expect(() => createAuthMiddleware({ ...base, serverUrl: 'http://auth.example.com' })).toThrow(/insecure/i);
  });

  it('allows http:// for a non-loopback host with allowInsecureHttp: true', () => {
    expect(() =>
      createAuthMiddleware({ ...base, serverUrl: 'http://auth.example.com', allowInsecureHttp: true }),
    ).not.toThrow();
  });
});

describe('createAuthMiddleware', () => {
  const config = {
    serverUrl: 'http://localhost:3000',
    realm: 'test',
    clientId: 'test-app',
    protectedPaths: ['/dashboard', '/api/protected'],
    loginPath: '/login',
  };

  it('passes through non-protected paths without checking tokens', async () => {
    const middleware = createAuthMiddleware(config);
    const req = makeRequest({ pathname: '/about', authHeader: null, cookieValue: null });
    const NR = makeNextResponse();

    await middleware(req as never, NR);

    expect(NR.next).toHaveBeenCalled();
    expect(NR.redirect).not.toHaveBeenCalled();
  });

  it.each([
    ['/', '/'],
    ['/login', '/login'],
    ['/login/', '/login'],
    ['/login/callback', '/login'],
    ['/login', '/login/'],
    ['/login/callback', '/login/'],
  ])('allows protected %s when loginPath is %s', async (pathname, loginPath) => {
    const middleware = createAuthMiddleware({ ...config, loginPath, protectedPaths: [pathname] });
    const NR = makeNextResponse();

    await middleware(makeRequest({ pathname }), NR);

    expect(NR.next).toHaveBeenCalled();
    expect(NR.redirect).not.toHaveBeenCalled();
  });

  it.each([
    ['/dashboard', '/login'],
    ['/dashboard', '/'],
    ['/login-admin', '/login'],
    ['/loginfoo', '/login'],
    ['/login-admin', '/login/'],
  ])('redirects protected %s to %s without a token', async (pathname, loginPath) => {
    const middleware = createAuthMiddleware({ ...config, loginPath, protectedPaths: [pathname] });
    const NR = makeNextResponse();

    await middleware(makeRequest({ pathname }), NR);

    expect(NR.redirectUrls).toEqual([
      `http://localhost${loginPath}?next=${encodeURIComponent(pathname)}`,
    ]);
  });

  it('allows a request with a valid Bearer token', async () => {
    const middleware = createAuthMiddleware(config);
    const req = makeRequest({
      pathname: '/dashboard',
      authHeader: `Bearer ${FUTURE_TOKEN}`,
      cookieValue: null,
    });
    const NR = makeNextResponse();

    await middleware(req as never, NR);

    expect(NR.next).toHaveBeenCalled();
    expect(NR.redirect).not.toHaveBeenCalled();
  });

  it('redirects when Bearer token is expired', async () => {
    const middleware = createAuthMiddleware(config);
    const req = makeRequest({
      pathname: '/dashboard',
      authHeader: `Bearer ${EXPIRED_TOKEN}`,
      cookieValue: null,
    });
    const NR = makeNextResponse();

    await middleware(req as never, NR);

    expect(NR.redirect).toHaveBeenCalled();
  });

  it.each([
    ['/api/protected/data', '/login'],
    ['/dashboard', '/'],
  ])('allows %s with a valid auth cookie when loginPath is %s', async (pathname, loginPath) => {
    const middleware = createAuthMiddleware({ ...config, loginPath });
    const req = makeRequest({ pathname, cookieValue: FUTURE_TOKEN });
    const NR = makeNextResponse();

    await middleware(req, NR);

    expect(NR.next).toHaveBeenCalled();
    expect(NR.redirect).not.toHaveBeenCalled();
  });

  it('redirects when the auth cookie is expired', async () => {
    const middleware = createAuthMiddleware(config);
    const req = makeRequest({
      pathname: '/dashboard',
      authHeader: null,
      cookieValue: EXPIRED_TOKEN,
    });
    const NR = makeNextResponse();

    await middleware(req as never, NR);

    expect(NR.redirect).toHaveBeenCalled();
  });

  it('respects a custom cookie name', async () => {
    const middleware = createAuthMiddleware({ ...config, cookieName: 'my_token' });
    const req = {
      nextUrl: { pathname: '/dashboard', searchParams: new URLSearchParams() },
      url: 'http://localhost/dashboard',
      headers: { get: () => null },
      cookies: {
        get: (name: string) =>
          name === 'my_token' ? { value: FUTURE_TOKEN } : undefined,
      },
    };
    const NR = makeNextResponse();

    await middleware(req as never, NR);

    expect(NR.next).toHaveBeenCalled();
  });
});
