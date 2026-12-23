import { createHash } from 'node:crypto';
import { decodeJwt } from 'jose';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';
import { TEST_REDIRECT_URI, userTokens } from './helpers/user-tokens';
import { IdenplaneClient } from '../packages/idenplane-js/src/client';

/**
 * Refresh-token rotation, concurrent retries and session revocation against
 * a real database.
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

  const graceKey = 'REFRESH_TOKEN_REUSE_GRACE_SECONDS';
  let previousGrace: string | undefined;

  beforeEach(() => {
    previousGrace = process.env[graceKey];
    process.env[graceKey] = '0';
  });

  afterEach(() => {
    if (previousGrace === undefined) delete process.env[graceKey];
    else process.env[graceKey] = previousGrace;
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

  it('issues two valid pairs for concurrent refreshes within the grace window', async () => {
    process.env[graceKey] = '10';
    const rt = await signIn();
    const [first, second] = await Promise.all([
      refresh(rt).expect(200),
      refresh(rt).expect(200),
    ]);

    expect(first.body.refresh_token).not.toBe(second.body.refresh_token);
    const sid = decodeJwt(first.body.access_token)['sid'];
    expect(sid).toEqual(expect.any(String));
    expect(decodeJwt(second.body.access_token)['sid']).toBe(sid);
    await refresh(first.body.refresh_token).expect(200);
    await refresh(second.body.refresh_token).expect(200);
  });

  it('does not move the original window on retry and ends the session after it closes', async () => {
    process.env[graceKey] = '10';
    const rt = await signIn();
    const first = await refresh(rt).expect(200);
    const tokenHash = createHash('sha256').update(rt).digest('hex');
    const original = await ctx.prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash },
    });
    expect(original.rotatedAt).toBeInstanceOf(Date);

    const retry = await refresh(rt).expect(200);
    const stored = await ctx.prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash },
    });
    expect(stored.rotatedAt).toEqual(original.rotatedAt);

    await ctx.prisma.refreshToken.update({
      where: { tokenHash },
      data: { rotatedAt: new Date(Date.now() - 11_000) },
    });
    const reuse = await refresh(rt).expect(400);
    expect(reuse.body.error).toBe('invalid_grant');
    await refresh(first.body.refresh_token).expect(400);
    await refresh(retry.body.refresh_token).expect(400);
  });

  it('refuses a grace-window retry after the new token is explicitly revoked', async () => {
    process.env[graceKey] = '60';
    const original = await signIn();
    const rotated = await refresh(original).expect(200);

    await request(app.getHttpServer())
      .post(`/realms/${REALM}/protocol/openid-connect/revoke`)
      .type('form')
      .send({
        ...client,
        token: rotated.body.refresh_token,
        token_type_hint: 'refresh_token',
      })
      .expect(200);
    const sid = decodeJwt(rotated.body.access_token)['sid'] as string;
    expect(
      await ctx.prisma.session.findUnique({ where: { id: sid } }),
    ).not.toBeNull();

    const refused = await refresh(original).expect(400);
    expect(refused.body.error).toBe('invalid_grant');
    expect(
      await ctx.prisma.session.findUnique({ where: { id: sid } }),
    ).toBeNull();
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

  it('keeps an empty grant through introspection and rotation', async () => {
    const original = await userTokens(app, {
      realm: REALM,
      scope: 'unknown-permission',
    });
    expect(original).not.toHaveProperty('scope');
    expect(original.refresh_token).toBeDefined();
    for (const token of [original.access_token, original.refresh_token]) {
      const info = await request(app.getHttpServer())
        .post(`${TOKEN}/introspect`)
        .type('form')
        .send({ ...client, token })
        .expect(200);
      expect(info.body.active).toBe(true);
      expect(info.body).not.toHaveProperty('scope');
    }

    const rotated = await refresh(original.refresh_token!).expect(200);
    expect(rotated.body).not.toHaveProperty('scope');
    expect(decodeJwt(rotated.body.access_token)).not.toHaveProperty('scope');
    const widened = await refresh(rotated.body.refresh_token, {
      scope: 'openid',
    }).expect(400);
    expect(widened.body.error).toBe('invalid_scope');
  });

  it('refuses an older empty grant that already names a resource', async () => {
    const rt = await signIn();
    const tokenHash = createHash('sha256').update(rt).digest('hex');
    // Reproduce a refresh token issued before resource grants needed scopes.
    await ctx.prisma.refreshToken.update({
      where: { tokenHash },
      data: { scope: '', resource: ['https://api.example.com'] },
    });

    const denied = await refresh(rt).expect(400);
    expect(denied.body.error).toBe('invalid_scope');
    expect(denied.body).not.toHaveProperty('access_token');
    const stored = await ctx.prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash },
    });
    expect(stored.revoked).toBe(false);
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
