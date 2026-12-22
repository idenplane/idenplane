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
 * The groups claim (Keycloak's group membership mapper) in the access token,
 * the ID token, UserInfo and the introspection response, as each mapper's
 * switches say; its Keycloak import; and giving the members of a group a
 * SCIM client created a role, through the group's role mappings.
 */
describe('Groups claim and SCIM group roles (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM = 'e2e-group-claims';
  const KC_REALM = 'e2e-group-claims-kc';
  const TOKEN_URL = `/realms/${REALM}/protocol/openid-connect/token`;
  const PASSWORD = 'TestPassword123!';
  const api = () => request(app.getHttpServer());
  const admin = <T extends request.Test>(req: T) =>
    req.set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const decode = (jwt: string) =>
    JSON.parse(
      Buffer.from(jwt.split('.')[1], 'base64url').toString(),
    ) as Record<string, unknown>;

  /**
   * Tokens for `username`, and its UserInfo and introspection responses.
   * Without a scope: the client's defaults, and every claim.
   */
  const signIn = async (scope: string | undefined, username = 'testuser') => {
    const body = (await userTokens(app, {
      realm: REALM,
      username,
      password: PASSWORD,
      scope,
    })) as {
      access_token: string;
      id_token?: string;
      refresh_token: string;
      scope: string;
    };
    return {
      scope: body.scope,
      refreshToken: body.refresh_token,
      access: decode(body.access_token),
      id: body.id_token ? decode(body.id_token) : undefined,
      userinfo: async () =>
        (
          await api()
            .get(`/realms/${REALM}/protocol/openid-connect/userinfo`)
            .set('Authorization', `Bearer ${body.access_token}`)
            .expect(200)
        ).body as Record<string, unknown>,
      introspection: async () =>
        (
          await api()
            .post(`${TOKEN_URL}/introspect`)
            .type('form')
            .send({
              token: body.access_token,
              client_id: 'test-client',
              client_secret: 'test-client-secret',
            })
            .expect(200)
        ).body as Record<string, unknown>,
    };
  };

  const createGroup = async (name: string, parentId?: string) =>
    (
      await admin(api().post(`/admin/realms/${REALM}/groups`))
        .send({ name, ...(parentId ? { parentId } : {}) })
        .expect(201)
    ).body as { id: string };

  const joinGroup = (groupId: string, userId = seeded.user.id) =>
    admin(api().put(`/admin/realms/${REALM}/users/${userId}/groups/${groupId}`))
      .send({})
      .expect((res) => expect([200, 201, 204]).toContain(res.status));

  let scopeId: string;
  let mapperId: string;
  let backend: { id: string };
  let sales: { id: string };

  /** Replaces the groups mapper's config (target switches kept unless named). */
  const setMapperConfig = (config: Record<string, unknown>) =>
    admin(
      api().put(
        `/admin/realms/${REALM}/client-scopes/${scopeId}/protocol-mappers/${mapperId}`,
      ),
    )
      .send({ config })
      .expect(200);

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    seeded = await ctx.seedTestRealm(REALM);

    // /engineering/backend and /sales: the user is a member of the two
    // leaves, not of /engineering.
    const engineering = await createGroup('engineering');
    backend = await createGroup('backend', engineering.id);
    sales = await createGroup('sales');
    await joinGroup(backend.id);
    await joinGroup(sales.id);

    // A `groups` client scope with a group membership mapper, created and
    // assigned to the client as an optional scope through the admin API.
    scopeId = (
      (
        await admin(api().post(`/admin/realms/${REALM}/client-scopes`))
          .send({ name: 'groups', description: 'Group membership' })
          .expect(201)
      ).body as { id: string }
    ).id;
    mapperId = (
      (
        await admin(
          api().post(
            `/admin/realms/${REALM}/client-scopes/${scopeId}/protocol-mappers`,
          ),
        )
          .send({
            name: 'groups',
            mapperType: 'oidc-group-membership-mapper',
            config: { 'claim.name': 'groups', 'full.path': 'true' },
          })
          .expect(201)
      ).body as { id: string }
    ).id;
    await admin(
      api().post(
        `/admin/realms/${REALM}/clients/test-client/optional-client-scopes`,
      ),
    )
      .send({ clientScopeId: scopeId })
      .expect(201);
  }, 60_000);

  afterAll(async () => {
    for (const name of [REALM, KC_REALM]) {
      await ctx.prisma.realm.delete({ where: { name } }).catch(() => {});
    }
    await ctx.cleanup();
  });

  it('is not in any output unless the client asks for the scope', async () => {
    const tokens = await signIn('openid');
    expect(tokens.access).not.toHaveProperty('groups');
    expect(tokens.id).not.toHaveProperty('groups');
    expect(await tokens.userinfo()).not.toHaveProperty('groups');
    expect(await tokens.introspection()).not.toHaveProperty('groups');
  });

  it('lists the direct groups by full path in both tokens, UserInfo and introspection', async () => {
    const tokens = await signIn('openid groups');
    expect(tokens.scope.split(' ')).toContain('groups');
    const expected = ['/engineering/backend', '/sales'];
    expect(tokens.access['groups']).toEqual(expected);
    expect(tokens.id?.['groups']).toEqual(expected);
    expect((await tokens.userinfo())['groups']).toEqual(expected);
    const introspection = await tokens.introspection();
    expect(introspection['active']).toBe(true);
    expect(introspection['groups']).toEqual(expected);
  });

  it('lists group names without full.path, under the claim name configured', async () => {
    await setMapperConfig({ 'claim.name': 'memberOf', 'full.path': 'false' });
    try {
      const tokens = await signIn('openid groups');
      expect(tokens.access).not.toHaveProperty('groups');
      expect(tokens.access['memberOf']).toEqual(['backend', 'sales']);
      expect(tokens.id?.['memberOf']).toEqual(['backend', 'sales']);
      expect((await tokens.userinfo())['memberOf']).toEqual([
        'backend',
        'sales',
      ]);
      expect((await tokens.introspection())['memberOf']).toEqual([
        'backend',
        'sales',
      ]);
    } finally {
      await setMapperConfig({ 'claim.name': 'groups', 'full.path': 'true' });
    }
  });

  it('goes only where its switches say', async () => {
    await setMapperConfig({
      'claim.name': 'groups',
      'full.path': 'true',
      'access.token.claim': 'true',
      'id.token.claim': 'false',
      'userinfo.token.claim': 'false',
      'introspection.token.claim': 'false',
    });
    try {
      const tokens = await signIn('openid groups');
      expect(tokens.access['groups']).toEqual([
        '/engineering/backend',
        '/sales',
      ]);
      expect(tokens.id).not.toHaveProperty('groups');
      expect(await tokens.userinfo()).not.toHaveProperty('groups');
      expect(await tokens.introspection()).not.toHaveProperty('groups');
    } finally {
      await setMapperConfig({
        'claim.name': 'groups',
        'full.path': 'true',
        'access.token.claim': 'true',
        'id.token.claim': 'true',
        'userinfo.token.claim': 'true',
        'introspection.token.claim': 'true',
      });
    }

    await setMapperConfig({
      'claim.name': 'groups',
      'full.path': 'true',
      'access.token.claim': 'false',
      'id.token.claim': 'true',
      'userinfo.token.claim': 'true',
      'introspection.token.claim': 'true',
    });
    try {
      const tokens = await signIn('openid groups');
      expect(tokens.access).not.toHaveProperty('groups');
      expect(tokens.id?.['groups']).toEqual(['/engineering/backend', '/sales']);
      // Introspection reads the groups at the time it is asked, not from
      // the access token.
      expect((await tokens.introspection())['groups']).toEqual([
        '/engineering/backend',
        '/sales',
      ]);
    } finally {
      await setMapperConfig({
        'claim.name': 'groups',
        'full.path': 'true',
        'access.token.claim': 'true',
      });
    }
  });

  it('refuses a switch that is not true or false', async () => {
    await admin(
      api().put(
        `/admin/realms/${REALM}/client-scopes/${scopeId}/protocol-mappers/${mapperId}`,
      ),
    )
      .send({ config: { 'introspection.token.claim': 'yes' } })
      .expect(400);
  });

  it('follows membership: left out once the user is in no group', async () => {
    const first = await signIn('openid groups');
    expect(first.access['groups']).toEqual(['/engineering/backend', '/sales']);
    for (const group of [backend, sales]) {
      await admin(
        api().delete(
          `/admin/realms/${REALM}/users/${seeded.user.id}/groups/${group.id}`,
        ),
      ).expect((res) => expect([200, 204]).toContain(res.status));
    }
    try {
      // Introspection of the earlier token already sees it.
      expect(await first.introspection()).not.toHaveProperty('groups');
      const refreshed = await api()
        .post(TOKEN_URL)
        .type('form')
        .send({
          grant_type: 'refresh_token',
          refresh_token: first.refreshToken,
          client_id: 'test-client',
          client_secret: 'test-client-secret',
        })
        .expect(200);
      const body = refreshed.body as { access_token: string; id_token: string };
      expect(decode(body.access_token)).not.toHaveProperty('groups');
      expect(decode(body.id_token)).not.toHaveProperty('groups');
    } finally {
      await joinGroup(backend.id);
      await joinGroup(sales.id);
    }
  });

  it('preserves group membership and flat realm role mappers on a Keycloak scope', async () => {
    const roleConfig = {
      'claim.name': 'role_names',
      multivalued: 'true',
      'access.token.claim': 'false',
      'id.token.claim': 'true',
      'userinfo.token.claim': 'true',
    };
    const res = await admin(api().post('/admin/migration/keycloak'))
      .send({
        targetRealm: KC_REALM,
        data: {
          realm: KC_REALM,
          enabled: true,
          clientScopes: [
            {
              name: 'groups',
              protocol: 'openid-connect',
              protocolMappers: [
                {
                  name: 'group membership',
                  protocol: 'openid-connect',
                  protocolMapper: 'oidc-group-membership-mapper',
                  consentRequired: false,
                  config: {
                    'full.path': 'false',
                    'claim.name': 'groups',
                    'id.token.claim': 'true',
                    'access.token.claim': 'true',
                    'userinfo.token.claim': 'true',
                    'introspection.token.claim': 'true',
                  },
                },
                {
                  name: 'role names',
                  protocol: 'openid-connect',
                  protocolMapper: 'oidc-usermodel-realm-role-mapper',
                  config: roleConfig,
                },
              ],
            },
          ],
        },
      })
      .expect(200);
    expect((res.body as { errors: unknown[] }).errors).toEqual([]);

    const scope = await ctx.prisma.clientScope.findFirstOrThrow({
      where: { realm: { name: KC_REALM }, name: 'groups' },
      include: { protocolMappers: { orderBy: { name: 'asc' } } },
    });
    expect(scope.protocolMappers).toEqual([
      expect.objectContaining({
        name: 'group membership',
        mapperType: 'oidc-group-membership-mapper',
        config: {
          'full.path': 'false',
          'claim.name': 'groups',
          'id.token.claim': 'true',
          'access.token.claim': 'true',
          'userinfo.token.claim': 'true',
          'introspection.token.claim': 'true',
        },
      }),
      expect.objectContaining({
        name: 'role names',
        mapperType: 'oidc-usermodel-realm-role-mapper',
        config: roleConfig,
      }),
    ]);
  });

  describe('a role for the members of a SCIM group', () => {
    const BASE = `/scim/v2/${REALM}`;
    const SCIM_JSON = 'application/scim+json';
    let scimToken: string;

    const scim = (method: 'post' | 'patch', path: string, body: unknown) =>
      api()
        [method](`${BASE}${path}`)
        .set('Authorization', `Bearer ${scimToken}`)
        .set('Accept', SCIM_JSON)
        .set('Content-Type', SCIM_JSON)
        .send(JSON.stringify(body));

    beforeAll(async () => {
      await admin(api().patch(`/admin/realms/${REALM}`))
        .send({ scimEnabled: true })
        .expect(200);
      scimToken = (
        (
          await admin(api().post(`/admin/realms/${REALM}/scim/tokens`))
            .send({ name: 'e2e-groups' })
            .expect(201)
        ).body as { token: string }
      ).token;
    });

    it('gives the members of a group SCIM created the role mapped to it, and takes it back when SCIM removes them', async () => {
      const userId = (
        (
          await scim('post', '/Users', {
            schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
            userName: 'scim.member',
          }).expect(201)
        ).body as { id: string }
      ).id;
      await admin(
        api().put(`/admin/realms/${REALM}/users/${userId}/reset-password`),
      )
        .send({ password: PASSWORD })
        .expect(204);

      // The identity provider pushes a group with the user in it.
      const groupId = (
        (
          await scim('post', '/Groups', {
            schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
            displayName: 'Finance',
            externalId: 'idp-finance',
            members: [{ value: userId }],
          }).expect(201)
        ).body as { id: string }
      ).id;

      // The admin maps a role to that group (admin console: Groups, the
      // group, Role Mappings).
      await admin(api().post(`/admin/realms/${REALM}/roles`))
        .send({ name: 'finance-approver' })
        .expect(201);
      await admin(
        api().post(`/admin/realms/${REALM}/groups/${groupId}/role-mappings`),
      )
        .send({ roleNames: ['finance-approver'] })
        .expect(201);

      // The role: in a token with every claim (`roles` is a built-in
      // scope, which the authorization request keeps only for a client
      // without client scopes).
      const withRoles = await signIn(undefined, 'scim.member');
      expect(
        (withRoles.access['realm_access'] as { roles: string[] }).roles,
      ).toContain('finance-approver');
      const tokens = await signIn('openid groups', 'scim.member');
      expect(tokens.access['groups']).toEqual(['/Finance']);
      expect(tokens.id?.['groups']).toEqual(['/Finance']);

      // The identity provider removes the user from the group: the next
      // token has neither the role nor the group.
      await scim('patch', `/Groups/${groupId}`, {
        schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
        Operations: [{ op: 'remove', path: `members[value eq "${userId}"]` }],
      }).expect(204);
      const afterRoles = await signIn(undefined, 'scim.member');
      expect(
        (afterRoles.access['realm_access'] as { roles: string[] } | undefined)
          ?.roles ?? [],
      ).not.toContain('finance-approver');
      const after = await signIn('openid groups', 'scim.member');
      expect(after.access).not.toHaveProperty('groups');
    });
  });
});
