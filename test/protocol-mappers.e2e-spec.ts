import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { ScopeSeedService } from '../src/scopes/scope-seed.service';
import { TEST_REDIRECT_URI, userTokens } from './helpers/user-tokens';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';

describe('Protocol mappers on seeded client scopes (e2e)', () => {
  const realm = 'e2e-protocol-mappers';
  const clientId = 'claims-app';
  let ctx: TestContext;
  let seeded: SeededRealm;

  const api = () => request(ctx.app.getHttpServer());
  const post = (path: string) =>
    api()
      .post(`/api/v1/admin/realms/${realm}${path}`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY);
  const decode = (jwt: string) =>
    JSON.parse(
      Buffer.from(jwt.split('.')[1], 'base64url').toString(),
    ) as Record<string, unknown>;

  const signIn = async (scope: string) => {
    const tokens = await userTokens(ctx.app, {
      realm,
      clientId,
      clientSecret: null,
      scope,
    });
    return {
      access: decode(tokens.access_token),
      id: decode(tokens.id_token!),
      userinfo: async () =>
        (
          await api()
            .get(`/realms/${realm}/protocol/openid-connect/userinfo`)
            .set('Authorization', `Bearer ${tokens.access_token}`)
            .expect(200)
        ).body as Record<string, unknown>,
    };
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    seeded = await ctx.seedTestRealm(realm);
    await ctx.app.get(ScopeSeedService).seedDefaultScopes(seeded.realm.id);
    await post('/clients')
      .send({
        clientId,
        clientType: 'PUBLIC',
        redirectUris: [TEST_REDIRECT_URI],
      })
      .expect(201);
    await post('/roles').send({ name: 'manager' }).expect(201);
    await post(`/users/${seeded.user.id}/role-mappings/realm`)
      .send({ roleNames: ['manager'] })
      .expect(200);
    const group = await post('/groups').send({ name: 'sales' }).expect(201);
    await ctx.prisma.userGroup.create({
      data: { userId: seeded.user.id, groupId: group.body.id as string },
    });
    const scope = await post('/client-scopes')
      .send({ name: 'app-claims' })
      .expect(201);
    const path = `/client-scopes/${scope.body.id}/protocol-mappers`;
    await post(path)
      .send({
        name: 'role names',
        mapperType: 'oidc-role-list-mapper',
        config: { 'claim.name': 'role_names' },
      })
      .expect(201);
    await post(path)
      .send({
        name: 'authentication',
        mapperType: 'oidc-acr-amr-mapper',
        config: { 'userinfo.token.claim': 'true' },
      })
      .expect(201);
    await post(`/clients/${clientId}/optional-client-scopes`)
      .send({ clientScopeId: scope.body.id })
      .expect(201);
  }, 60_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: realm } });
    await ctx.cleanup();
  });

  it('advertises groups but keeps memberships and authentication details opt-in', async () => {
    const discovery = await api()
      .get(`/realms/${realm}/.well-known/openid-configuration`)
      .expect(200);
    expect(discovery.body.scopes_supported).toContain('groups');
    expect(discovery.body.claims_supported).toContain('groups');

    const { access, id, userinfo } = await signIn('openid');
    const info = await userinfo();
    expect(access.realm_access).toEqual({ roles: ['manager'] });
    for (const claims of [id, info]) {
      expect(claims).not.toHaveProperty('realm_access');
      expect(claims).not.toHaveProperty('resource_access');
    }
    for (const claims of [access, id, info]) {
      expect(claims).not.toHaveProperty('groups');
      expect(claims).not.toHaveProperty('role_names');
    }
    expect(info).not.toHaveProperty('acr');
    expect(info).not.toHaveProperty('amr');
  });

  it('delivers names from the built-in groups mapper without manual assignment', async () => {
    const { access, id, userinfo } = await signIn('openid groups');
    for (const claims of [access, id, await userinfo()]) {
      expect(claims.groups).toEqual(['sales']);
    }
  });

  it('adds flat roles and reports the assurance of the presented token after a step-up', async () => {
    const { access, id, userinfo } = await signIn('openid app-claims');
    expect(access.acr).toBe('urn:idenplane:acr:password');
    expect(access.amr).toEqual(['pwd']);
    await ctx.prisma.session.update({
      where: { id: access.sid as string },
      data: { satisfiedAcr: 'urn:idenplane:acr:mfa', amr: ['pwd', 'otp'] },
    });
    const info = await userinfo();
    for (const claims of [access, id, info]) {
      expect(claims.role_names).toEqual(['manager']);
    }
    expect(info).toMatchObject({ acr: access.acr, amr: access.amr });
  });

  it('backfills only missing groups scopes without assigning existing clients', async () => {
    const sql = readFileSync(
      join(
        __dirname,
        '../prisma/migrations/20270326120000_groups_client_scope/migration.sql',
      ),
      'utf8',
    );
    await ctx.prisma.$transaction(async (tx) => {
      // The migration covers every realm. Keep its writes inside this test.
      await tx.$executeRaw`SAVEPOINT before_backfill`;
      const legacy = await tx.realm.create({ data: { name: `${realm}-old` } });
      await tx.client.create({
        data: {
          realmId: legacy.id,
          clientId: 'old-app',
          redirectUris: [],
          webOrigins: [],
        },
      });
      const custom = await tx.realm.create({
        data: { name: `${realm}-custom` },
      });
      const original = await tx.clientScope.create({
        data: {
          realmId: custom.id,
          name: 'groups',
          description: 'Local scope',
        },
        include: { protocolMappers: true },
      });
      await tx.$executeRawUnsafe(sql);
      await tx.$executeRawUnsafe(sql);
      const lookup = (realmId: string) =>
        tx.clientScope.findUniqueOrThrow({
          where: { realmId_name: { realmId, name: 'groups' } },
          include: { protocolMappers: true },
        });
      expect(await lookup(custom.id)).toEqual(original);
      const backfilled = await lookup(legacy.id);
      const fresh = await lookup(seeded.realm.id);
      expect(backfilled.builtIn).toBe(true);
      expect(backfilled.protocolMappers).toMatchObject([
        {
          mapperType: 'oidc-group-membership-mapper',
          config: fresh.protocolMappers[0].config,
        },
      ]);
      expect(
        await tx.clientOptionalScope.count({
          where: { clientScopeId: backfilled.id },
        }),
      ).toBe(0);
      expect(
        await tx.clientDefaultScope.count({
          where: { clientScopeId: backfilled.id },
        }),
      ).toBe(0);
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT before_backfill`;
    });
  });
});
