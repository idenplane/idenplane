import type { INestApplication } from '@nestjs/common';
import { decodeJwt } from 'jose';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { Browser } from './helpers/browser';
import { userTokens } from './helpers/user-tokens';

describe('RP-initiated logout events (e2e)', () => {
  const realm = 'e2e-logout-events';
  const logout = `/realms/${realm}/protocol/openid-connect/logout`;
  const fallback = `/realms/${realm}/login?error=msgLogoutReturnFailed`;
  let ctx: TestContext;
  let app: INestApplication<App>;
  let seeded: SeededRealm;

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    seeded = await ctx.seedTestRealm(realm);
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { eventsEnabled: true },
    });
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: realm } });
    await ctx.cleanup();
  });

  const errors = () =>
    request(app.getHttpServer())
      .get(`/api/v1/admin/realms/${realm}/events`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .query({ type: 'LOGOUT_ERROR', clientId: 'test-client' })
      .expect(200);

  it('records a refused GET with just client_id and no session', async () => {
    await request(app.getHttpServer())
      .get(logout)
      .query({
        client_id: 'test-client',
        post_logout_redirect_uri: 'https://app.example.com/\r\nwrong?code=hidden',
      })
      .expect(302)
      .expect('Location', fallback);

    const { body } = await errors();
    expect(body).toContainEqual(
      expect.objectContaining({
        type: 'LOGOUT_ERROR',
        clientId: 'test-client',
        sessionId: null,
        error: 'invalid_post_logout_redirect_uri',
        details: {
          post_logout_redirect_uri: 'https://app.example.com/wrong?code=[REDACTED]',
        },
      }),
    );
  });

  it('records a refused form POST with the hint client and still ends both sessions', async () => {
    const browser = new Browser(app);
    const tokens = await userTokens(app, { realm, scope: 'openid', browser });
    const sessionId = decodeJwt(tokens.id_token!)['sid'] as string;
    const uri = 'https://app.example.com/wrong-return';
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(true);
    const res = await browser.post(logout, {
      id_token_hint: tokens.id_token!,
      post_logout_redirect_uri: uri,
    });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(fallback);
    expect(browser.jar.has('IDENPLANE_SESSION')).toBe(false);
    expect(
      await ctx.prisma.session.findUnique({ where: { id: sessionId } }),
    ).toBeNull();

    const { body } = await errors();
    expect(body).toContainEqual(
      expect.objectContaining({
        type: 'LOGOUT_ERROR',
        clientId: 'test-client',
        sessionId,
        userId: seeded.user.id,
        error: 'invalid_post_logout_redirect_uri',
        details: { post_logout_redirect_uri: uri },
      }),
    );
  });
});
