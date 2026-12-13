import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';
import { TEST_REDIRECT_URI, userTokens } from './helpers/user-tokens';
import { IdenplaneClient } from '../packages/idenplane-js/src/client';

/**
 * Refresh-token rotation against a real database: one refresh token is
 * good for one refresh, even when it is presented several times at once,
 * and a refresh can neither widen the scope nor outlive the user.
 */
describe('Refresh token rotation (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  const REALM = 'e2e-refresh-rotation';
  const TOKEN = `/realms/${REALM}/protocol/openid-connect/token`;
  const client = {
    client_id: 'test-client',
    client_secret: 'test-client-secret',
  };

  const signIn = async () =>
    (await userTokens(app, { realm: REALM, scope: 'openid profile' }))
      .refresh_token as string;

  const refresh = (refresh_token: string, extra: Record<string, string> = {}) =>
    request(app.getHttpServer())
      .post(TOKEN)
      .type('form')
      .send({
        ...client,
        grant_type: 'refresh_token',
        refresh_token,
        ...extra,
      });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    await ctx.seedTestRealm(REALM);
    await ctx.prisma.realm.update({
      where: { name: REALM },
      data: { bruteForceEnabled: false },
    });
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('honours a refresh token once when it is presented five times at once', async () => {
    const rt = await signIn();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => refresh(rt)),
    );

    const ok = responses.filter((r) => r.status === 200);
    expect(ok.length).toBeLessThanOrEqual(1);
    expect(responses.filter((r) => r.status === 400)).toHaveLength(
      5 - ok.length,
    );
    // A reuse revokes the whole family, the winner's new token included.
    if (ok.length === 1) {
      const next = (ok[0].body as { refresh_token: string }).refresh_token;
      await refresh(next).expect(400);
    }
  });

  it('lets concurrent SDK refresh callers keep the rotated session', async () => {
    const clientId = 'sdk-public-client';
    await request(app.getHttpServer())
      .post(`/admin/realms/${REALM}/clients`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ clientId, clientType: 'PUBLIC', redirectUris: [TEST_REDIRECT_URI], grantTypes: ['authorization_code', 'refresh_token'] })
      .expect(201);
    const original = await userTokens(app, { realm: REALM, clientId, clientSecret: null });
    const sdk = new IdenplaneClient({
      url: 'http://localhost:3000', realm: REALM, clientId, redirectUri: TEST_REDIRECT_URI, autoRefresh: false,
    });
    sdk['storage'].set('access_token', original.access_token);
    sdk['storage'].set('refresh_token', original.refresh_token!);
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      const res = options?.method === 'POST'
        ? await request(app.getHttpServer()).post(path).type('form').send(String(options.body))
        : await request(app.getHttpServer()).get(path);
      return Response.json(res.body, { status: res.status });
    });
    try {
      const [first, second] = await Promise.all([sdk.refreshTokens(), sdk.refreshTokens()]);
      expect(second).toEqual(first);
      expect(first.refresh_token).not.toBe(original.refresh_token);
      expect(fetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
      await request(app.getHttpServer()).post(TOKEN).type('form').send({
        client_id: clientId, grant_type: 'refresh_token', refresh_token: first.refresh_token,
      }).expect(200);
    } finally {
      fetch.mockRestore();
    }
  });

  it('refuses a scope the token was not granted', async () => {
    const res = await refresh(await signIn(), {
      scope: 'openid profile email',
    });
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toBe('invalid_scope');
  });

  it('allows a narrower scope', async () => {
    await refresh(await signIn(), { scope: 'openid' }).expect(200);
  });

  it('refuses a refresh once the user is disabled', async () => {
    const rt = await signIn();
    await ctx.prisma.user.updateMany({
      where: { username: 'testuser', realm: { name: REALM } },
      data: { enabled: false },
    });
    try {
      const res = await refresh(rt);
      expect(res.status).toBe(400);
      expect((res.body as { error: string }).error).toBe('invalid_grant');
    } finally {
      await ctx.prisma.user.updateMany({
        where: { username: 'testuser', realm: { name: REALM } },
        data: { enabled: true },
      });
    }
  });
});
