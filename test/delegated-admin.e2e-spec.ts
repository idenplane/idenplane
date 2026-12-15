import { createHash, randomUUID } from 'node:crypto';
import { decodeJwt } from 'jose';
import request from 'supertest';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { ACR, createUser, enrolTotp, PASSWORD } from './helpers/auth-flow';
import { createTestApp, type TestContext } from './setup';

describe('Delegated admin API (e2e)', () => {
  const suffix = randomUUID();
  const clientId = `mcp-${suffix}`;
  const otherRealm = `e2e-mcp-${suffix}`;
  const audience = `admin-api-${suffix}`;
  const grant = 'urn:ietf:params:oauth:grant-type:token-exchange';
  const resource = `https://auth.example.com/mcp/${suffix}`;
  const redirect = 'https://claude.ai/api/mcp/auth_callback';
  const registration = '/realms/master/clients-registrations/openid-connect';
  const protocol = '/realms/master/protocol/openid-connect';
  const metadata = '/.well-known/oauth-authorization-server/realms/master';
  const secret = randomUUID();
  const env = {
    MCP_REMOTE_ENABLED: 'true',
    MCP_PUBLIC_URL: resource,
    MCP_SERVER_CLIENT_SECRET: secret,
    MCP_ADMIN_API_AUDIENCE: audience,
    MCP_SERVER_CLIENT_ID: clientId,
    MCP_REDIRECT_HOSTS: 'claude.ai',
    MCP_ACCESS_TOKEN_TTL: '420',
    ADMIN_MFA_REQUIRED: 'true',
  };
  const saved = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
  let appId: string;
  let claudeId: string;
  let adminBrowser: Browser;
  let admin: string;
  let refresh: string;
  let ctx: TestContext;
  let masterId: string;
  let userId: string;
  let subject: string;
  let token: string;
  const http = () => request(ctx.app.getHttpServer());
  const get = (path: string) =>
    http().get(path).set('authorization', `Bearer ${token}`);

  async function authorize(
    browser: Browser,
    scope: string,
    { includeResource = true, connectorId = appId } = {},
  ) {
    const verifier = randomUUID() + randomUUID();
    const query = new URLSearchParams({
      client_id: connectorId,
      redirect_uri: redirect,
      response_type: 'code',
      scope,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      state: suffix,
    });
    if (includeResource) query.set('resource', resource);
    const auth = await browser.get(`${protocol}/auth?${query}`);
    expect(auth.status).toBe(302);
    return { auth, verifier };
  }

  async function signIn(username: string, includeResource = true) {
    const browser = new Browser(ctx.app);
    const { auth, verifier } = await authorize(
      browser,
      'idenplane-mcp:write offline_access openid',
      { includeResource },
    );
    const login = await browser.get(auth.headers.location as string);
    const form: Record<string, string> = {
      username,
      password: PASSWORD,
      _csrf: csrfFrom(login.text),
    };
    for (const [, name, value] of login.text.matchAll(
      /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
    )) {
      // Decode `&amp;` last, so `&amp;#x3D;` stays the literal text `&#x3D;`.
      form[name] = value.replaceAll('&#x3D;', '=').replaceAll('&amp;', '&');
    }
    const challenge = await browser.post('/realms/master/login', form);
    return { browser, challenge, verifier };
  }

  async function consentCode(
    browser: Browser,
    location: string,
    scope: string,
    name: string,
  ) {
    expect(location).toContain('/realms/master/consent?req=');
    const consent = await browser.get(location);
    expect(consent.text).toContain(name);
    expect(consent.text).toContain('send you back to claude.ai');
    expect(consent.text).not.toContain('offline_access');
    expect(consent.text).toContain(
      scope === 'idenplane-mcp:write'
        ? 'See and change users, groups, roles'
        : 'See users, groups, roles',
    );
    const approved = await browser.post('/realms/master/consent', {
      action: 'grant',
      _csrf: csrfFrom(consent.text),
      auth_req_id: /name="auth_req_id" value="([^"]+)"/.exec(consent.text)![1],
    });
    const callback = new URL(approved.headers.location as string);
    expect(callback.origin + callback.pathname).toBe(redirect);
    expect(callback.searchParams.get('state')).toBe(suffix);
    const code = callback.searchParams.get('code');
    expect(code).toBeTruthy();
    return code!;
  }

  async function approve(
    browser: Browser,
    location: string,
    verifier: string,
    scope: string,
  ) {
    const code = await consentCode(
      browser,
      location,
      scope,
      'Example assistant',
    );
    const tokens = await http()
      .post(`${protocol}/token`)
      .type('form')
      .send({
        client_id: appId,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirect,
        code_verifier: verifier,
        resource,
      })
      .expect(200);
    expect(tokens.body).toMatchObject({
      expires_in: 420,
      scope,
      refresh_token: expect.any(String),
    });
    expect(tokens.body.id_token).toBeUndefined();
    const claims = decodeJwt(tokens.body.access_token);
    expect(claims['scope']).toBe(scope);
    for (const claim of [
      'preferred_username',
      'name',
      'email',
      'email_verified',
      'realm_access',
      'resource_access',
      'department',
    ]) {
      expect(claims).not.toHaveProperty(claim);
    }
    return tokens;
  }

  function exchangeForAdmin(subjectToken: string) {
    return http()
      .post(`${protocol}/token`)
      .auth(clientId, secret)
      .type('form')
      .send({
        grant_type: grant,
        subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        subject_token: subjectToken,
        audience,
      })
      .expect(200);
  }

  beforeAll(async () => {
    Object.assign(process.env, env);
    ctx = await createTestApp();
    useThemeViews(ctx.app);
    await ctx.seedTestRealm(otherRealm);
    const master = await ctx.prisma.realm.findUniqueOrThrow({
      where: { name: 'master' },
      include: { roles: true },
    });
    masterId = master.id;
    const role = master.roles.find(
      (r) => r.name === 'super-admin' && !r.clientId,
    )!;
    const user = await createUser(ctx.prisma, masterId, `admin-${suffix}`);
    userId = user.id;
    await ctx.prisma.customAttribute.create({
      data: {
        realmId: masterId,
        name: `department-${suffix}`,
        displayName: 'Department',
        mapToOidcClaim: 'department',
        userAttributes: { create: { userId, value: 'Operations' } },
      },
    });
    await ctx.prisma.userRole.create({ data: { userId, roleId: role.id } });
    const totp = await enrolTotp(
      ctx.app,
      ctx.prisma,
      userId,
      'master',
      user.username,
    );

    // Console sign-in first, with the previous period's code: the hosted
    // sign-in below uses the current one, and a code is refused when
    // replayed (the server also remembers used codes in memory).
    const first = await http()
      .post('/admin/auth/login')
      .send({ username: user.username, password: PASSWORD })
      .expect(200);
    const consoleLogin = await http()
      .post('/admin/auth/login/mfa')
      .send({
        mfa_token: first.body.mfa_token,
        method: 'totp',
        code: await totp.code(-1),
      })
      .expect(200);
    admin = consoleLogin.body.access_token as string;

    const discovery = await http().get(metadata).expect(200);
    const oidc = await http()
      .get('/realms/master/.well-known/openid-configuration')
      .expect(200);
    expect(discovery.body).toEqual(oidc.body);
    expect(discovery.body).toMatchObject({
      registration_endpoint: expect.stringContaining(registration),
      code_challenge_methods_supported: ['S256'],
      scopes_supported: expect.arrayContaining([
        'idenplane-mcp:read',
        'idenplane-mcp:write',
      ]),
    });
    await http()
      .get(`/.well-known/oauth-authorization-server/realms/${otherRealm}`)
      .expect(200);
    const registered = await http()
      .post(registration)
      .send({
        client_name: 'Example assistant',
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope:
          'openid profile offline_access idenplane-mcp:read idenplane-mcp:write',
      })
      .expect(201);
    expect(registered.body.client_secret).toBeUndefined();
    expect(registered.body.scope).toBe(
      'idenplane-mcp:read idenplane-mcp:write offline_access',
    );
    appId = registered.body.client_id as string;
    const { browser, challenge, verifier } = await signIn(user.username);
    adminBrowser = browser;
    expect(challenge.headers.location).toBe('/realms/master/totp');
    const otp = await browser.get('/realms/master/totp');
    const authenticated = await browser.post('/realms/master/totp', {
      code: await totp.code(),
      _csrf: csrfFrom(otp.text),
    });
    await approve(
      browser,
      authenticated.headers.location as string,
      verifier,
      'idenplane-mcp:write',
    );

    // Ask again with the same signed-in browser. Keep the rest of the
    // delegated-access and revocation checks on a read-only approval.
    const read = await authorize(
      browser,
      'idenplane-mcp:read offline_access openid profile email roles',
    );
    const tokens = await approve(
      browser,
      read.auth.headers.location as string,
      read.verifier,
      'idenplane-mcp:read',
    );
    subject = tokens.body.access_token as string;
    const claims = decodeJwt(subject);
    expect(claims).toMatchObject({
      aud: resource,
      azp: appId,
      sub: userId,
      scope: 'idenplane-mcp:read',
      acr: ACR.mfa,
      amr: ['pwd', 'otp'],
      auth_time: expect.any(Number),
    });
    expect(claims.exp! - claims.iat!).toBe(420);
    const rotated = await http()
      .post(`${protocol}/token`)
      .type('form')
      .send({
        grant_type: 'refresh_token',
        client_id: appId,
        refresh_token: tokens.body.refresh_token,
      })
      .expect(200);
    expect(rotated.body).toMatchObject({
      scope: 'idenplane-mcp:read',
      expires_in: 420,
    });
    expect(rotated.body.id_token).toBeUndefined();
    expect(decodeJwt(rotated.body.access_token)).toMatchObject({
      scope: 'idenplane-mcp:read',
      aud: resource,
      auth_time: claims['auth_time'],
    });
    refresh = rotated.body.refresh_token as string;
    expect(refresh).not.toBe(tokens.body.refresh_token);

    const exchange = await exchangeForAdmin(subject);
    token = exchange.body.access_token as string;
    const delegated = decodeJwt(token);
    expect(delegated).not.toHaveProperty('department');
    expect(delegated).toMatchObject({
      sub: userId,
      aud: audience,
      azp: clientId,
      mcp_client_id: appId,
      acr: claims['acr'],
      amr: claims['amr'],
      auth_time: claims['auth_time'],
      sid: claims['sid'],
      scope: 'idenplane-mcp:read',
    });
    expect(delegated.exp!).toBeLessThanOrEqual(claims.exp!);
  }, 60_000);

  afterAll(async () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (!ctx) return;
    await ctx.prisma.realm.deleteMany({ where: { name: otherRealm } });
    if (masterId) {
      await ctx.prisma.customAttribute.deleteMany({
        where: { realmId: masterId, name: `department-${suffix}` },
      });
      await ctx.prisma.client.deleteMany({
        where: {
          realmId: masterId,
          clientId: {
            in: [clientId, audience, appId, claudeId].filter(Boolean),
          },
        },
      });
    }
    if (userId) await ctx.prisma.user.delete({ where: { id: userId } });
    await ctx.cleanup();
  });

  it('requires both S256 PKCE and the registered Claude client secret', async () => {
    const registered = await http()
      .post(registration)
      .send({
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'client_secret_post',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        client_name: 'Claude',
        scope: 'idenplane-mcp:read idenplane-mcp:write offline_access',
        application_type: 'web',
      })
      .expect(201);
    claudeId = registered.body.client_id as string;
    expect(registered.body).toMatchObject({
      client_secret: expect.any(String),
      client_secret_expires_at: 0,
      token_endpoint_auth_method: 'client_secret_post',
      scope: 'idenplane-mcp:read idenplane-mcp:write offline_access',
    });
    expect(registered.body.registration_access_token).toBeUndefined();
    expect(registered.body.registration_client_uri).toBeUndefined();
    const clientSecret = registered.body.client_secret as string;
    const scope = 'idenplane-mcp:read';
    const refused = await http()
      .get(`${protocol}/auth`)
      .query({
        client_id: claudeId,
        redirect_uri: redirect,
        response_type: 'code',
        scope,
        resource,
      })
      .expect(400);
    expect(refused.text).toContain('code_challenge');

    const { auth, verifier } = await authorize(adminBrowser, scope, {
      connectorId: claudeId,
    });
    const code = await consentCode(
      adminBrowser,
      auth.headers.location as string,
      scope,
      'Claude',
    );
    async function redeemWithSecret(fields: Record<string, string>) {
      const body = { client_id: claudeId, ...fields };
      const missing = await http()
        .post(`${protocol}/token`)
        .type('form')
        .send(body)
        .expect(401);
      expect(missing.body.error).toBe('invalid_client');
      return http()
        .post(`${protocol}/token`)
        .type('form')
        .send({ ...body, client_secret: clientSecret })
        .expect(200);
    }
    const tokens = await redeemWithSecret({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirect,
      code_verifier: verifier,
      resource,
    });
    expect(decodeJwt(tokens.body.access_token)).toMatchObject({
      azp: claudeId,
      aud: resource,
      scope,
    });
    const rotated = await redeemWithSecret({
      grant_type: 'refresh_token',
      refresh_token: tokens.body.refresh_token as string,
    });
    expect(rotated.body.refresh_token).toEqual(expect.any(String));
    expect(rotated.body.refresh_token).not.toBe(tokens.body.refresh_token);
    const exchange = await exchangeForAdmin(
      rotated.body.access_token as string,
    );
    expect(decodeJwt(exchange.body.access_token)).toMatchObject({
      mcp_client_id: claudeId,
      sub: userId,
      scope,
    });
    const apps = await http()
      .get('/admin/auth/connected-apps')
      .auth(admin, { type: 'bearer' })
      .expect(200);
    expect(apps.body).toContainEqual(
      expect.objectContaining({ clientId: claudeId, name: 'Claude', scope }),
    );
    await http()
      .delete(`/admin/mcp/connections/${claudeId}`)
      .auth(admin, { type: 'bearer' })
      .expect(204);
  });

  it('shows a denial without a consent form to a master user without an admin role', async () => {
    const user = await createUser(ctx.prisma, masterId, `ordinary-${suffix}`);
    try {
      const { browser, challenge } = await signIn(user.username, false);
      expect(challenge.headers.location).toContain(
        '/realms/master/consent?req=',
      );
      const page = await browser.get(challenge.headers.location as string);
      expect(page.status).toBe(403);
      expect(page.text).toContain('Only a master realm administrator');
      expect(page.text).not.toContain('name="auth_req_id"');
      expect(
        await ctx.prisma.userConsent.count({ where: { userId: user.id } }),
      ).toBe(0);
    } finally {
      await ctx.prisma.user.delete({ where: { id: user.id } });
    }
  });

  it('takes the exchanged token only and describes its effective access', async () => {
    await http()
      .get('/admin/realms')
      .set('authorization', `Bearer ${subject}`)
      .expect(401);
    const list = await get('/admin/realms').expect(200);
    const names = (list.body as { name: string }[]).map((r) => r.name);
    expect(names).toContain(otherRealm);
    expect(names).not.toContain('master');
    await get('/admin/realms/master').expect(403);
    await get('/admin/realms/master/users').expect(403);
    await get(`/admin/realms/${otherRealm}`).expect(200);
    const res = await get('/admin/auth/permissions').expect(200);
    expect(res.body).toMatchObject({
      kind: 'user',
      scoped: false,
      apiKey: null,
      allRealms: true,
      delegated: { clientId: appId, scope: 'read' },
      permissions: [
        'realms:read',
        'users:read',
        'groups:read',
        'roles:read',
        'clients:read',
        'sessions:read',
        'events:read',
      ],
    });
    const me = await get('/admin/auth/me').expect(200);
    expect(me.body).toMatchObject({
      userId,
      writeAllRealms: false,
      delegated: { clientId: appId, scope: 'read' },
    });
  });

  it('records the admin and client on a refusal, even in master', async () => {
    await get('/admin/admin-accounts').expect(403);
    const event = await ctx.prisma.adminEvent.findFirstOrThrow({
      where: {
        realmId: masterId,
        adminUserId: userId,
        resourceType: 'ADMIN_DELEGATION',
      },
    });
    expect(event.delegation).toEqual({ via: 'mcp', clientId: appId });
  });

  it('cannot mint or refresh a console session', async () => {
    await http()
      .get('/admin/auth/refresh')
      .set('Cookie', `admin_rt=${token}`)
      .expect(401);
    await http()
      .post('/admin/auth/login-with-api-key')
      .send({ apiKey: token })
      .expect(401);
    for (const path of ['step-up', 'step-up/passkey', 'mfa/totp/activate']) {
      await http()
        .post(`/admin/auth/${path}`)
        .set('authorization', `Bearer ${token}`)
        .send({})
        .expect(403);
    }
  });

  it('lists and revokes the connection only from the console, and closes the rotated grant', async () => {
    const own = '/admin/auth/connected-apps';
    const all = '/admin/mcp/connections';
    for (const path of [own, all]) {
      await get(path).expect(403);
      await http()
        .delete(`${path}/${appId}`)
        .auth(token, { type: 'bearer' })
        .expect(403);
      const apps = await http()
        .get(path)
        .auth(admin, { type: 'bearer' })
        .expect(200);
      expect(apps.body).toContainEqual(
        expect.objectContaining({
          clientId: appId,
          name: 'Example assistant',
          userId,
          redirectHost: 'claude.ai',
          scope: 'idenplane-mcp:read',
          consentedAt: expect.any(String),
          lastUsed: expect.any(String),
        }),
      );
    }
    await http()
      .delete(`${own}/${appId}`)
      .auth(admin, { type: 'bearer' })
      .expect(204);
    await http().get(own).auth(admin, { type: 'bearer' }).expect(200, []);
    await http()
      .post(`${protocol}/token`)
      .type('form')
      .send({
        grant_type: 'refresh_token',
        client_id: appId,
        refresh_token: refresh,
      })
      .expect(400);
    await get('/admin/realms').expect(401);
    await http()
      .delete(`${all}/${appId}`)
      .auth(admin, { type: 'bearer' })
      .expect(204);
    expect(
      await ctx.prisma.client.count({
        where: { realmId: masterId, clientId: appId },
      }),
    ).toBe(0);
    expect(
      await ctx.prisma.adminEvent.count({
        where: {
          adminUserId: userId,
          resourcePath: {
            in: [`auth/connected-apps/${appId}`, `mcp/connections/${appId}`],
          },
        },
      }),
    ).toBe(2);
  });

  it('stops advertising a previous seed and closes open registration when disabled', async () => {
    delete process.env['MCP_REMOTE_ENABLED'];
    try {
      await http().get(metadata).expect(404);
      const oidc = await http()
        .get('/realms/master/.well-known/openid-configuration')
        .expect(200);
      expect(oidc.body.registration_endpoint).toBeUndefined();
      expect(oidc.body.scopes_supported).not.toContain('idenplane-mcp:read');
      expect(oidc.body.scopes_supported).not.toContain('idenplane-mcp:write');
      await http()
        .post(registration)
        .send({ redirect_uris: [redirect], token_endpoint_auth_method: 'none' })
        .expect(403);
    } finally {
      process.env['MCP_REMOTE_ENABLED'] = 'true';
    }
  });
});
