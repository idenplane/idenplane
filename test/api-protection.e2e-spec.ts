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
import {
  PASSWORD,
  REDIRECT_URI,
  authorizeUrl,
  codeFrom,
  createUser,
} from './helpers/auth-flow';

/**
 * Protecting an API (0.19.0): a frontend client asks for a token for an API
 * (RFC 8707 `resource`) with one of the API's scopes (a client scope), the
 * API introspects it (RFC 7662), and any other client is told it is
 * inactive. A client that asks for neither gets the same token as before.
 */
describe('Protecting an API (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM = 'e2e-api-protection';
  const API = 'https://api.example.com';
  const PROTOCOL = `/realms/${REALM}/protocol/openid-connect`;
  const secrets: Record<string, string> = {};
  let username: string;

  const admin = (method: 'post' | 'get' | 'put' | 'delete', path: string) =>
    request(app.getHttpServer())
      [method](`/admin/realms/${REALM}${path}`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const createClient = async (body: Record<string, unknown>) => {
    const res = await admin('post', '/clients')
      .send({ clientType: 'CONFIDENTIAL', ...body })
      .expect(201);
    secrets[body['clientId'] as string] = (
      res.body as { clientSecret: string }
    ).clientSecret;
  };

  const createScope = async (name: string) =>
    (
      (await admin('post', '/client-scopes').send({ name }).expect(201))
        .body as { id: string }
    ).id;

  const claims = (jwt: string) =>
    JSON.parse(
      Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'),
    ) as Record<string, unknown>;

  /** /auth → the login page → its form, with the hidden fields it renders. */
  const signIn = async (params: Record<string, string>) => {
    const browser = new Browser(app);
    const auth = await browser.get(
      authorizeUrl(REALM, { client_id: 'web-app', ...params }),
    );
    expect(auth.status).toBe(302);
    const page = await browser.get(auth.headers['location'] as string);
    expect(page.status).toBe(200);
    const form: Record<string, string> = {
      username,
      password: PASSWORD,
      _csrf: csrfFrom(page.text),
    };
    for (const m of page.text.matchAll(
      /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
    )) {
      if (m[1] !== '_csrf') {
        form[m[1]] = m[2].replaceAll('&#x3D;', '=').replaceAll('&amp;', '&');
      }
    }
    const res = await browser.post(`/realms/${REALM}/login`, form);
    return { page, code: codeFrom(res.headers['location']) };
  };

  const exchange = async (
    code: string,
    extra: Record<string, string> = {},
    status = 200,
  ) =>
    (
      await request(app.getHttpServer())
        .post(`${PROTOCOL}/token`)
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code,
          redirect_uri: REDIRECT_URI,
          client_id: 'web-app',
          client_secret: secrets['web-app'],
          ...extra,
        })
        .expect(status)
    ).body as Record<string, string>;

  const refresh = (refreshToken: string, resource?: string) =>
    request(app.getHttpServer()).post(`${PROTOCOL}/token`).type('form').send({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: 'web-app',
      client_secret: secrets['web-app'],
      resource,
    });

  const introspectAs = async (clientId: string, token: string) =>
    (
      await request(app.getHttpServer())
        .post(`${PROTOCOL}/token/introspect`)
        .type('form')
        .send({ token, client_id: clientId, client_secret: secrets[clientId] })
        .expect(200)
    ).body as Record<string, unknown>;

  const clientCredentials = (
    clientId: string,
    resource?: string,
    scope?: string,
  ) =>
    request(app.getHttpServer())
      .post(`${PROTOCOL}/token`)
      .type('form')
      .send({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: secrets[clientId],
        resource,
        ...(scope === undefined ? {} : { scope }),
      });

  /** The error an authorization request is redirected back with. */
  const authorizeError = async (params: Record<string, string>) => {
    const res = await new Browser(app).get(
      authorizeUrl(REALM, { client_id: 'web-app', ...params }),
    );
    expect(res.status).toBe(302);
    const url = new URL(res.headers['location'] as string);
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT_URI);
    expect(url.searchParams.get('code')).toBeNull();
    return url.searchParams.get('error');
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
    username = (await createUser(ctx.prisma, seeded.realm.id, 'api-user'))
      .username;

    // The API: a resource server, named by its resource identifier.
    await createClient({
      clientId: 'orders-api',
      grantTypes: ['client_credentials'],
      resourceIdentifier: API,
    });
    // The frontend that calls it, and a client that has nothing to do with it.
    await createClient({
      clientId: 'web-app',
      grantTypes: ['authorization_code', 'refresh_token'],
      redirectUris: [REDIRECT_URI],
    });
    await createClient({
      clientId: 'third-party',
      grantTypes: ['client_credentials'],
    });

    // The API's permission, which the frontend may ask for, and one it may not.
    const ordersRead = await createScope('orders:read');
    const ordersWrite = await createScope('orders:write');
    await createClient({
      clientId: 'orders-reader',
      grantTypes: ['client_credentials'],
    });
    await createClient({
      clientId: 'orders-writer',
      grantTypes: ['client_credentials'],
    });
    for (const [clientId, clientScopeId] of [
      ['web-app', ordersRead],
      ['orders-reader', ordersRead],
      ['orders-writer', ordersWrite],
    ]) {
      await admin('post', `/clients/${clientId}/optional-client-scopes`)
        .send({ clientScopeId })
        .expect(201);
    }
  }, 30_000);

  afterAll(async () => {
    await ctx?.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx?.cleanup();
  });

  it('issues the frontend a token for the API, which the API can introspect and no one else', async () => {
    const { page, code } = await signIn({
      scope: 'openid orders:read',
      resource: API,
    });
    // The login form carries the resource through the sign-in.
    expect(page.text).toContain(`name="resource" value="${API}"`);

    const body = await exchange(code);
    const token = claims(body.access_token);
    expect(token['aud']).toBe(API);
    expect(token['azp']).toBe('web-app');
    expect((token['scope'] as string).split(' ')).toContain('orders:read');
    expect(body.scope.split(' ')).toContain('orders:read');

    // The API: a resource server named in aud.
    const asApi = await introspectAs('orders-api', body.access_token);
    expect(asApi).toMatchObject({
      active: true,
      aud: API,
      azp: 'web-app',
      sub: expect.any(String),
    });
    expect((asApi['scope'] as string).split(' ')).toContain('orders:read');
    // The client the token was issued to, still.
    expect((await introspectAs('web-app', body.access_token)).active).toBe(
      true,
    );
    // Anyone else.
    expect(await introspectAs('third-party', body.access_token)).toEqual({
      active: false,
    });

    // A refresh keeps the audience.
    const refreshed = await refresh(body.refresh_token).expect(200);
    expect(claims(refreshed.body.access_token)['aud']).toBe(API);
  });

  it('accepts the resource on the token request too', async () => {
    const { code } = await signIn({ scope: 'openid orders:read' });

    const body = await exchange(code, { resource: API });

    expect(claims(body.access_token)['aud']).toBe(API);
    expect((await introspectAs('orders-api', body.access_token)).active).toBe(
      true,
    );
  });

  it.each(['authorization', 'token'])(
    'refuses a code with no granted scopes and a resource on the %s request',
    async (step) => {
      const { code } = await signIn({
        scope: 'unknown-permission',
        ...(step === 'authorization' ? { resource: API } : {}),
      });
      const result = await exchange(
        code,
        step === 'token' ? { resource: API } : {},
        400,
      );
      expect(result.error).toBe('invalid_scope');
      expect(result).not.toHaveProperty('access_token');
    },
  );

  it('refuses to add a resource to an empty grant without spending the refresh token', async () => {
    const { code } = await signIn({ scope: 'unknown-permission' });
    const original = await exchange(code);
    expect(original).not.toHaveProperty('scope');

    const refused = await refresh(original.refresh_token, API).expect(400);
    expect(refused.body.error).toBe('invalid_scope');
    expect(refused.body).not.toHaveProperty('access_token');
    const retry = await refresh(original.refresh_token).expect(200);
    const token = claims(retry.body.access_token);
    expect(token.aud).toBe('web-app');
    expect(token).not.toHaveProperty('scope');
  });

  it('issues a client that asks for neither the same token as before', async () => {
    const { page, code } = await signIn({ scope: 'openid profile email' });
    expect(page.text).not.toContain('name="resource"');

    const body = await exchange(code);
    const token = claims(body.access_token);
    // The client itself, as a string; the scope of its built-in scopes.
    expect(token['aud']).toBe('web-app');
    expect(token['azp']).toBe('web-app');
    // Built-in scopes only: the client's optional orders:read is not added.
    const scopes = (token['scope'] as string).split(' ');
    expect(scopes).toEqual(expect.arrayContaining(['openid', 'profile']));
    expect(
      scopes.every((s) =>
        ['openid', 'profile', 'email', 'roles', 'offline_access'].includes(s),
      ),
    ).toBe(true);
    expect(body.scope).toBe(token['scope']);
    // Only the client may introspect it, as before.
    expect((await introspectAs('web-app', body.access_token)).active).toBe(
      true,
    );
    expect(await introspectAs('orders-api', body.access_token)).toEqual({
      active: false,
    });
  });

  it.each([
    ['orders-reader', 'orders:read', 'orders:write'],
    ['orders-writer', 'orders:write', 'orders:read'],
  ])(
    'issues only the requested permission held by %s',
    async (clientId, held, other) => {
      const { body } = await clientCredentials(clientId, API, held).expect(200);
      expect(body.scope).toBe(held);
      expect(claims(body.access_token)).toMatchObject({
        aud: API,
        azp: clientId,
        scope: held,
      });
      expect(await introspectAs('orders-api', body.access_token)).toMatchObject(
        {
          active: true,
          scope: held,
        },
      );
      const denied = await clientCredentials(clientId, API, other).expect(400);
      expect(denied.body.error).toBe('invalid_scope');
    },
  );

  it.each(['orders-reader', 'orders-writer', 'third-party'])(
    'refuses a resource with no granted scope for %s',
    async (clientId) => {
      const { body } = await clientCredentials(clientId, API).expect(400);
      expect(body).toMatchObject({
        error: 'invalid_scope',
        error_description: expect.stringContaining('Assign a client scope'),
      });
      expect(body).not.toHaveProperty('access_token');
    },
  );

  it('requires a scope when the client ID itself matches the API URI', async () => {
    await createClient({ clientId: API, grantTypes: ['client_credentials'] });
    const denied = await clientCredentials(API).expect(400);
    expect(denied.body.error).toBe('invalid_scope');
    expect(denied.body).not.toHaveProperty('access_token');
  });

  it('issues an audience array when the client requests two resources', async () => {
    const inventory = 'https://inventory.example.com';
    await createClient({
      clientId: 'inventory-api',
      grantTypes: ['client_credentials'],
      resourceIdentifier: inventory,
    });

    const resources = `${API} ${inventory}`;
    const denied = await clientCredentials('orders-reader', resources).expect(
      400,
    );
    expect(denied.body.error).toBe('invalid_scope');
    const response = await clientCredentials(
      'orders-reader',
      resources,
      'orders:read',
    ).expect(200);
    const { access_token } = response.body as { access_token: string };
    expect(claims(access_token)['aud']).toEqual([API, inventory]);
    expect((await introspectAs('inventory-api', access_token)).active).toBe(
      true,
    );
  });

  describe('requiring an API scope', () => {
    const strict = 'https://strict.example.com';

    beforeAll(async () => {
      await createClient({
        clientId: 'strict-api',
        resourceIdentifier: strict,
        apiScopes: ['orders:read'],
        requireApiScope: true,
      });
    });

    it('accepts a built-in scope only at the API that does not require its own scopes', async () => {
      const allowed = await clientCredentials(
        'third-party',
        API,
        'profile',
      ).expect(200);
      expect(claims(allowed.body.access_token)).toMatchObject({
        aud: API,
        scope: 'profile',
      });
      const denied = await clientCredentials(
        'third-party',
        strict,
        'profile',
      ).expect(400);
      expect(denied.body).toMatchObject({
        error: 'invalid_scope',
        error_description: expect.stringContaining('API scope'),
      });
      expect(denied.body).not.toHaveProperty('access_token');
    });

    it('checks client credentials for a listed permission and preserves other scopes', async () => {
      const denied = await clientCredentials(
        'orders-writer',
        strict,
        'orders:write',
      ).expect(400);
      expect(denied.body.error).toBe('invalid_scope');
      const allowed = await clientCredentials(
        'orders-reader',
        strict,
        'orders:read profile',
      ).expect(200);
      expect(claims(allowed.body.access_token)).toMatchObject({
        aud: strict,
        scope: 'profile orders:read',
        typ: 'Bearer',
      });
    });

    it('requires a match for each API in the audience', async () => {
      const write = 'https://write.example.com';
      await createClient({
        clientId: 'write-api',
        resourceIdentifier: write,
        apiScopes: ['orders:write'],
        requireApiScope: true,
      });
      const denied = await clientCredentials(
        'orders-reader',
        `${strict} ${write}`,
        'orders:read',
      ).expect(400);
      expect(denied.body.error).toBe('invalid_scope');
      const allowed = await clientCredentials(
        'orders-reader',
        `${strict} ${API}`,
        'orders:read',
      ).expect(200);
      expect(claims(allowed.body.access_token).aud).toEqual([strict, API]);
    });

    it('checks a URI used as the ordinary client ID', async () => {
      await createClient({
        clientId: strict,
        grantTypes: ['client_credentials'],
      });
      const denied = await clientCredentials(
        strict,
        undefined,
        'profile',
      ).expect(400);
      expect(denied.body.error).toBe('invalid_scope');
    });

    it('refuses an unrelated grant at authorization and when first naming the API at redemption', async () => {
      expect(
        await authorizeError({ scope: 'openid profile', resource: strict }),
      ).toBe('invalid_scope');
      const { code } = await signIn({ scope: 'openid profile' });
      const denied = await exchange(code, { resource: strict }, 400);
      expect(denied.error).toBe('invalid_scope');
      expect(denied).not.toHaveProperty('access_token');
    });

    it('issues and refreshes an authorized grant but refuses narrowing away the API scope', async () => {
      const { code } = await signIn({
        scope: 'openid orders:read',
        resource: strict,
      });
      const body = await exchange(code);
      expect(claims(body.access_token).aud).toBe(strict);
      const denied = await refresh(body.refresh_token)
        .send({ scope: 'openid' })
        .expect(400);
      expect(denied.body.error).toBe('invalid_scope');
      const retry = await refresh(body.refresh_token).expect(200);
      expect(claims(retry.body.access_token).aud).toBe(strict);
      expect(retry.body.scope.split(' ')).toContain('orders:read');
    });

    it('rechecks stored codes and refresh tokens after an admin turns enforcement on', async () => {
      const resource = 'https://migrating.example.com';
      await createClient({
        clientId: 'migrating-api',
        resourceIdentifier: resource,
        apiScopes: ['orders:read'],
      });
      const grant = { scope: 'openid profile', resource };
      const original = await exchange((await signIn(grant)).code);
      const rotated = await refresh(original.refresh_token).expect(200);
      expect(claims(rotated.body.access_token).aud).toBe(resource);
      const { code } = await signIn(grant);
      await admin('put', '/clients/migrating-api')
        .send({ requireApiScope: true })
        .expect(200);
      expect((await exchange(code, {}, 400)).error).toBe('invalid_scope');
      const denied = await refresh(rotated.body.refresh_token).expect(400);
      expect(denied.body.error).toBe('invalid_scope');
      await admin('put', '/clients/migrating-api')
        .send({ enabled: false })
        .expect(200);
      expect(await authorizeError(grant)).toBe('invalid_target');
      const stored = await refresh(rotated.body.refresh_token).expect(400);
      expect(stored.body.error).toBe('invalid_scope');
      await admin('put', '/clients/migrating-api')
        .send({ enabled: true, requireApiScope: false })
        .expect(200);
      await refresh(rotated.body.refresh_token).expect(200);
    });

    it('validates updates and fails closed if the last listed scope is deleted', async () => {
      const resource = 'https://removed.example.com';
      const scopeId = await createScope('removed:read');
      await createClient({
        clientId: 'removed-api',
        resourceIdentifier: resource,
        apiScopes: ['removed:read'],
        requireApiScope: true,
      });
      const path = '/clients/removed-api';
      const before = await admin('get', path).expect(200);
      expect(before.body).toMatchObject({
        apiScopes: ['removed:read'],
        requireApiScope: true,
      });
      await admin('put', path).send({ apiScopes: [] }).expect(400);
      await admin('put', path)
        .send({ apiScopes: ['no-such-scope'] })
        .expect(400);
      await admin('delete', `/client-scopes/${scopeId}`).expect(204);
      const after = await admin('get', path).expect(200);
      expect(after.body).toMatchObject({
        apiScopes: [],
        requireApiScope: true,
      });
      const denied = await clientCredentials(
        'third-party',
        resource,
        'profile',
      ).expect(400);
      expect(denied.body.error).toBe('invalid_scope');
      const restored = await admin('put', path)
        .send({ apiScopes: ['orders:read'] })
        .expect(200);
      expect(restored.body).toMatchObject({
        apiScopes: ['orders:read'],
        requireApiScope: true,
      });
      await clientCredentials('orders-reader', resource, 'orders:read').expect(
        200,
      );
      await admin('put', path)
        .send({ apiScopes: [], requireApiScope: false })
        .expect(200);
      await clientCredentials('third-party', resource, 'profile').expect(200);
    });

    it.each([
      { requireApiScope: true },
      { requireApiScope: null },
      { apiScopes: null },
      { apiScopes: ['missing:scope'] },
      { apiScopes: ['<script>'] },
    ])('refuses invalid settings on create (%j)', async (settings) => {
      const refused = await admin('post', '/clients')
        .send({
          clientId: 'bad-api',
          resourceIdentifier: 'https://bad.example.com',
          ...settings,
        })
        .expect(400);
      expect(JSON.stringify(refused.body)).not.toContain('<script>');
    });
  });

  it('refuses an unknown resource with invalid_target', async () => {
    expect(
      await authorizeError({ resource: 'https://unknown.example.com' }),
    ).toBe('invalid_target');

    const res = await clientCredentials(
      'third-party',
      'https://unknown.example.com',
    ).expect(400);
    expect(res.body).toMatchObject({ error: 'invalid_target' });
  });

  it("refuses a client scope that is not the client's with invalid_scope", async () => {
    expect(await authorizeError({ scope: 'openid orders:write' })).toBe(
      'invalid_scope',
    );
  });

  it("lists the realm's client scopes in discovery", async () => {
    const res = await request(app.getHttpServer())
      .get(`/realms/${REALM}/.well-known/openid-configuration`)
      .expect(200);

    expect(res.body.scopes_supported).toEqual(
      expect.arrayContaining(['openid', 'profile', 'orders:read']),
    );
    expect(res.body.scopes_supported).not.toContain('web-origins');
  });

  it('refuses a second client with the same resource identifier', async () => {
    await admin('post', '/clients')
      .send({ clientId: 'orders-api-2', resourceIdentifier: API })
      .expect(409);
  });

  it('refuses a client scope name with markup, without echoing it, and discovery never shows it', async () => {
    const name = '<script>x</script>';
    const res = await admin('post', '/client-scopes')
      .send({ name })
      .expect(400);
    expect(JSON.stringify(res.body)).not.toContain('<script>');
    expect(JSON.stringify(res.body)).toContain(
      'name may contain only letters, digits and : . _ - / * (1 to 255 characters)',
    );

    // A name stored before the rule (here, written behind the API) keeps
    // working but is never listed in the public discovery document.
    await ctx.prisma.clientScope.create({
      data: { realmId: seeded.realm.id, name: '<b>legacy</b>' },
    });
    const discovery = await request(app.getHttpServer())
      .get(`/realms/${REALM}/.well-known/openid-configuration`)
      .expect(200);
    expect(JSON.stringify(discovery.body)).not.toContain('<script>');
    expect(JSON.stringify(discovery.body)).not.toContain('legacy');
    expect(discovery.body.scopes_supported).toContain('orders:read');
  });
});
