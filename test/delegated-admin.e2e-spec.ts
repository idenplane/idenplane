import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { CachedLookupsService } from '../src/cache/cached-lookups.service';
import { CryptoService } from '../src/crypto/crypto.service';
import { JwkService } from '../src/crypto/jwk.service';
import { createTestApp, type TestContext } from './setup';

describe('Delegated admin API (e2e)', () => {
  const suffix = randomUUID();
  const clientId = `mcp-${suffix}`;
  const otherRealm = `e2e-mcp-${suffix}`;
  const audience = `admin-api-${suffix}`;
  const grant = 'urn:ietf:params:oauth:grant-type:token-exchange';
  const savedEnabled = process.env['MCP_REMOTE_ENABLED'];
  const savedServerClientId = process.env['MCP_SERVER_CLIENT_ID'];
  const savedAudience = process.env['MCP_ADMIN_API_AUDIENCE'];
  let ctx: TestContext;
  let masterId: string;
  let userId: string;
  let subject: string;
  let token: string;
  const http = () => request(ctx.app.getHttpServer());
  const get = (path: string) =>
    http().get(path).set('authorization', `Bearer ${token}`);

  beforeAll(async () => {
    process.env['MCP_REMOTE_ENABLED'] = 'true';
    process.env['MCP_ADMIN_API_AUDIENCE'] = audience;
    process.env['MCP_SERVER_CLIENT_ID'] = clientId;
    ctx = await createTestApp();
    await ctx.seedTestRealm(otherRealm);
    const master = await ctx.prisma.realm.findUniqueOrThrow({
      where: { name: 'master' },
      include: { roles: true },
    });
    masterId = master.id;
    const role = master.roles.find(
      (r) => r.name === 'super-admin' && !r.clientId,
    )!;
    const user = await ctx.prisma.user.create({
      data: {
        realmId: masterId,
        username: `admin-${suffix}`,
        enabled: true,
        userRoles: { create: { roleId: role.id } },
      },
    });
    userId = user.id;
    const crypto = ctx.app.get(CryptoService);
    const secret = crypto.generateSecret();
    const common = { realmId: masterId, redirectUris: [], webOrigins: [] };
    await ctx.prisma.client.create({
      data: { ...common, clientId: audience },
    });
    await ctx.prisma.client.create({
      data: {
        ...common,
        clientId,
        clientSecret: await crypto.hashSecret(secret),
        grantTypes: [grant],
        tokenExchangeAudiences: [audience],
      },
    });

    // Stand in for the hosted login and consent flow. The subject token
    // is for the connector alone. Only the real exchange at /token can
    // turn it into the credential exercised below.
    const key = await ctx.app
      .get(CachedLookupsService)
      .activeSigningKey(masterId);
    if (!key) throw new Error('Missing master signing key');
    subject = await ctx.app.get(JwkService).signJwt(
      {
        typ: 'Bearer',
        sub: userId,
        iss: `${process.env['BASE_URL'] ?? 'http://localhost:3000'}/realms/master`,
        azp: 'public-app',
        aud: clientId,
        scope: 'idenplane-mcp:read',
      },
      key.privateKey,
      key.kid,
      300,
      undefined,
      key.algorithm,
    );
    const exchange = await http()
      .post('/realms/master/protocol/openid-connect/token')
      .auth(clientId, secret)
      .type('form')
      .send({
        grant_type: grant,
        subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        subject_token: subject,
        audience,
      })
      .expect(200);
    token = exchange.body.access_token as string;
  }, 60_000);

  afterAll(async () => {
    if (savedEnabled === undefined) delete process.env['MCP_REMOTE_ENABLED'];
    else process.env['MCP_REMOTE_ENABLED'] = savedEnabled;
    if (savedAudience === undefined)
      delete process.env['MCP_ADMIN_API_AUDIENCE'];
    else process.env['MCP_ADMIN_API_AUDIENCE'] = savedAudience;
    if (savedServerClientId === undefined)
      delete process.env['MCP_SERVER_CLIENT_ID'];
    else process.env['MCP_SERVER_CLIENT_ID'] = savedServerClientId;
    if (!ctx) return;
    await ctx.prisma.realm.deleteMany({ where: { name: otherRealm } });
    if (masterId) {
      await ctx.prisma.client.deleteMany({
        where: { realmId: masterId, clientId: { in: [clientId, audience] } },
      });
    }
    if (userId) await ctx.prisma.user.delete({ where: { id: userId } });
    await ctx.cleanup();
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
      delegated: { clientId, scope: 'read' },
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
      delegated: { clientId, scope: 'read' },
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
    expect(event.delegation).toEqual({ via: 'mcp', clientId });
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
});
