import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createTestApp, type TestContext } from './setup';

/**
 * Continuous verification only re-evaluates sessions that have a
 * SessionRiskProfile. Since 0.17.0 AuthService.issueTokens creates one for
 * every new OAuth session in a realm with adaptive authentication on
 * (SessionRiskEnrollment). These tests sign in through the real token
 * endpoint and look for the row in `session_risk_profiles`.
 */
describe('Session risk profile at sign-in (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  const ON = 'e2e-risk-enroll-on';
  const OFF = 'e2e-risk-enroll-off';

  const signIn = (realm: string) =>
    request(app.getHttpServer())
      .post(`/realms/${realm}/protocol/openid-connect/token`)
      .type('form')
      .send({
        grant_type: 'password',
        client_id: 'test-client',
        client_secret: 'test-client-secret',
        username: 'testuser',
        password: 'TestPassword123!',
        scope: 'openid',
      })
      .expect(200);

  /** The session the latest sign-in of testuser in `realm` created. */
  const latestSession = async (realm: string) =>
    ctx.prisma.session.findFirstOrThrow({
      where: { user: { username: 'testuser', realm: { name: realm } } },
      orderBy: { createdAt: 'desc' },
    });

  /**
   * Enrollment is not awaited by the sign-in, so the row may land a moment
   * after the token response.
   */
  const waitForProfile = async (sessionId: string) => {
    for (let i = 0; i < 50; i++) {
      const profile = await ctx.prisma.sessionRiskProfile.findUnique({
        where: { sessionId },
      });
      if (profile) return profile;
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    await ctx.seedTestRealm(ON);
    await ctx.seedTestRealm(OFF);
    await ctx.prisma.realm.update({
      where: { name: ON },
      data: { adaptiveAuthEnabled: true, bruteForceEnabled: false },
    });
    await ctx.prisma.realm.update({
      where: { name: OFF },
      data: { adaptiveAuthEnabled: false, bruteForceEnabled: false },
    });
  }, 30_000);

  afterAll(async () => {
    // Sessions and their risk profiles go with the realm (cascade).
    for (const name of [ON, OFF]) {
      await ctx.prisma.realm.delete({ where: { name } }).catch(() => {});
    }
    await ctx.cleanup();
  });

  it('creates a risk profile for the new session when adaptive auth is on', async () => {
    await signIn(ON);
    const session = await latestSession(ON);
    const realm = await ctx.prisma.realm.findUniqueOrThrow({
      where: { name: ON },
    });

    const profile = await waitForProfile(session.id);

    expect(profile).not.toBeNull();
    expect(profile).toMatchObject({
      sessionId: session.id,
      realmId: realm.id,
      userId: session.userId,
      clientId: 'test-client',
      // Due at the scheduler's next run.
      nextEvaluationAt: null,
      terminateSession: false,
      stepUpRequired: false,
    });
    // The session itself records the same realm and client.
    expect(session.realmId).toBe(realm.id);
    expect(session.clientId).toBe('test-client');
  });

  it('creates one profile per session', async () => {
    await signIn(ON);
    const first = await latestSession(ON);
    await signIn(ON);
    const second = await latestSession(ON);
    expect(second.id).not.toBe(first.id);

    expect(await waitForProfile(first.id)).not.toBeNull();
    expect(await waitForProfile(second.id)).not.toBeNull();
  });

  it('creates no risk profile when adaptive auth is off', async () => {
    await signIn(OFF);
    const session = await latestSession(OFF);
    const realm = await ctx.prisma.realm.findUniqueOrThrow({
      where: { name: OFF },
    });

    // Give a (wrongly) started enrollment the time it would need.
    await new Promise((r) => setTimeout(r, 1000));

    expect(
      await ctx.prisma.sessionRiskProfile.findUnique({
        where: { sessionId: session.id },
      }),
    ).toBeNull();
    expect(
      await ctx.prisma.sessionRiskProfile.count({
        where: { realmId: realm.id },
      }),
    ).toBe(0);
  });
});
