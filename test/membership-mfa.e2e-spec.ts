import request from 'supertest';
import * as OTPAuth from 'otpauth';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import {
  ACR,
  PASSWORD,
  REDIRECT_URI,
  authorizeUrl,
  codeFrom,
  createUser,
  enrolTotp,
  idTokenClaims,
} from './helpers/auth-flow';

describe('Group and effective realm-role MFA (e2e)', () => {
  const realm = 'e2e-membership-mfa';
  const base = `/realms/${realm}`;
  const admin = `/admin/realms/${realm}`;
  const setup = `${base}/account/totp-setup`;
  let ctx: TestContext;
  let realmId: string;
  const api = () => request(ctx.app.getHttpServer());
  const asAdmin = (req: request.Test) =>
    req.set('x-admin-api-key', TEST_ADMIN_API_KEY);

  beforeAll(async () => {
    ctx = await createTestApp();
    useThemeViews(ctx.app);
    realmId = (await ctx.seedTestRealm(realm)).realm.id;
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { id: realmId } });
    await ctx.cleanup();
  });

  const signIn = async (browser: Browser, username: string) => {
    const params = new URL(authorizeUrl(realm), REDIRECT_URI).searchParams;
    const page = await browser.get(`${base}/login?${params}`);
    return browser.post(`${base}/login`, {
      ...Object.fromEntries(params),
      username,
      password: PASSWORD,
      _csrf: csrfFrom(page.text),
    });
  };

  const addMember = (userId: string, groupId: string) =>
    asAdmin(api().put(`${admin}/users/${userId}/groups/${groupId}`)).expect(
      200,
    );

  it('goes directly to enrolment when an existing group starts requiring MFA', async () => {
    const member = await createUser(ctx.prisma, realmId, 'editor');
    const group = await asAdmin(api().post(`${admin}/groups`))
      .send({ name: 'editors' })
      .expect(201);
    await addMember(member.id, group.body.id as string);
    const browser = new Browser(ctx.app);
    codeFrom((await signIn(browser, member.username)).headers.location);
    const original = browser.jar.get('IDENPLANE_SESSION');
    await asAdmin(api().put(`${admin}/groups/${group.body.id}`))
      .send({ requireMfa: true })
      .expect(200);

    for (const url of [
      authorizeUrl(realm, { prompt: 'login' }),
      authorizeUrl(realm, { max_age: '0' }),
    ]) {
      const login = await browser.get(url);
      expect(login.headers.location).toContain(`${base}/login?`);
    }
    const start = await browser.get(authorizeUrl(realm));
    expect(start.headers.location).toContain(setup);
    const page = await browser.get(start.headers.location as string);
    const secret = /<code[^>]*>([A-Z2-7]+)<\/code>/.exec(page.text)?.[1];
    expect(secret).toBeTruthy();
    const totp = new OTPAuth.TOTP({
      secret: OTPAuth.Secret.fromBase32(secret as string),
    });
    const code = totp.generate();
    const activated = await browser.post(setup, {
      code,
      _csrf: csrfFrom(page.text),
    });
    const done = await browser.post(`${base}/mfa-enrollment/continue`, {
      _csrf: csrfFrom(activated.text),
    });
    expect(
      await idTokenClaims(ctx.app, realm, codeFrom(done.headers.location)),
    ).toMatchObject({
      acr: ACR.mfa,
      amr: ['pwd', 'otp'],
    });
    expect(browser.jar.get('IDENPLANE_SESSION')).toBe(original);
    const silent = await browser.get(authorizeUrl(realm, { prompt: 'none' }));
    codeFrom(silent.headers.location);

    const fresh = new Browser(ctx.app);
    const challenge = await signIn(fresh, member.username);
    expect(challenge.headers.location).toBe(`${base}/totp`);
    const form = await fresh.get(`${base}/totp`);
    const replay = await fresh.post(`${base}/totp`, {
      code,
      _csrf: csrfFrom(form.text),
    });
    expect(replay.headers.location).toContain(`${base}/totp?error=`);
    expect(fresh.jar.has('IDENPLANE_SESSION')).toBe(false);
  });

  it('steps up an older password session when the user joins managers and leaves other users alone', async () => {
    const member = await createUser(ctx.prisma, realmId, 'manager');
    const browser = new Browser(ctx.app);
    codeFrom((await signIn(browser, member.username)).headers.location);

    const created = await asAdmin(api().post(`${admin}/groups`))
      .send({ name: 'managers', requireMfa: true })
      .expect(201);
    expect(created.body.requireMfa).toBe(true);
    await addMember(member.id, created.body.id as string);
    const silent = await browser.get(authorizeUrl(realm, { prompt: 'none' }));
    expect(
      new URL(silent.headers.location as string).searchParams.get('error'),
    ).toBe('interaction_required');
    expect(browser.jar.has('IDENPLANE_MFA_ENROLLMENT')).toBe(false);

    const waiting = new Browser(ctx.app);
    const paused = await signIn(waiting, member.username);
    expect(paused.headers.location).toContain(setup);
    expect(waiting.jar.has('IDENPLANE_SESSION')).toBe(false);

    const other = await signIn(new Browser(ctx.app), 'testuser');
    const claims = await idTokenClaims(
      ctx.app,
      realm,
      codeFrom(other.headers.location),
    );
    expect(claims).toMatchObject({ acr: ACR.password, amr: ['pwd'] });

    const totp = await enrolTotp(
      ctx.app,
      ctx.prisma,
      member.id,
      realm,
      member.username,
    );
    const challenge = await browser.get(authorizeUrl(realm));
    expect(challenge.headers.location).toBe(`${base}/totp`);
    const form = await browser.get(`${base}/totp`);
    const answer = await browser.post(`${base}/totp`, {
      code: await totp.code(),
      _csrf: csrfFrom(form.text),
    });
    const code = codeFrom(answer.headers.location);
    expect(await idTokenClaims(ctx.app, realm, code)).toMatchObject({
      acr: ACR.mfa,
      amr: ['pwd', 'otp'],
    });

    const account = await browser.get(`${base}/account`);
    const disable = await browser.post(`${base}/account/totp-disable`, {
      currentPassword: PASSWORD,
      _csrf: csrfFrom(account.text),
    });
    expect(disable.headers.location).toContain('error=');
    expect(
      await ctx.prisma.userCredential.count({
        where: { userId: member.id, type: 'totp', verified: true },
      }),
    ).toBe(1);
  });

  it('inherits group policy and composite realm roles through a parent group', async () => {
    const user = await createUser(ctx.prisma, realmId, 'approver');
    const parent = await asAdmin(api().post(`${admin}/groups`))
      .send({ name: 'finance' })
      .expect(201);
    expect(parent.body.requireMfa).toBe(false);
    const group = `${admin}/groups/${parent.body.id}`;
    const child = await asAdmin(api().post(`${admin}/groups`))
      .send({ name: 'local', parentId: parent.body.id })
      .expect(201);
    await addMember(user.id, child.body.id as string);
    const login = () => signIn(new Browser(ctx.app), user.username);
    await asAdmin(api().put(group)).send({ requireMfa: true }).expect(200);
    expect((await login()).headers.location).toContain(setup);
    await asAdmin(api().put(group)).send({ requireMfa: false }).expect(200);
    const previous = new Browser(ctx.app);
    codeFrom((await signIn(previous, user.username)).headers.location);

    const role = await asAdmin(api().post(`${admin}/roles`))
      .send({ name: 'approve', requireMfa: true })
      .expect(201);
    expect(role.body.requireMfa).toBe(true);
    await asAdmin(api().post(`${admin}/roles`))
      .send({ name: 'bundle' })
      .expect(201);
    await asAdmin(api().post(`${admin}/roles/bundle/composites`))
      .send({ realmRoles: ['approve'] })
      .expect(200);
    await asAdmin(api().post(`${group}/role-mappings`))
      .send({ roleNames: ['bundle'] })
      .expect(201);
    const stepUp = await previous.get(authorizeUrl(realm));
    expect(stepUp.headers.location).toContain(setup);
    expect((await login()).headers.location).toContain(setup);
    await asAdmin(api().patch(`${admin}/roles/approve`))
      .send({ requireMfa: false })
      .expect(200);
    codeFrom((await login()).headers.location);
  });

  it('accepts booleans only and keeps the setting off client-role writes', async () => {
    await asAdmin(api().post(`${admin}/groups`))
      .send({ name: 'invalid', requireMfa: 'true' })
      .expect(400);
    await asAdmin(api().post(`${admin}/roles`))
      .send({ name: 'invalid', requireMfa: null })
      .expect(400);
    await asAdmin(api().post(`${admin}/clients/test-client/roles`))
      .send({ name: 'local', requireMfa: true })
      .expect(400);
  });
});
