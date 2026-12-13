import { expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/mocks/server';
import apiClient, { clearCredentials, setCredentials } from '../client';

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
