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
import { ScopeSeedService } from '../src/scopes/scope-seed.service';

/**
 * The `organization` claim (Keycloak's organization mapper): only for a
 * client the built-in `organization` client scope is assigned to, only when
 * that scope is granted, and for `organization:<alias>` only when the user
 * is a member. In the access token, the ID token and UserInfo.
 */
describe('Organization claim in tokens (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM = 'e2e-org-claims';
  const REDIRECT_URI = 'http://localhost:3000/callback';
  const TOKEN_URL = `/realms/${REALM}/protocol/openid-connect/token`;
  const api = () => request(app.getHttpServer());
  const admin = <T extends request.Test>(req: T) =>
    req.set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const decode = (jwt: string) =>
    JSON.parse(
      Buffer.from(jwt.split('.')[1], 'base64url').toString(),
    ) as Record<string, unknown>;

  const passwordGrant = async (scope: string) => {
    const res = await api()
      .post(TOKEN_URL)
      .type('form')
      .send({
        grant_type: 'password',
        client_id: 'test-client',
        client_secret: 'test-client-secret',
        username: 'testuser',
        password: 'TestPassword123!',
        scope,
      })
      .expect(200);
    const body = res.body as {
      access_token: string;
      id_token?: string;
      scope: string;
    };
    return {
      scope: body.scope,
      access: decode(body.access_token),
      id: body.id_token ? decode(body.id_token) : undefined,
      userinfo: async () =>
        (
          await api()
            .get(`/realms/${REALM}/protocol/openid-connect/userinfo`)
            .set('Authorization', `Bearer ${body.access_token}`)
            .expect(200)
        ).body as Record<string, unknown>,
    };
  };

  const scopeId = async (name: string) =>
    (
      await ctx.prisma.clientScope.findUniqueOrThrow({
        where: { realmId_name: { realmId: seeded.realm.id, name } },
      })
    ).id;

  const assignOptional = async (name: string) =>
    ctx.prisma.clientOptionalScope.create({
      data: { clientId: seeded.client.id, clientScopeId: await scopeId(name) },
    });

  const createOrg = (slug: string, extra: Record<string, unknown> = {}) =>
    admin(api().post(`/admin/realms/${REALM}/organizations`))
      .send({ name: `Org ${slug}`, slug, ...extra })
      .expect(201)
      .then((r) => r.body as { id: string; slug: string });

  const join = (slug: string) =>
    admin(api().post(`/admin/realms/${REALM}/organizations/${slug}/members`))
      .send({ userId: seeded.user.id })
      .expect(201);

  let acme: { id: string };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    seeded = await ctx.seedTestRealm(REALM);
    // The catalog a realm created through the API has, organization included.
    await app.get(ScopeSeedService).seedDefaultScopes(seeded.realm.id);
    await ctx.prisma.clientDefaultScope.create({
      data: {
        clientId: seeded.client.id,
        clientScopeId: await scopeId('openid'),
      },
    });

    acme = await createOrg('acme');
    await createOrg('beta');
    await createOrg('gamma');
    await createOrg('dormant', { enabled: false });
    await join('acme');
    await join('beta');
    await join('dormant');
  }, 60_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('the realm has the organization scope with its mapper, assigned to no client', async () => {
    const scope = await ctx.prisma.clientScope.findUniqueOrThrow({
      where: {
        realmId_name: { realmId: seeded.realm.id, name: 'organization' },
      },
      include: {
        protocolMappers: true,
        defaultClients: true,
        optionalClients: true,
      },
    });
    expect(scope.builtIn).toBe(true);
    expect(scope.protocolMappers).toEqual([
      expect.objectContaining({
        mapperType: 'oidc-organization-membership-mapper',
      }),
    ]);
    expect(scope.defaultClients).toHaveLength(0);
    expect(scope.optionalClients).toHaveLength(0);
  });

  it('is not in any token of a client without the scope, which may not ask for it (invalid_scope)', async () => {
    const tokens = await passwordGrant('openid');
    expect(tokens.access).not.toHaveProperty('organization');
    expect(tokens.id).not.toHaveProperty('organization');
    expect(await tokens.userinfo()).not.toHaveProperty('organization');

    for (const scope of [
      'openid organization',
      'openid organization:*',
      'openid organization:acme',
    ]) {
      const res = await api()
        .post(TOKEN_URL)
        .type('form')
        .send({
          grant_type: 'password',
          client_id: 'test-client',
          client_secret: 'test-client-secret',
          username: 'testuser',
          password: 'TestPassword123!',
          scope,
        })
        .expect(400);
      expect((res.body as { error: string }).error).toBe('invalid_scope');
    }

    // The authorization endpoint refuses it the same way.
    const authorize = await api().get(
      `/realms/${REALM}/protocol/openid-connect/auth?${new URLSearchParams({
        client_id: 'test-client',
        redirect_uri: REDIRECT_URI,
        response_type: 'code',
        scope: 'openid organization:acme',
        state: 'st',
      }).toString()}`,
    );
    expect(authorize.status).toBe(302);
    expect(authorize.headers['location']).toContain('error=invalid_scope');
  });

  describe('with the scope assigned to the client as optional', () => {
    beforeAll(async () => {
      await assignOptional('organization');
    });

    it('is not there unless the client asks for it', async () => {
      const tokens = await passwordGrant('openid');
      expect(tokens.access).not.toHaveProperty('organization');
      expect(tokens.id).not.toHaveProperty('organization');
    });

    it("lists the user's enabled organizations by alias in both tokens and UserInfo", async () => {
      const tokens = await passwordGrant('openid organization');
      expect(tokens.scope).toBe('openid organization');
      expect(tokens.access['organization']).toEqual(['acme', 'beta']);
      expect(tokens.id?.['organization']).toEqual(['acme', 'beta']);
      expect((await tokens.userinfo())['organization']).toEqual([
        'acme',
        'beta',
      ]);
      expect(
        (await passwordGrant('openid organization:*')).access['organization'],
      ).toEqual(['acme', 'beta']);
    });

    it('narrows to organization:<alias>, and is left out for an organization the user is not in', async () => {
      const one = await passwordGrant('openid organization:acme');
      expect(one.scope).toBe('openid organization:acme');
      expect(one.access['organization']).toEqual(['acme']);
      expect((await one.userinfo())['organization']).toEqual(['acme']);

      for (const alias of ['gamma', 'dormant', 'nope']) {
        const none = await passwordGrant(`openid organization:${alias}`);
        expect(none.access).not.toHaveProperty('organization');
        expect(none.id).not.toHaveProperty('organization');
      }
    });

    it('carries the organization id with addOrganizationId', async () => {
      const mapper = await ctx.prisma.protocolMapper.findFirstOrThrow({
        where: { clientScopeId: await scopeId('organization') },
      });
      await ctx.prisma.protocolMapper.update({
        where: { id: mapper.id },
        data: {
          config: {
            ...(mapper.config as Record<string, unknown>),
            addOrganizationId: 'true',
          },
        },
      });
      try {
        const tokens = await passwordGrant('openid organization:acme');
        expect(tokens.access['organization']).toEqual({
          acme: { id: acme.id },
        });
      } finally {
        await ctx.prisma.protocolMapper.update({
          where: { id: mapper.id },
          data: { config: mapper.config as object },
        });
      }
    });

    it('goes through the authorization code flow, keeping organization:<alias>', async () => {
      const oauth = {
        client_id: 'test-client',
        redirect_uri: REDIRECT_URI,
        response_type: 'code',
        scope: 'openid organization:beta',
        state: 'st',
      };
      const browser = new Browser(app);
      const page = await browser.get(
        `/realms/${REALM}/login?${new URLSearchParams(oauth).toString()}`,
      );
      const login = await browser.post(`/realms/${REALM}/login`, {
        ...oauth,
        username: 'testuser',
        password: 'TestPassword123!',
        _csrf: csrfFrom(page.text),
      });
      expect(login.status).toBe(302);
      const code = new URL(
        login.headers['location'] as string,
      ).searchParams.get('code');
      expect(code).toBeTruthy();
      const res = await api()
        .post(TOKEN_URL)
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code,
          redirect_uri: REDIRECT_URI,
          client_id: 'test-client',
          client_secret: 'test-client-secret',
        })
        .expect(200);
      const body = res.body as { access_token: string; id_token: string };
      expect(decode(body.access_token)['organization']).toEqual(['beta']);
      expect(decode(body.id_token)['organization']).toEqual(['beta']);
    });

    it('follows membership: a refresh after leaving no longer has it', async () => {
      const first = await api()
        .post(TOKEN_URL)
        .type('form')
        .send({
          grant_type: 'password',
          client_id: 'test-client',
          client_secret: 'test-client-secret',
          username: 'testuser',
          password: 'TestPassword123!',
          scope: 'openid organization:beta',
        })
        .expect(200);
      await admin(
        api().delete(
          `/admin/realms/${REALM}/organizations/beta/members/${seeded.user.id}`,
        ),
      ).expect(204);
      const refreshed = await api()
        .post(TOKEN_URL)
        .type('form')
        .send({
          grant_type: 'refresh_token',
          refresh_token: (first.body as { refresh_token: string })
            .refresh_token,
          client_id: 'test-client',
          client_secret: 'test-client-secret',
        })
        .expect(200);
      expect(
        decode((refreshed.body as { access_token: string }).access_token),
      ).not.toHaveProperty('organization');
      await join('beta');
    });
  });

  it('is always there for a client with the scope as a default, narrowed by organization:<alias>', async () => {
    const id = await scopeId('organization');
    await ctx.prisma.clientOptionalScope.deleteMany({
      where: { clientId: seeded.client.id, clientScopeId: id },
    });
    await ctx.prisma.clientDefaultScope.create({
      data: { clientId: seeded.client.id, clientScopeId: id },
    });
    try {
      const all = await passwordGrant('openid');
      expect(all.scope.split(' ')).toContain('organization');
      expect(all.access['organization']).toEqual(['acme', 'beta']);
      const one = await passwordGrant('openid organization:acme');
      expect(one.access['organization']).toEqual(['acme']);
    } finally {
      await ctx.prisma.clientDefaultScope.deleteMany({
        where: { clientId: seeded.client.id, clientScopeId: id },
      });
    }
  });

  it('advertises the organization scope in discovery', async () => {
    const res = await api()
      .get(`/realms/${REALM}/.well-known/openid-configuration`)
      .expect(200);
    expect(
      (res.body as { scopes_supported: string[] }).scopes_supported,
    ).toContain('organization');
  });
});
