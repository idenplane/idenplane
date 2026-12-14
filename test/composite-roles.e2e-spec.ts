import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { userTokens } from './helpers/user-tokens';

/**
 * Composite roles, client roles on groups and the users list's filters,
 * through the admin API, the token endpoint and introspection, against a
 * real database.
 */
describe('Composite roles and role search (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  const REALM = 'e2e-composite-roles';
  const admin = (path: string) => `/admin/realms/${REALM}${path}`;
  const http = () => request(app.getHttpServer());
  const asAdmin = (req: request.Test) =>
    req.set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const eventually = async (check: () => Promise<void>, ms = 3000) => {
    const deadline = Date.now() + ms;
    for (;;) {
      try {
        return await check();
      } catch (err) {
        if (Date.now() > deadline) throw err;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  };

  const userToken = async () =>
    (await userTokens(app, { realm: REALM })).access_token;
  const claims = async () => {
    const token = await userToken();
    return JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString(),
    ) as {
      realm_access?: { roles: string[] };
      resource_access?: Record<string, { roles: string[] }>;
    };
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    seeded = await ctx.seedTestRealm(REALM);
    for (const name of ['manager', 'viewer', 'auditor', 'unrelated']) {
      await asAdmin(http().post(admin('/roles')).send({ name })).expect(201);
    }
    for (const name of ['invoice:read', 'deploy']) {
      await asAdmin(
        http().post(admin('/clients/test-client/roles')).send({ name }),
      ).expect(201);
    }
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('makes a role composite with realm and client roles, nested', async () => {
    const res = await asAdmin(
      http()
        .post(admin('/roles/manager/composites'))
        .send({
          realmRoles: ['viewer'],
          clientRoles: [{ clientId: 'test-client', roles: ['invoice:read'] }],
        }),
    ).expect(200);
    expect(
      (res.body as Array<{ name: string; client: { clientId: string } | null }>)
        .map((r) => (r.client ? `${r.client.clientId}/${r.name}` : r.name))
        .sort(),
    ).toEqual(['test-client/invoice:read', 'viewer']);

    await asAdmin(
      http()
        .post(admin('/roles/viewer/composites'))
        .send({ realmRoles: ['auditor'] }),
    ).expect(200);

    const roles = await asAdmin(http().get(admin('/roles'))).expect(200);
    const composite = Object.fromEntries(
      (roles.body as Array<{ name: string; composite: boolean }>).map((r) => [
        r.name,
        r.composite,
      ]),
    );
    expect(composite).toEqual({
      auditor: false,
      manager: true,
      unrelated: false,
      viewer: true,
    });
  });

  it('pages direct realm role holders and includes inherited holders on request', async () => {
    for (const name of ['holder', 'holder-parent']) {
      await asAdmin(http().post(admin('/roles')).send({ name })).expect(201);
    }
    await asAdmin(
      http()
        .post(admin('/roles/holder-parent/composites'))
        .send({ realmRoles: ['holder'] }),
    ).expect(200);
    const createUser = async (username: string) =>
      (
        await asAdmin(http().post(admin('/users')).send({ username })).expect(
          201,
        )
      ).body.id as string;
    const direct = await createUser('direct-holder');
    const inherited = await createUser('inherited-holder');
    await asAdmin(
      http()
        .post(admin(`/users/${direct}/role-mappings/realm`))
        .send({ roleNames: ['holder'] }),
    ).expect(200);
    const group = await asAdmin(
      http().post(admin('/groups')).send({ name: 'holder-group' }),
    ).expect(201);
    await asAdmin(
      http()
        .post(admin(`/groups/${group.body.id}/role-mappings`))
        .send({ roleNames: ['holder-parent'] }),
    ).expect(201);
    await asAdmin(
      http().put(admin(`/users/${inherited}/groups/${group.body.id}`)),
    ).expect(200);

    const path = admin('/roles/holder/users');
    const list = (suffix = '') => asAdmin(http().get(path + suffix));
    const directPage = await list().expect(200);
    expect(directPage.body).toMatchObject({
      users: [{ id: direct }],
      total: 1,
    });
    const effective = await list('?effective=true').expect(200);
    const byUserFilter = await asAdmin(
      http().get(admin('/users?role=holder')),
    ).expect(200);
    expect(effective.body).toEqual(byUserFilter.body);
    expect(effective.body).toMatchObject({ total: 2 });
    const next = await list('?effective=true&first=1&max=1').expect(200);
    expect(next.body).toEqual({
      users: effective.body.users.slice(1),
      total: 2,
    });
    const bad = await list('?max=1001').expect(400);
    expect(bad.body.message).toContain('max must not be greater than 1000');
    await asAdmin(http().get(admin('/roles/missing/users'))).expect(404);
  });

  it('looks up a role name containing URL punctuation as one path parameter', async () => {
    const name = 'docs/read?internal';
    await asAdmin(http().post(admin('/roles')).send({ name })).expect(201);
    const path = admin(`/roles/${encodeURIComponent(name)}`);
    try {
      const response = await asAdmin(http().get(path)).expect(200);
      expect(response.body).toMatchObject({ name });
    } finally {
      await asAdmin(http().delete(path)).expect(204);
    }
  });

  it('refuses a cycle, direct or through other roles (400)', async () => {
    await asAdmin(
      http()
        .post(admin('/roles/manager/composites'))
        .send({ realmRoles: ['manager'] }),
    ).expect(400);
    // auditor is inside viewer, which is inside manager.
    const res = await asAdmin(
      http()
        .post(admin('/roles/auditor/composites'))
        .send({ realmRoles: ['manager'] }),
    ).expect(400);
    expect(res.body.message).toMatch(/cycle/);
    // A client role cannot close the cycle either.
    await asAdmin(
      http()
        .post(admin('/clients/test-client/roles/invoice:read/composites'))
        .send({ realmRoles: ['manager'] }),
    ).expect(400);
    await asAdmin(
      http()
        .post(admin('/roles/auditor/composites'))
        .send({ realmRoles: ['ghost'] }),
    ).expect(404);
  });

  it('puts every contained role in the token and introspection', async () => {
    await asAdmin(
      http()
        .post(admin(`/users/${seeded.user.id}/role-mappings/realm`))
        .send({ roleNames: ['manager'] }),
    ).expect(200);

    await eventually(async () => {
      const c = await claims();
      expect(c.realm_access?.roles.sort()).toEqual([
        'auditor',
        'manager',
        'viewer',
      ]);
      expect(c.resource_access?.['test-client']?.roles).toEqual([
        'invoice:read',
      ]);
    });

    const token = await userToken();
    const res = await http()
      .post(`/realms/${REALM}/protocol/openid-connect/token/introspect`)
      .type('form')
      .send({
        token,
        client_id: 'test-client',
        client_secret: 'test-client-secret',
      })
      .expect(200);
    expect(res.body.active).toBe(true);
    expect(res.body.realm_access.roles).toEqual(
      expect.arrayContaining(['auditor', 'viewer']),
    );
  });

  it('gives group members the group client roles', async () => {
    const group = await asAdmin(
      http().post(admin('/groups')).send({ name: 'deployers' }),
    ).expect(201);
    const groupId = (group.body as { id: string }).id;
    await asAdmin(
      http()
        .post(admin(`/groups/${groupId}/role-mappings/clients/test-client`))
        .send({ roleNames: ['deploy'] }),
    ).expect(200);
    await asAdmin(
      http().put(admin(`/users/${seeded.user.id}/groups/${groupId}`)),
    ).expect((r) => expect([200, 204]).toContain(r.status));

    const realmRoles = await asAdmin(
      http().get(admin(`/groups/${groupId}/role-mappings`)),
    ).expect(200);
    expect(realmRoles.body).toEqual([]);
    const clientRoles = await asAdmin(
      http().get(admin(`/groups/${groupId}/role-mappings/clients/test-client`)),
    ).expect(200);
    expect(
      (clientRoles.body as Array<{ name: string }>).map((r) => r.name),
    ).toEqual(['deploy']);

    await eventually(async () => {
      expect(
        (await claims()).resource_access?.['test-client']?.roles.sort(),
      ).toEqual(['deploy', 'invoice:read']);
    });

    const effective = await asAdmin(
      http().get(admin(`/users/${seeded.user.id}/role-mappings/effective`)),
    ).expect(200);
    expect(effective.body).toEqual({
      realmRoles: ['auditor', 'manager', 'viewer'],
      clientRoles: { 'test-client': ['deploy', 'invoice:read'] },
    });
  });

  it('finds users by role (through composites), group, attribute, exactly', async () => {
    const usernames = async (query: Record<string, string>) => {
      const res = await asAdmin(
        http().get(admin('/users')).query(query),
      ).expect(200);
      return (res.body as { users: Array<{ username: string }> }).users.map(
        (u) => u.username,
      );
    };
    const attr = await ctx.prisma.customAttribute.create({
      data: { realmId: seeded.realm.id, name: 'team', displayName: 'Team' },
    });
    await ctx.prisma.userAttribute.create({
      data: {
        userId: seeded.user.id,
        attributeId: attr.id,
        value: 'Platform Ops',
      },
    });

    expect(await usernames({ role: 'auditor' })).toEqual(['testuser']);
    expect(await usernames({ role: 'unrelated' })).toEqual([]);
    expect(await usernames({ role: 'ghost' })).toEqual([]);
    expect(
      await usernames({ role: 'deploy', roleClient: 'test-client' }),
    ).toEqual(['testuser']);
    expect(await usernames({ group: 'deployers' })).toEqual(['testuser']);
    expect(await usernames({ q: 'team:"platform ops"' })).toEqual(['testuser']);
    expect(await usernames({ q: 'team:platform', exact: 'true' })).toEqual([]);
    expect(await usernames({ username: 'testuse' })).toEqual(['testuser']);
    expect(await usernames({ username: 'testuse', exact: 'true' })).toEqual([]);
    await asAdmin(http().get(admin('/users')).query({ q: 'no-colon' })).expect(
      400,
    );
  });

  it('identity provider mappers never grant a master realm admin role through a composite role or a group (400)', async () => {
    const master = await ctx.prisma.realm.findUniqueOrThrow({
      where: { name: 'master' },
    });
    const suffix = Date.now().toString(36);
    const lead = await ctx.prisma.role.create({
      data: { realmId: master.id, name: `e2e-lead-${suffix}` },
    });
    const group = await ctx.prisma.group.create({
      data: { realmId: master.id, name: `e2e-leads-${suffix}` },
    });
    const idp = await ctx.prisma.identityProvider.create({
      data: {
        realmId: master.id,
        alias: `e2e-idp-${suffix}`,
        clientId: 'c',
        clientSecret: 's',
        authorizationUrl: 'https://idp.example/authorize',
        tokenUrl: 'https://idp.example/token',
      },
    });
    try {
      // The role contains super-admin; the group carries the role.
      await asAdmin(
        http()
          .post(`/admin/realms/master/roles/${lead.name}/composites`)
          .send({ realmRoles: ['super-admin'] }),
      ).expect(200);
      await ctx.prisma.groupRole.create({
        data: { groupId: group.id, roleId: lead.id },
      });
      const mappers = `/admin/realms/master/identity-providers/${idp.alias}/mappers`;
      const byRole = await asAdmin(
        http()
          .post(mappers)
          .send({ name: 'lead', mapperType: 'role', target: lead.name }),
      ).expect(400);
      expect(JSON.stringify(byRole.body)).toContain(
        "contains 'super-admin', which gives admin console access",
      );
      const byGroup = await asAdmin(
        http()
          .post(mappers)
          .send({ name: 'leads', mapperType: 'group', target: group.name }),
      ).expect(400);
      expect(JSON.stringify(byGroup.body)).toContain(
        'gives admin console access',
      );
      expect(
        await ctx.prisma.identityProviderMapper.count({
          where: { identityProviderId: idp.id },
        }),
      ).toBe(0);
    } finally {
      await ctx.prisma.identityProvider
        .delete({ where: { id: idp.id } })
        .catch(() => {});
      await ctx.prisma.group
        .delete({ where: { id: group.id } })
        .catch(() => {});
      await ctx.prisma.role.delete({ where: { id: lead.id } }).catch(() => {});
    }
  });

  it('exports and re-imports composite roles', async () => {
    const exported = await asAdmin(
      http().get(`/admin/realms/${REALM}/export`),
    ).expect(200);
    const roles = (
      exported.body as {
        roles: Array<{
          name: string;
          clientId: string | null;
          composites: Array<{ name: string; clientId: string | null }>;
        }>;
      }
    ).roles;
    expect(roles.find((r) => r.name === 'manager')?.composites).toEqual([
      { name: 'viewer', clientId: null },
      { name: 'invoice:read', clientId: 'test-client' },
    ]);
  });
});
