import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';
import { ScopeSeedService } from '../src/scopes/scope-seed.service';

/**
 * client_credentials for a client with a service account: the token carries
 * the service account's identity but no session, so nothing is written per
 * token, no token is pushed out by newer ones, and disabling the service
 * account still ends every token it holds.
 */
describe('Service account tokens (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;

  const REALM = 'e2e-service-account-tokens';
  const TOKEN_URL = `/realms/${REALM}/protocol/openid-connect/token`;
  const INTROSPECT_URL = `${TOKEN_URL}/introspect`;
  const USERINFO_URL = `/realms/${REALM}/protocol/openid-connect/userinfo`;
  type Machine = {
    clientId: string;
    clientSecret: string;
    serviceAccountUserId: string;
  };
  let machine: Machine;
  let reader: Machine;

  const admin = (path: string) =>
    request(app.getHttpServer())
      .post(`/admin/realms/${REALM}${path}`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const issue = async (scope?: string, client = machine) =>
    (
      await request(app.getHttpServer())
        .post(TOKEN_URL)
        .type('form')
        .send({
          grant_type: 'client_credentials',
          client_id: client.clientId,
          client_secret: client.clientSecret,
          ...(scope === undefined ? {} : { scope }),
        })
        .expect(200)
    ).body as Record<string, unknown>;

  const introspect = async (token: string) =>
    (
      await request(app.getHttpServer())
        .post(INTROSPECT_URL)
        .type('form')
        .send({
          token,
          client_id: machine.clientId,
          client_secret: machine.clientSecret,
        })
        .expect(200)
    ).body as { active: boolean; scope?: string };

  const claims = (jwt: string) =>
    JSON.parse(
      Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'),
    ) as Record<string, unknown>;

  const createMachine = async (clientId: string, clientScopeId: string) => {
    const res = await admin('/clients')
      .send({
        clientId,
        clientType: 'CONFIDENTIAL',
        grantTypes: ['client_credentials'],
      })
      .expect(201);
    await admin(`/clients/${clientId}/optional-client-scopes`)
      .send({ clientScopeId })
      .expect(201);
    return res.body as Machine;
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    const { realm } = await ctx.seedTestRealm(REALM);
    await app.get(ScopeSeedService).seedDefaultScopes(realm.id);
    const scope = await admin('/client-scopes')
      .send({ name: 'leave.read' })
      .expect(201);
    machine = await createMachine('machine', scope.body.id);
    reader = await createMachine('reader', scope.body.id);
    await admin('/roles').send({ name: 'reader' }).expect(201);
    await admin(`/users/${reader.serviceAccountUserId}/role-mappings/realm`)
      .send({ roleNames: ['reader'] })
      .expect(200);
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('issues an access token for the service account and nothing else', async () => {
    const body = await issue('openid');

    expect(body).not.toHaveProperty('refresh_token');
    expect(body).not.toHaveProperty('id_token');
    expect(body).not.toHaveProperty('session_state');
    const token = claims(body.access_token as string);
    expect(token.sub).toBe(machine.serviceAccountUserId);
    expect(token).not.toHaveProperty('scope');
    expect(body).not.toHaveProperty('scope');
    expect(token).not.toHaveProperty('sid');
  });

  it.each([undefined, 'leave.read'])(
    'reports the granted scope without empty roles (scope: %s)',
    async (scope) => {
      const body = await issue(scope);
      const jwt = body.access_token as string;
      const token = claims(jwt);
      const details = await introspect(jwt);
      expect(details.active).toBe(true);
      for (const payload of [body, token, details]) {
        if (scope) expect(payload.scope).toBe(scope);
        else expect(payload).not.toHaveProperty('scope');
      }
      for (const payload of [token, details]) {
        expect(payload).not.toHaveProperty('realm_access');
        expect(payload).not.toHaveProperty('resource_access');
      }
      const info = await request(app.getHttpServer())
        .get(USERINFO_URL)
        .set('Authorization', `Bearer ${jwt}`)
        .expect(200);
      expect(info.body.sub).toBe(token.sub);
    },
  );

  it.each([undefined, 'leave.read'])(
    'keeps assigned roles (scope: %s)',
    async (scope) => {
      const body = await issue(scope, reader);
      const token = claims(body.access_token as string);
      expect(token.scope).toBe(scope);
      expect(body.scope).toBe(token.scope);
      expect(token.realm_access).toEqual({ roles: ['reader'] });
      expect(token).not.toHaveProperty('resource_access');
    },
  );

  it('writes no session for the service account', async () => {
    await issue();
    const userId = machine.serviceAccountUserId;
    expect(await ctx.prisma.session.count({ where: { userId } })).toBe(0);
  });

  it('keeps a token active however many newer ones are issued', async () => {
    const first = (await issue()).access_token as string;
    // Before the fix, the 101st newer token deleted the first one's session.
    for (let batch = 0; batch < 11; batch++) {
      await Promise.all(Array.from({ length: 10 }, () => issue()));
    }
    expect((await introspect(first)).active).toBe(true);
  }, 60_000);

  it('ends its tokens when the service account is disabled', async () => {
    const token = (await issue()).access_token as string;
    await request(app.getHttpServer())
      .get(USERINFO_URL)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const id = machine.serviceAccountUserId;
    await ctx.prisma.user.update({ where: { id }, data: { enabled: false } });
    try {
      // The row was changed behind the app's back, so the app learns of it
      // from the database's announcement, which takes a moment to arrive:
      // until then the cached profile still says the account is enabled.
      const deadline = Date.now() + 3000;
      while ((await introspect(token)).active && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect((await introspect(token)).active).toBe(false);
      await request(app.getHttpServer())
        .get(USERINFO_URL)
        .set('Authorization', `Bearer ${token}`)
        .expect(401);
    } finally {
      await ctx.prisma.user.update({ where: { id }, data: { enabled: true } });
    }
  });
});
