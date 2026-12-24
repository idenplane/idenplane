import { randomUUID } from 'node:crypto';
import request from 'supertest';
import * as OTPAuth from 'otpauth';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';
import { freshCode } from './helpers/totp';
import { AdminAuthService } from '../src/admin-auth/admin-auth.service';
import { CryptoService } from '../src/crypto/crypto.service';
import { BreachedPasswordService } from '../src/password-policy/breached-password.service';
import { proofFor } from '../src/admin-mfa/admin-mfa.service';

describe('Admin password change (e2e)', () => {
  const path = '/admin/auth/change-password';
  const currentPassword = 'Current-Admin-Sample-11!';
  const newPassword = 'Another-Admin-Sample-22!';
  const body = { currentPassword, newPassword };
  let ctx: TestContext;
  let realmId: string;
  let roleId: string;
  let originalHash: string;
  let user: { id: string; username: string };
  let restorePolicy: () => Promise<unknown>;

  const http = () => request(ctx.app.getHttpServer());
  const login = (password = currentPassword) =>
    http()
      .post('/admin/auth/login')
      .send({ username: user.username, password });
  const signIn = async () =>
    (await login().expect(200)).body.access_token as string;
  const change = (token: string, data = body) =>
    http().post(path).auth(token, { type: 'bearer' }).send(data);
  const me = (token: string) =>
    http().get('/admin/auth/me').auth(token, { type: 'bearer' });
  const refresh = (token: string) =>
    http().get('/admin/auth/refresh').set('Cookie', `admin_rt=${token}`);

  beforeAll(async () => {
    ctx = await createTestApp();
    const { id, roles, ...policy } = await ctx.prisma.realm.findUniqueOrThrow({
      where: { name: 'master' },
      select: {
        id: true,
        roles: {
          where: { name: 'view-only', clientId: null },
          select: { id: true },
        },
        passwordMinLength: true,
        passwordHistoryCount: true,
        passwordBreachCheck: true,
        passwordBreachMinCount: true,
        adminEventsEnabled: true,
        bruteForceEnabled: true,
        maxLoginFailures: true,
      },
    });
    realmId = id;
    roleId = roles[0].id;
    restorePolicy = () =>
      ctx.prisma.realm.update({ where: { id }, data: policy });
    await ctx.prisma.realm.update({
      where: { id },
      data: {
        passwordMinLength: 14,
        passwordHistoryCount: 3,
        passwordBreachCheck: true,
        passwordBreachMinCount: 2,
        adminEventsEnabled: false,
        bruteForceEnabled: true,
        maxLoginFailures: 2,
      },
    });
    originalHash = await ctx.app
      .get(CryptoService)
      .hashPassword(currentPassword);
  }, 120_000);

  beforeEach(async () => {
    jest
      .spyOn(ctx.app.get(BreachedPasswordService), 'breachCount')
      .mockResolvedValue(0);
    user = await ctx.prisma.user.create({
      data: {
        realmId,
        username: `change-pw-${randomUUID()}`,
        passwordHash: originalHash,
        userRoles: { create: { roleId } },
      },
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (!user) return;
    await ctx.prisma.loginFailure.deleteMany({ where: { userId: user.id } });
    await ctx.prisma.user.deleteMany({ where: { id: user.id } });
  });

  afterAll(async () => {
    try {
      if (restorePolicy) await restorePolicy();
    } finally {
      await ctx?.cleanup();
    }
  });

  it('documents only bearer authentication and two write-only fields', async () => {
    const { body: api } = await http().get('/api-json').expect(200);
    expect(api.paths[path].post.security).toEqual([{ bearer: [] }]);
    const schema = api.components.schemas.AdminChangePasswordDto;
    expect(schema.required).toEqual(['currentPassword', 'newPassword']);
    expect(Object.keys(schema.properties)).toEqual(schema.required);
    for (const field of schema.required) {
      expect(schema.properties[field]).toMatchObject({
        format: 'password',
        writeOnly: true,
      });
    }
  });

  it('requires a user session, refuses API keys and rejects an explicit target', async () => {
    await http().post(path).send(body).expect(401);
    const denied = await http()
      .post(path)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send(body)
      .expect(403);
    expect(denied.body.message).toMatch(/API key/);
    const keySession = await http()
      .post('/admin/auth/login-with-api-key')
      .send({ apiKey: TEST_ADMIN_API_KEY })
      .expect(200);
    await change(keySession.body.access_token).expect(403);
    const token = await signIn();
    await http()
      .post(path)
      .auth(token, { type: 'bearer' })
      .send({ ...body, userId: randomUUID() })
      .expect(400);
    await change(token, { ...body, currentPassword: '' }).expect(400);
    await change(token, { ...body, newPassword: 'a'.repeat(1025) }).expect(400);
  });

  it('keeps the versioned route closed until required MFA enrolment', async () => {
    const token = await signIn();
    jest.replaceProperty(process, 'env', {
      ...process.env,
      ADMIN_MFA_REQUIRED: 'true',
    });
    const refused = await http()
      .post(`/api/v1${path}`)
      .auth(token, { type: 'bearer' })
      .send(body)
      .expect(403);
    expect(refused.body.code).toBe('admin_mfa_enrolment_required');
  });

  it('counts wrong passwords against the sign-in lock and keeps the session', async () => {
    const token = await signIn();
    for (let i = 0; i < 2; i++) {
      const result = await change(token, {
        ...body,
        currentPassword: 'incorrect',
      }).expect(400);
      expect(result.body.code).toBe('incorrect_current_password');
    }
    await change(token).expect(429);
    await login().expect(429);
    await me(token).expect(200);
  });

  it('enforces the master policy and breach threshold without replacing the password', async () => {
    const token = await signIn();
    const short = await change(token, { ...body, newPassword: 'short' }).expect(
      400,
    );
    expect(short.body).toMatchObject({
      code: 'password_policy',
      violations: expect.arrayContaining(['minLength']),
      minLength: 14,
    });
    const breaches = jest.mocked(
      ctx.app.get(BreachedPasswordService).breachCount,
    );
    expect(breaches).not.toHaveBeenCalled();
    breaches.mockResolvedValueOnce(2);
    const rejected = await change(token).expect(400);
    expect(rejected.body.violations).toEqual(['breached']);
    await change(token, {
      currentPassword,
      newPassword: currentPassword,
    }).expect(400);
    await me(token).expect(200);
    await login().expect(200);
  });

  it('rotates this session, ends other sessions and refresh tokens, and remembers the old password', async () => {
    const token = await signIn();
    const other = await signIn();
    const expiresAt = new Date(Date.now() + 60_000);
    const userId = user.id;
    await ctx.prisma.loginSession.create({
      data: { realmId, userId, tokenHash: randomUUID(), expiresAt },
    });
    const session = await ctx.prisma.session.create({
      data: {
        userId,
        realmId,
        expiresAt,
        refreshTokens: {
          create: [false, true].map((isOffline) => ({
            isOffline,
            tokenHash: randomUUID(),
            expiresAt,
          })),
        },
      },
    });

    const result = await change(token).expect(200);
    const replacement = result.body.access_token as string;
    expect(replacement).not.toBe(token);
    expect(result.headers['set-cookie'][0]).toContain(
      `admin_rt=${replacement};`,
    );
    expect(result.headers['set-cookie'][0]).toContain('HttpOnly');
    await me(replacement).expect(200);
    await refresh(replacement).expect(200);
    for (const old of [token, other]) {
      await me(old).expect(401);
      await refresh(old).expect(401);
    }
    expect(
      await ctx.prisma.refreshToken.count({
        where: { sessionId: session.id, revoked: false },
      }),
    ).toBe(0);
    expect(await ctx.prisma.session.count({ where: { userId } })).toBe(0);
    expect(await ctx.prisma.loginSession.count({ where: { userId } })).toBe(0);
    const event = await ctx.prisma.adminEvent.findFirstOrThrow({
      where: {
        realmId,
        adminUserId: userId,
        resourcePath: `admin-accounts/${userId}/password`,
      },
      omit: { seq: true },
    });
    expect(event).toMatchObject({
      operationType: 'UPDATE',
      resourceType: 'USER',
      representation: { action: 'change-password' },
      ipAddress: expect.any(String),
    });
    const audit = JSON.stringify(event);
    for (const secret of [
      currentPassword,
      newPassword,
      originalHash,
      token,
      replacement,
    ]) {
      expect(audit).not.toContain(secret);
    }
    const reused = await change(replacement, {
      currentPassword: newPassword,
      newPassword: currentPassword,
    }).expect(400);
    expect(reused.body.code).toBe('password_reused');
    await login().expect(401);
    await login(newPassword).expect(200);
  });

  async function enrolTotp(token: string) {
    const setup = await http()
      .post('/admin/auth/mfa/totp')
      .auth(token, { type: 'bearer' })
      .expect(200);
    const totp = new OTPAuth.TOTP({
      secret: OTPAuth.Secret.fromBase32(setup.body.secret),
    });
    return http()
      .post('/admin/auth/mfa/totp/activate')
      .auth(token, { type: 'bearer' })
      .send({ code: await freshCode(totp) })
      .expect(200);
  }

  it('keeps the new session valid through a first MFA enrolment', async () => {
    const changed = await change(await signIn()).expect(200);
    const enrolled = await enrolTotp(changed.body.access_token);
    const result = await me(enrolled.body.access_token).expect(200);
    expect(result.body.mfa.verified).toBe(true);
    await refresh(changed.body.access_token).expect(401);
  });

  it('requires recent MFA once enrolled, preserves its age and ends pending sign-ins', async () => {
    const enrolled = await enrolTotp(await signIn());
    const pending = await login().expect(200);
    const stale = await ctx.app
      .get(AdminAuthService)
      .issueAdminToken(user, ['view-only'], {
        ...proofFor('totp'),
        authTime: Math.floor(Date.now() / 1000) - 901,
      });
    const refused = await change(stale.access_token).expect(403);
    expect(refused.body.code).toBe('admin_recent_mfa_required');
    const verified = await http()
      .post('/admin/auth/step-up')
      .auth(stale.access_token, { type: 'bearer' })
      .send({ method: 'recovery', code: enrolled.body.recoveryCodes[0] })
      .expect(200);
    const before = await me(verified.body.access_token).expect(200);
    const changed = await change(verified.body.access_token).expect(200);
    const after = await me(changed.body.access_token).expect(200);
    expect(after.body.mfa).toEqual(before.body.mfa);
    await http()
      .post('/admin/auth/login/mfa')
      .send({
        mfa_token: pending.body.mfa_token,
        method: 'recovery',
        code: enrolled.body.recoveryCodes[1],
      })
      .expect(401);
  });

  it('shares the per-IP sign-in budget', async () => {
    const token = await signIn();
    jest.replaceProperty(process, 'env', {
      ...process.env,
      ADMIN_IP_RL_PER_HOUR: '1',
    });
    await change(token).expect(429);
    await me(token).expect(200);
  });
});
