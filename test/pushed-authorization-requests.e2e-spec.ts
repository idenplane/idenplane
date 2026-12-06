import { createHash } from 'node:crypto';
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
import { forgetCachedRealm } from './helpers/realm-cache';

/**
 * Pushed authorization requests (RFC 9126): the PAR endpoint, request_uri
 * at the authorization endpoint, and requiring PAR per client and realm.
 */
describe('Pushed authorization requests (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM = 'e2e-par';
  const REDIRECT_URI = 'http://localhost:3000/callback';
  const SECRET = 'test-client-secret';
  const PUBLIC_CLIENT = 'par-public';
  const VERIFIER = 'v'.repeat(64);
  const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
  const base = `/realms/${REALM}/protocol/openid-connect`;
  const parUrl = `${base}/ext/par/request`;

  const confidential = (extra: Record<string, string> = {}) => ({
    client_id: 'test-client',
    client_secret: SECRET,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: 'openid',
    state: 'pushed-state',
    ...extra,
  });
  const publicRequest = (extra: Record<string, string> = {}) => ({
    client_id: PUBLIC_CLIENT,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: 'openid',
    state: 'public-state',
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    ...extra,
  });

  const push = (body: Record<string, string>) =>
    request(app.getHttpServer()).post(parUrl).type('form').send(body);

  const pushed = async (body: Record<string, string>) => {
    const res = await push(body).expect(201);
    return res.body.request_uri as string;
  };

  const authorizeUrl = (params: Record<string, string>) =>
    `${base}/auth?${new URLSearchParams(params).toString()}`;

  /** Follows the authorization endpoint to the login page and signs in. */
  const signIn = async (browser: Browser, authorize: string) => {
    const res = await browser.get(authorize);
    expect(res.status).toBe(302);
    const login = res.headers['location'] as string;
    expect(login).toContain(`/realms/${REALM}/login?`);
    const page = await browser.get(login);
    expect(page.status).toBe(200);
    const form = Object.fromEntries(
      new URL(login, 'http://localhost').searchParams,
    );
    return browser.post(`/realms/${REALM}/login`, {
      ...form,
      username: 'testuser',
      password: 'TestPassword123!',
      _csrf: csrfFrom(page.text),
    });
  };

  const callback = (res: request.Response) => {
    expect(res.status).toBe(302);
    const url = new URL(res.headers['location'] as string);
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT_URI);
    return url.searchParams;
  };

  const setClientRequirement = (clientId: string, value: boolean) =>
    ctx.prisma.client.updateMany({
      where: { realmId: seeded.realm.id, clientId },
      data: { requirePushedAuthorizationRequests: value },
    });

  const setRealmRequirement = async (value: boolean) => {
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { requirePushedAuthorizationRequests: value },
    });
    await forgetCachedRealm(seeded.realm);
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    useThemeViews(app);
    seeded = await ctx.seedTestRealm(REALM);
    await ctx.prisma.client.create({
      data: {
        realmId: seeded.realm.id,
        clientId: PUBLIC_CLIENT,
        clientType: 'PUBLIC',
        enabled: true,
        redirectUris: [REDIRECT_URI],
        webOrigins: [],
        grantTypes: ['authorization_code'],
      },
    });
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  afterEach(async () => {
    await setClientRequirement('test-client', false);
    await setClientRequirement(PUBLIC_CLIENT, false);
    await setRealmRequirement(false);
  });

  it('advertises the endpoint in discovery', async () => {
    const res = await request(app.getHttpServer())
      .get(`/realms/${REALM}/.well-known/openid-configuration`)
      .expect(200);
    expect(res.body.pushed_authorization_request_endpoint).toBe(
      `${process.env['BASE_URL'] ?? 'http://localhost:3000'}${parUrl}`,
    );
    expect(res.body.require_pushed_authorization_requests).toBe(false);
    expect(res.body.request_uri_parameter_supported).toBe(true);
    expect(res.body.request_parameter_supported).toBe(false);
  });

  it('pushes a confidential client’s request and signs in with its request_uri', async () => {
    const res = await push(confidential()).expect(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.request_uri).toMatch(
      /^urn:ietf:params:oauth:request_uri:[A-Za-z0-9_-]{43}$/,
    );
    expect(res.body.expires_in).toBe(60);

    const params = callback(
      await signIn(
        new Browser(app),
        authorizeUrl({
          client_id: 'test-client',
          request_uri: res.body.request_uri as string,
        }),
      ),
    );
    expect(params.get('state')).toBe('pushed-state');

    await request(app.getHttpServer())
      .post(`${base}/token`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: params.get('code'),
        redirect_uri: REDIRECT_URI,
        client_id: 'test-client',
        client_secret: SECRET,
      })
      .expect(200);
  });

  it('takes client_secret_basic as the token endpoint does', async () => {
    const body: Record<string, string> = confidential();
    delete body['client_id'];
    delete body['client_secret'];
    await request(app.getHttpServer())
      .post(parUrl)
      .auth('test-client', SECRET)
      .type('form')
      .send(body)
      .expect(201);
  });

  it('pushes a public client’s request with PKCE, and requires PKCE', async () => {
    const requestUri = await pushed(publicRequest());
    const params = callback(
      await signIn(
        new Browser(app),
        authorizeUrl({ client_id: PUBLIC_CLIENT, request_uri: requestUri }),
      ),
    );
    await request(app.getHttpServer())
      .post(`${base}/token`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: params.get('code'),
        redirect_uri: REDIRECT_URI,
        client_id: PUBLIC_CLIENT,
        code_verifier: VERIFIER,
      })
      .expect(200);

    const withoutPkce = publicRequest();
    delete (withoutPkce as Record<string, string>)['code_challenge'];
    delete (withoutPkce as Record<string, string>)['code_challenge_method'];
    const refused = await push(withoutPkce).expect(400);
    expect(refused.body.error).toBe('invalid_request');
  });

  it('refuses a request_uri used once already', async () => {
    const requestUri = await pushed(confidential());
    const url = authorizeUrl({
      client_id: 'test-client',
      request_uri: requestUri,
    });
    expect((await new Browser(app).get(url)).status).toBe(302);

    const again = await new Browser(app).get(url);
    expect(again.status).toBe(400);
    expect(again.headers['content-type']).toContain('text/html');
  });

  it('refuses an expired request_uri', async () => {
    const requestUri = await pushed(confidential());
    await ctx.prisma.pendingAction.update({
      where: {
        tokenHash: createHash('sha256').update(requestUri).digest('hex'),
      },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const res = await new Browser(app).get(
      authorizeUrl({ client_id: 'test-client', request_uri: requestUri }),
    );
    expect(res.status).toBe(400);
  });

  it('refuses another client’s request_uri, which stays usable by its own client', async () => {
    const requestUri = await pushed(confidential());

    const stolen = await new Browser(app).get(
      authorizeUrl({ client_id: PUBLIC_CLIENT, request_uri: requestUri }),
    );
    expect(stolen.status).toBe(400);

    const own = await new Browser(app).get(
      authorizeUrl({ client_id: 'test-client', request_uri: requestUri }),
    );
    expect(own.status).toBe(302);
  });

  it('ignores the parameters sent next to request_uri', async () => {
    const requestUri = await pushed(confidential());

    const res = await new Browser(app).get(
      authorizeUrl({
        client_id: 'test-client',
        request_uri: requestUri,
        redirect_uri: 'http://evil.example/cb',
        state: 'browser-state',
        scope: 'openid email',
      }),
    );
    expect(res.status).toBe(302);
    const login = new URL(res.headers['location'] as string, 'http://x');
    expect(login.searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
    expect(login.searchParams.get('state')).toBe('pushed-state');
    expect(login.searchParams.get('scope')).toBe('openid');
  });

  it('refuses a plain request from a client that requires PAR, and serves its pushed one', async () => {
    await setClientRequirement('test-client', true);
    // A state of its own: no request with these parameters was pushed.
    const plain = confidential({ state: 'plain-state' });
    delete (plain as Record<string, string>)['client_secret'];

    const refused = callback(await new Browser(app).get(authorizeUrl(plain)));
    expect(refused.get('error')).toBe('invalid_request');
    expect(refused.get('state')).toBe('plain-state');

    // Signing in on a hand-made login page URL does not get a code either.
    const browser = new Browser(app);
    const page = await browser.get(
      `/realms/${REALM}/login?${new URLSearchParams(plain).toString()}`,
    );
    const bypass = await browser.post(`/realms/${REALM}/login`, {
      ...plain,
      username: 'testuser',
      password: 'TestPassword123!',
      _csrf: csrfFrom(page.text),
    });
    expect(String(bypass.headers['location'] ?? '')).not.toContain('code=');

    const requestUri = await pushed(confidential({ state: 'required-state' }));
    const params = callback(
      await signIn(
        new Browser(app),
        authorizeUrl({ client_id: 'test-client', request_uri: requestUri }),
      ),
    );
    expect(params.get('code')).toBeTruthy();
    expect(params.get('state')).toBe('required-state');
  });

  it('refuses a plain request when the realm requires PAR, and says so in discovery', async () => {
    await setRealmRequirement(true);

    const discovery = await request(app.getHttpServer())
      .get(`/realms/${REALM}/.well-known/openid-configuration`)
      .expect(200);
    expect(discovery.body.require_pushed_authorization_requests).toBe(true);

    const plain = publicRequest({ state: 'realm-plain-state' });
    const refused = callback(await new Browser(app).get(authorizeUrl(plain)));
    expect(refused.get('error')).toBe('invalid_request');

    const requestUri = await pushed(publicRequest());
    const res = await new Browser(app).get(
      authorizeUrl({ client_id: PUBLIC_CLIENT, request_uri: requestUri }),
    );
    expect(res.status).toBe(302);
    expect(res.headers['location']).toContain(`/realms/${REALM}/login?`);
  });

  it('answers errors as JSON (RFC 9126 §2.3)', async () => {
    const wrongSecret = await push(confidential({ client_secret: 'nope' }));
    expect(wrongSecret.status).toBe(401);
    expect(wrongSecret.headers['content-type']).toContain('application/json');
    expect(wrongSecret.body.error).toBe('invalid_client');
    // Credentials in the body get no Basic challenge; the header gets one.
    expect(wrongSecret.headers['www-authenticate']).toBeUndefined();
    const {
      client_id: basicId,
      client_secret: basicSecret,
      ...rest
    } = confidential({
      client_secret: 'nope',
    });
    const wrongBasic = await request(app.getHttpServer())
      .post(parUrl)
      .auth(basicId, basicSecret)
      .type('form')
      .send(rest);
    expect(wrongBasic.status).toBe(401);
    expect(wrongBasic.body.error).toBe('invalid_client');
    expect(wrongBasic.headers['www-authenticate']).toContain(
      'error="invalid_client"',
    );

    const cases: [Record<string, string>, string][] = [
      [{ redirect_uri: 'http://evil.example/cb' }, 'invalid_request'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [
        { request_uri: 'urn:ietf:params:oauth:request_uri:x' },
        'invalid_request',
      ],
      [{ request: 'eyJhbGciOiJub25lIn0.e30.' }, 'request_not_supported'],
      [{ resource: 'https://unknown.example/api' }, 'invalid_target'],
    ];
    for (const [extra, error] of cases) {
      const res = await push(confidential(extra));
      expect({ extra, status: res.status, error: res.body.error }).toEqual({
        extra,
        status: 400,
        error,
      });
      expect(res.headers['content-type']).toContain('application/json');
    }
  });

  it('sets the request_uri lifespan through the admin API, within its range', async () => {
    const admin = (body: Record<string, unknown>) =>
      request(app.getHttpServer())
        .put(`/admin/realms/${REALM}`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send(body);

    await admin({ parRequestUriLifespan: 5 }).expect(400);
    await admin({ parRequestUriLifespan: 601 }).expect(400);
    await admin({ parRequestUriLifespan: 120 }).expect(200);

    const res = await push(confidential()).expect(201);
    expect(res.body.expires_in).toBe(120);

    await admin({ parRequestUriLifespan: 60 }).expect(200);
  });
});
