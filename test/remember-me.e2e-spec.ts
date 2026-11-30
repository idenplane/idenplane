import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { authorizeUrl } from './helpers/auth-flow';

/**
 * "Remember me" on the hosted login: the realm's
 * `ssoSessionMaxLifespanRememberMe` and `ssoSessionIdleTimeoutRememberMe`.
 * Time is moved by rewriting a browser session's `last_activity_at`.
 */
describe('Remember me (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM = 'e2e-remember-me';
  const PASSWORD = 'TestPassword123!';
  const LIFESPAN = 1800;
  const REMEMBERED = 2592000;
  const http = () => request(app.getHttpServer());

  // Through the admin API, which drops the cached realm the other endpoints
  // read; a direct database write would not be seen.
  const setRealm = (body: object) =>
    http()
      .put(`/admin/realms/${REALM}`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send(body);

  /** The Set-Cookie line of the SSO cookie in a response. */
  const sessionCookie = (res: request.Response) => {
    const cookies = res.headers['set-cookie'] as unknown as
      string[] | undefined;
    const line = (cookies ?? []).find((c) =>
      c.startsWith('IDENPLANE_SESSION='),
    );
    expect(line).toBeDefined();
    return line as string;
  };

  const maxAgeOf = (cookie: string) => {
    const match = /;\s*Max-Age=(\d+)/i.exec(cookie);
    return match ? Number(match[1]) : undefined;
  };

  /** Signs in through the hosted login, with or without "remember me". */
  const signIn = async (rememberMe: boolean) => {
    const browser = new Browser(app);
    const page = await browser.get(`/realms/${REALM}/login`);
    expect(page.status).toBe(200);
    const form: Record<string, string> = {
      username: 'testuser',
      password: PASSWORD,
      _csrf: csrfFrom(page.text),
    };
    if (rememberMe) form['rememberMe'] = 'on';
    const res = await browser.post(`/realms/${REALM}/login`, form);
    expect(res.status).toBe(302);
    const session = await ctx.prisma.loginSession.findFirstOrThrow({
      where: { userId: seeded.user.id },
      orderBy: { createdAt: 'desc' },
    });
    return { browser, session, cookie: sessionCookie(res) };
  };

  /** Seconds from the session's creation to its expiry. */
  const lifetimeOf = (session: { createdAt: Date; expiresAt: Date }) =>
    Math.round(
      (session.expiresAt.getTime() - session.createdAt.getTime()) / 1000,
    );

  /** Moves a browser session's last use `seconds` into the past. */
  const idleFor = (sessionId: string, seconds: number) =>
    ctx.prisma.$executeRaw`
      UPDATE login_sessions
         SET last_activity_at = now() AT TIME ZONE 'UTC'
                                - make_interval(secs => ${seconds})
       WHERE id = ${sessionId}`;

  /** A silent authorization request with the browser's SSO cookie. */
  const silentAuthorize = async (browser: Browser) => {
    const res = await browser.get(authorizeUrl(REALM, { prompt: 'none' }));
    expect(res.status).toBe(302);
    return new URL(res.headers['location'] as string).searchParams;
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    useThemeViews(app);
    seeded = await ctx.seedTestRealm(REALM);
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: {
        bruteForceEnabled: false,
        refreshTokenLifespan: LIFESPAN,
        maxSessionsPerUser: 0,
      },
    });
  }, 30_000);

  beforeEach(() =>
    setRealm({
      ssoSessionIdleTimeout: 0,
      ssoSessionMaxLifespanRememberMe: REMEMBERED,
      ssoSessionIdleTimeoutRememberMe: 0,
    }).expect(200),
  );

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  describe('the settings', () => {
    it('default to 30 days and the realm idle timeout for a new realm', async () => {
      const fresh = await ctx.seedTestRealm(`${REALM}-fresh`);
      try {
        const stored = await ctx.prisma.realm.findUniqueOrThrow({
          where: { id: fresh.realm.id },
        });
        expect(stored.ssoSessionMaxLifespanRememberMe).toBe(2592000);
        expect(stored.ssoSessionIdleTimeoutRememberMe).toBe(0);
      } finally {
        await ctx.prisma.realm.delete({ where: { id: fresh.realm.id } });
      }
    });

    it('are set through the admin API', async () => {
      await setRealm({
        ssoSessionMaxLifespanRememberMe: 1209600,
        ssoSessionIdleTimeoutRememberMe: 86400,
      }).expect(200);
      const realm = await http()
        .get(`/admin/realms/${REALM}`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .expect(200);
      const body = realm.body as {
        ssoSessionMaxLifespanRememberMe: number;
        ssoSessionIdleTimeoutRememberMe: number;
      };
      expect(body.ssoSessionMaxLifespanRememberMe).toBe(1209600);
      expect(body.ssoSessionIdleTimeoutRememberMe).toBe(86400);
      await setRealm({ ssoSessionMaxLifespanRememberMe: -1 }).expect(400);
      await setRealm({ ssoSessionIdleTimeoutRememberMe: 30 }).expect(400);
    });
  });

  describe('signing in', () => {
    it('with "remember me" makes a remembered session and a cookie that lasts as long', async () => {
      const { session, cookie } = await signIn(true);
      expect(session.rememberMe).toBe(true);
      expect(Math.abs(lifetimeOf(session) - REMEMBERED)).toBeLessThanOrEqual(5);
      const maxAge = maxAgeOf(cookie);
      expect(maxAge).toBeDefined();
      expect(Math.abs((maxAge as number) - REMEMBERED)).toBeLessThanOrEqual(5);
    });

    it('without it makes a normal session and a browser-session cookie', async () => {
      const { session, cookie } = await signIn(false);
      expect(session.rememberMe).toBe(false);
      expect(Math.abs(lifetimeOf(session) - LIFESPAN)).toBeLessThanOrEqual(5);
      expect(maxAgeOf(cookie)).toBeUndefined();
    });

    it('with "remember me" in a realm that turns it off (0) makes a normal session', async () => {
      await setRealm({ ssoSessionMaxLifespanRememberMe: 0 }).expect(200);
      const { session, cookie } = await signIn(true);
      expect(session.rememberMe).toBe(false);
      expect(Math.abs(lifetimeOf(session) - LIFESPAN)).toBeLessThanOrEqual(5);
      expect(maxAgeOf(cookie)).toBeUndefined();
    });
  });

  describe('a remembered session', () => {
    it('goes by the realm idle timeout when its own is 0', async () => {
      await setRealm({ ssoSessionIdleTimeout: 600 }).expect(200);
      const { browser, session } = await signIn(true);
      await idleFor(session.id, 605);
      expect((await silentAuthorize(browser)).get('error')).toBe(
        'login_required',
      );
    });

    it('goes by its own idle timeout when set', async () => {
      await setRealm({
        ssoSessionIdleTimeout: 600,
        ssoSessionIdleTimeoutRememberMe: 86400,
      }).expect(200);

      const remembered = await signIn(true);
      await idleFor(remembered.session.id, 3600);
      expect(
        (await silentAuthorize(remembered.browser)).get('code'),
      ).toBeTruthy();

      const normal = await signIn(false);
      await idleFor(normal.session.id, 605);
      expect((await silentAuthorize(normal.browser)).get('error')).toBe(
        'login_required',
      );

      // Listed while used within its own timeout.
      const listed = await http()
        .get(`/admin/realms/${REALM}/users/${seeded.user.id}/sessions`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .expect(200);
      const ids = (listed.body as Array<{ id: string }>).map((s) => s.id);
      expect(ids).toContain(remembered.session.id);
      expect(ids).not.toContain(normal.session.id);
    });
  });
});
