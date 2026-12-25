import { expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/mocks/server';
import apiClient, { clearCredentials, hasCredentials, isAuthInterruption, setCredentials } from '../client';

it.each(['/console/realms/acme/users', '/console/login', '/console/login/'])('owns an expired 401 only outside login on %s', async (pathname) => {
  const location = { pathname, search: '?page=2', hash: '#details', href: '' };
  const error = { response: { status: 401 } };
  vi.stubGlobal('window', { location });
  setCredentials({ apiKey: 'sample-key' });
  try {
    await expect(apiClient.get('/realms', { adapter: async () => { throw error; } })).rejects.toBe(error);
    const redirecting = !pathname.startsWith('/console/login');
    expect(isAuthInterruption(error)).toBe(redirecting);
    expect(hasCredentials()).toBe(!redirecting);
    if (redirecting) {
      const second = { response: { status: 401 } };
      await expect(apiClient.get('/realms', { adapter: async () => { throw second; } })).rejects.toBe(second);
      expect(isAuthInterruption(second)).toBe(true);
      const url = new URL(location.href, 'https://console.invalid');
      expect(url.pathname).toBe('/console/login');
      expect(url.searchParams.get('expired')).toBe('1');
      expect(url.searchParams.get('returnTo')).toBe(pathname + '?page=2#details');
      expect(url.href).not.toContain('sample-key');
    } else {
      expect(location.href).toBe('');
    }
  } finally {
    clearCredentials();
    vi.unstubAllGlobals();
  }
});

it('recovers a request after another tab renewed the cookie', async () => {
  const sent: Array<string | null> = [];
  server.use(
    http.get('/admin/realms', ({ request }) => {
      const bearer = request.headers.get('authorization');
      sent.push(bearer);
      return bearer === 'Bearer updated'
        ? HttpResponse.json([])
        : new HttpResponse(null, { status: 401 });
    }),
    http.get('/admin/auth/refresh', () => HttpResponse.json({ access_token: 'updated' })),
  );
  setCredentials({ token: 'stale' });
  try {
    await expect(apiClient.get('/realms')).resolves.toMatchObject({ data: [] });
    expect(sent).toEqual(['Bearer stale', 'Bearer updated']);
  } finally {
    clearCredentials();
  }
});

it.each([200, 401])('retries with the step-up bearer when an in-flight refresh returns %i', async (status) => {
  const sent: Array<string | null> = [];
  server.use(
    http.get('/admin/realms', ({ request }) => {
      const bearer = request.headers.get('authorization');
      sent.push(bearer);
      return bearer === 'Bearer stepped-up'
        ? HttpResponse.json([])
        : new HttpResponse(null, { status: 401 });
    }),
    http.get('/admin/auth/refresh', () => {
      setCredentials({ token: 'stepped-up' });
      return status === 200
        ? HttpResponse.json({ access_token: 'stale-refresh' })
        : new HttpResponse(null, { status });
    }),
  );

  setCredentials({ token: 'stale' });
  try {
    await expect(apiClient.get('/realms')).resolves.toMatchObject({ data: [] });
    expect(sent).toEqual(['Bearer stale', 'Bearer stepped-up']);
  } finally {
    clearCredentials();
  }
});
