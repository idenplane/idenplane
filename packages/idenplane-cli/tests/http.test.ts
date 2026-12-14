import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { HttpClient } from '../src/http.js';

function withMockedFetch(handler: typeof fetch, fn: () => Promise<void>): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return fn().finally(() => {
    globalThis.fetch = original;
  });
}

test('HttpClient.get: builds the URL with query params and returns the parsed body', async () => {
  let capturedUrl = '';
  await withMockedFetch(
    (async (url: string | URL) => {
      capturedUrl = url.toString();
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch,
    async () => {
      const client = new HttpClient({ serverUrl: 'http://x.local/', headers: {} });
      const result = await client.get<{ ok: boolean }>('/admin/realms', { search: 'a', skip: undefined as never });
      assert.equal(result.ok, true);
      assert.equal(capturedUrl, 'http://x.local/admin/realms?search=a');
    },
  );
});

test('HttpClient: returns undefined for a 204 response', async () => {
  await withMockedFetch(
    (async () => new Response(null, { status: 204 })) as typeof fetch,
    async () => {
      const client = new HttpClient({ serverUrl: 'http://x.local', headers: {} });
      const result = await client.delete('/admin/realms/r');
      assert.equal(result, undefined);
    },
  );
});

test('HttpClient: throws a chalk-colored error with the parsed message on a non-2xx response', async () => {
  await withMockedFetch(
    (async () =>
      new Response(JSON.stringify({ message: 'realm not found' }), {
        status: 404,
        statusText: 'Not Found',
      })) as typeof fetch,
    async () => {
      const client = new HttpClient({ serverUrl: 'http://x.local', headers: {} });
      await assert.rejects(client.get('/admin/realms/missing'), (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Error 404: realm not found/);
        return true;
      });
    },
  );
});

test('HttpClient: strips a trailing slash from serverUrl', async () => {
  let capturedUrl = '';
  await withMockedFetch(
    (async (url: string | URL) => {
      capturedUrl = url.toString();
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch,
    async () => {
      const client = new HttpClient({ serverUrl: 'http://x.local/', headers: {} });
      await client.get('/admin/realms');
      assert.equal(capturedUrl, 'http://x.local/admin/realms');
    },
  );
});

function captureWaits(t: TestContext): number[] {
  const waits: number[] = [];
  t.mock.method(globalThis, 'setTimeout', (callback: () => void, delay: number) => {
    waits.push(delay);
    queueMicrotask(callback);
  });
  return waits;
}

const rateLimited = (headers?: HeadersInit) => new Response(
  JSON.stringify({ message: 'Admin API key rate limit exceeded. Please slow down.' }),
  { status: 429, headers },
);

test('HttpClient retries 429 using Retry-After seconds, HTTP dates, and rate-limit reset times', async (t) => {
  const now = Date.UTC(2026, 11, 14);
  t.mock.method(Date, 'now', () => now);
  const waits = captureWaits(t);
  const responses = [
    rateLimited({ 'Retry-After': '2', 'X-RateLimit-Reset': String((now + 60_000) / 1_000) }),
    rateLimited({ 'Retry-After': new Date(now + 4_000).toUTCString() }),
    rateLimited({ 'Retry-After': 'invalid', 'X-RateLimit-Reset': String((now + 6_000) / 1_000) }),
    new Response(JSON.stringify({ created: true })),
  ];
  const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, _init: RequestInit) => responses.shift());
  const client = new HttpClient({ serverUrl: 'http://x.local', headers: { 'x-admin-api-key': 'example-key' } });
  const path = '/admin/realms';
  const body = { name: 'demo' };
  assert.deepEqual(await client.post(path, body), { created: true });
  assert.deepEqual(waits, [2_000, 4_000, 6_000]);
  assert.equal(fetch.mock.callCount(), 4);
  for (const call of fetch.mock.calls) {
    const [url, init] = call.arguments;
    assert.equal(url, `http://x.local${path}`);
    assert.equal(init.method, 'POST');
    assert.equal(init.body, JSON.stringify(body));
    assert.equal(new Headers(init.headers).get('x-admin-api-key'), 'example-key');
  }
});

test('HttpClient caps 429 retry attempts and keeps the server error', async (t) => {
  const waits = captureWaits(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => rateLimited());
  const client = new HttpClient({ serverUrl: 'http://x.local' });
  await assert.rejects(client.get('/admin/realms'), /Error 429: Admin API key rate limit exceeded/);
  assert.equal(fetch.mock.callCount(), 4);
  assert.deepEqual(waits, [500, 1_000, 2_000]);
});

test('HttpClient abandons 429 retries when the server delay exceeds the total wait budget', async (t) => {
  const waits = captureWaits(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => rateLimited({ 'Retry-After': '16' }));
  const client = new HttpClient({ serverUrl: 'http://x.local' });
  await assert.rejects(client.get('/admin/realms'), /Error 429: Admin API key rate limit exceeded/);
  assert.equal(fetch.mock.callCount(), 2);
  assert.deepEqual(waits, [16_000]);
});
