import { decodeJwt } from 'jose';
import { Browser, csrfFrom } from './helpers/browser';
import {
  authorizeAsUser,
  ensureThemeViews,
  TEST_PASSWORD,
  TEST_REDIRECT_URI,
} from './helpers/user-tokens';
import { authorizeUrl, createClient } from './helpers/auth-flow';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { userTokenResponse, userTokens } from './helpers/user-tokens';

describe('OAuth2 / OIDC Token Flows (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM_NAME = 'oauth-realm';
  const TOKEN_URL = `/realms/${REALM_NAME}/protocol/openid-connect/token`;
  const INTROSPECT_URL = `/realms/${REALM_NAME}/protocol/openid-connect/token/introspect`;
  const REVOKE_URL = `/realms/${REALM_NAME}/protocol/openid-connect/revoke`;
  const USERINFO_URL = `/realms/${REALM_NAME}/protocol/openid-connect/userinfo`;

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    seeded = await ctx.seedTestRealm(REALM_NAME);
  });

  afterAll(async () => {
    if (!ctx) return;
    await ctx.prisma.realm
      .delete({ where: { name: REALM_NAME } })
      .catch(() => {});
    await ctx.cleanup();
  });

  // ─── 1. CLIENT CREDENTIALS GRANT ─────────────────────────────

  describe('Client Credentials Grant', () => {
    it('accepts JSON values in fields that client credentials does not use', async () => {
      const res = await request(app.getHttpServer())
        .post(TOKEN_URL)
        .send({
          grant_type: 'client_credentials',
          client_id: 'test-client',
          client_secret: 'test-client-secret',
          refresh_token: null,
          extension: 1,
        })
        .expect(200);
      expect(res.body.access_token).toEqual(expect.any(String));
    });

    it('should return an access_token with no refresh_token', async () => {
      const res = await request(app.getHttpServer())
        .post(TOKEN_URL)
        .type('form')
        .send({
          grant_type: 'client_credentials',
          client_id: 'test-client',
          client_secret: 'test-client-secret',
        })
        .expect(200);

      expect(res.body).toHaveProperty('access_token');
      expect(res.body).toHaveProperty('token_type', 'Bearer');
      expect(res.body).toHaveProperty('expires_in');
      expect(typeof res.body.expires_in).toBe('number');
      expect(res.body).not.toHaveProperty('refresh_token');
    });
  });

  // ─── 2. AUTHORIZATION CODE GRANT (hosted login) ──────────────

  describe('Authorization Code Grant', () => {
    it('should return access_token, refresh_token, and id_token when scope=openid', async () => {
      const res = await userTokenResponse(app, {
        realm: REALM_NAME,
        scope: 'openid',
      });
      expect(res.status).toBe(200);

      expect(res.body).toHaveProperty('access_token');
      expect(res.body).toHaveProperty('refresh_token');
      expect(res.body).toHaveProperty('id_token');
      expect(res.body).toHaveProperty('token_type', 'Bearer');
      expect(typeof res.body.access_token).toBe('string');
      expect(typeof res.body.refresh_token).toBe('string');
      expect(typeof res.body.id_token).toBe('string');
    });
  });

  describe('Authorization response modes and validation', () => {
    it.each(['query', 'fragment'])(
      'returns code and state in the requested %s',
      async (mode) => {
        const { browser } = await authorizeAsUser(app, { realm: REALM_NAME });
        const response = await browser.get(
          authorizeUrl(REALM_NAME, { response_mode: mode, prompt: 'none' }),
        );
        expect(response.status).toBe(302);
        const callback = new URL(response.headers['location'] as string);
        const fields =
          mode === 'query'
            ? callback.searchParams
            : new URLSearchParams(callback.hash.slice(1));
        expect(fields.get('code')).toMatch(/^[a-f0-9]+$/);
        expect(fields.get('state')).toBe('xyz');
        if (mode === 'fragment') expect(callback.search).toBe('');
      },
    );

    it.each(['form_post', 'fragment'])(
      'completes password sign-in with response_mode=%s and redeems the code',
      async (mode) => {
        ensureThemeViews(app);
        const browser = new Browser(app);
        const response = await browser.get(
          authorizeUrl(REALM_NAME, { response_mode: mode }),
        );
        expect(response.status).toBe(302);
        const login = await browser.get(response.headers['location'] as string);
        expect(login.status).toBe(200);
        const form = Object.fromEntries(
          Array.from(
            login.text.matchAll(
              /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
            ),
            ([, name, value]) => [name, value],
          ),
        );
        expect(form.response_mode).toBe(mode);
        const reply = await browser.post(`/realms/${REALM_NAME}/login`, {
          ...form,
          username: 'testuser',
          password: TEST_PASSWORD,
          _csrf: csrfFrom(login.text),
        });

        let code: string | null | undefined;
        if (mode === 'form_post') {
          expect(reply.status).toBe(200);
          expect(reply.headers['cache-control']).toBe('no-store');
          const csp = reply.headers['content-security-policy'] as string;
          expect(csp).toContain('form-action http://localhost:3000');
          const nonce = /<script nonce="([^"]+)"/.exec(reply.text)?.[1];
          expect(nonce).toBeTruthy();
          expect(csp).toContain(`'nonce-${nonce}'`);
          expect(reply.text).toContain(
            `method="POST" action="${TEST_REDIRECT_URI}"`,
          );
          expect(reply.text).toContain('.submit();');
          expect(reply.text).toContain('name="state" value="xyz"');
          code = /name="code" value="([^"]+)"/.exec(reply.text)?.[1];
        } else {
          expect(reply.status).toBe(302);
          const callback = new URL(reply.headers['location'] as string);
          expect(callback.origin + callback.pathname).toBe(TEST_REDIRECT_URI);
          expect(callback.search).toBe('');
          const fields = new URLSearchParams(callback.hash.slice(1));
          expect(fields.get('state')).toBe('xyz');
          code = fields.get('code');
        }
        expect(code).toMatch(/^[a-f0-9]+$/);
        await request(app.getHttpServer())
          .post(TOKEN_URL)
          .type('form')
          .send({
            grant_type: 'authorization_code',
            client_id: 'test-client',
            client_secret: 'test-client-secret',
            redirect_uri: TEST_REDIRECT_URI,
            code,
          })
          .expect(200);
      },
    );

    it.each([
      [{ response_mode: 'example' }, 'Unsupported response_mode'],
      [
        { code_challenge: 'challenge' },
        'code_challenge_method=S256 is required',
      ],
    ] as const)(
      'returns invalid_request to the registered callback for %j',
      async (params, description) => {
        const response = await request(app.getHttpServer())
          .get(authorizeUrl(REALM_NAME, params))
          .expect(302);
        const callback = new URL(response.headers['location'] as string);
        expect(callback.origin + callback.pathname).toBe(TEST_REDIRECT_URI);
        expect(callback.searchParams.get('error')).toBe('invalid_request');
        expect(callback.searchParams.get('error_description')).toBe(
          description,
        );
        expect(callback.searchParams.get('state')).toBe('xyz');
      },
    );

    it.each(['scope', 'state'])(
      'rejects a repeated %s with a themed 400',
      async (param) => {
        ensureThemeViews(app);
        await request(app.getHttpServer())
          .get(`${authorizeUrl(REALM_NAME)}&${param}=repeated`)
          .expect('Content-Type', /html/)
          .expect(400);
      },
    );

    it('does not give an assigned client removed built-in scopes', async () => {
      const client = await createClient(
        ctx.prisma,
        seeded.realm.id,
        'assigned-scopes',
      );
      const openid = await ctx.prisma.clientScope.upsert({
        where: { realmId_name: { realmId: seeded.realm.id, name: 'openid' } },
        update: {},
        create: { realmId: seeded.realm.id, name: 'openid' },
      });
      await ctx.prisma.clientOptionalScope.create({
        data: { clientId: client.id, clientScopeId: openid.id },
      });
      const tokens = await userTokens(app, {
        realm: REALM_NAME,
        clientId: client.clientId,
        scope: 'openid profile email roles',
      });

      expect(tokens.scope).toBe('openid');
      expect(decodeJwt(tokens.id_token!)).not.toHaveProperty('email');
      expect(decodeJwt(tokens.access_token)).not.toHaveProperty(
        'preferred_username',
      );

      // The only assigned scope is optional, and this request omits it.
      const filtered = await userTokens(app, {
        realm: REALM_NAME,
        clientId: client.clientId,
        scope: 'profile email roles',
      });
      expect(filtered).not.toHaveProperty('scope');
      expect(decodeJwt(filtered.access_token)).not.toHaveProperty('scope');
      expect(filtered.id_token).toBeUndefined();
      expect(decodeJwt(filtered.access_token)).not.toHaveProperty(
        'realm_access',
      );
    });

    it('keeps built-in claims for a client with only a custom default scope', async () => {
      const client = await createClient(
        ctx.prisma,
        seeded.realm.id,
        'custom-default-only',
      );
      const scope = await ctx.prisma.clientScope.create({
        data: {
          realmId: seeded.realm.id,
          name: 'custom-default',
          protocol: 'openid-connect',
        },
      });
      await ctx.prisma.clientDefaultScope.create({
        data: { clientId: client.id, clientScopeId: scope.id },
      });
      const tokens = await userTokens(app, {
        realm: REALM_NAME,
        clientId: client.clientId,
        scope: 'openid profile email',
      });

      expect(tokens.scope?.split(' ')).toEqual(
        expect.arrayContaining([
          'openid',
          'profile',
          'email',
          'custom-default',
        ]),
      );
      expect(decodeJwt(tokens.id_token!)).toMatchObject({
        preferred_username: 'testuser',
        email: 'testuser@example.com',
      });
    });
  });

  // ─── 3. PASSWORD GRANT — REMOVED IN 1.0 ──────────────────────

  describe('Password Grant (removed in 1.0)', () => {
    it('answers unsupported_grant_type, even with the right password', async () => {
      const res = await request(app.getHttpServer())
        .post(TOKEN_URL)
        .type('form')
        .send({
          grant_type: 'password',
          client_id: 'test-client',
          client_secret: 'test-client-secret',
          username: 'testuser',
          password: 'TestPassword123!',
          scope: 'openid',
        })
        .expect(400);

      expect(res.body).toHaveProperty('error', 'unsupported_grant_type');
      expect(res.body).not.toHaveProperty('access_token');
    });
  });

  // ─── 5. REFRESH TOKEN GRANT ───────────────────────────────────

  describe('Refresh Token Grant', () => {
    it('should exchange a refresh_token for new tokens (rotation)', async () => {
      // Step 1: obtain tokens with the authorization code grant
      const tokenRes = {
        body: await userTokens(app, { realm: REALM_NAME, scope: 'openid' }),
      };

      const originalRefreshToken = tokenRes.body.refresh_token;
      expect(originalRefreshToken).toBeDefined();

      // Step 2: use the refresh_token to get new tokens
      const refreshRes = await request(app.getHttpServer())
        .post(TOKEN_URL)
        .type('form')
        .send({
          grant_type: 'refresh_token',
          refresh_token: originalRefreshToken,
          client_id: 'test-client',
          client_secret: 'test-client-secret',
        })
        .expect(200);

      expect(refreshRes.body).toHaveProperty('access_token');
      expect(refreshRes.body).toHaveProperty('refresh_token');
      expect(refreshRes.body).toHaveProperty('token_type', 'Bearer');

      // New refresh_token should differ from the old one (rotation)
      expect(refreshRes.body.refresh_token).not.toBe(originalRefreshToken);
    });
  });

  // ─── 6. TOKEN INTROSPECTION ───────────────────────────────────

  describe('Token Introspection', () => {
    it('should return active=true with claims for a valid access_token', async () => {
      // Obtain a token
      const tokenRes = {
        body: await userTokens(app, { realm: REALM_NAME, scope: 'openid' }),
      };

      const accessToken = tokenRes.body.access_token;

      // Introspect
      const introspectRes = await request(app.getHttpServer())
        .post(INTROSPECT_URL)
        .type('form')
        .send({
          token: accessToken,
          client_id: 'test-client',
          client_secret: 'test-client-secret',
        })
        .expect(200);

      expect(introspectRes.body).toHaveProperty('active', true);
      expect(introspectRes.body).toHaveProperty('sub');
      expect(introspectRes.body).toHaveProperty('iss');
    });
  });

  it('returns active:false to an API outside aud and active:true when resource names it', async () => {
    const resource = 'https://orders-api.example.test';
    const api = await createClient(ctx.prisma, seeded.realm.id, 'orders-api', {
      resourceIdentifier: resource,
    });
    const introspect = (token: string) =>
      request(app.getHttpServer())
        .post(INTROSPECT_URL)
        .type('form')
        .send({
          token,
          client_id: api.clientId,
          client_secret: 'test-client-secret',
        })
        .expect(200);
    const outsideAudience = await userTokens(app, {
      realm: REALM_NAME,
      scope: 'openid',
    });
    expect((await introspect(outsideAudience.access_token)).body).toEqual({
      active: false,
    });
    const inAudience = await userTokens(app, {
      realm: REALM_NAME,
      scope: 'openid',
      params: { resource },
    });
    expect((await introspect(inAudience.access_token)).body).toMatchObject({
      active: true,
      aud: resource,
    });
  });

  it.each([REVOKE_URL, INTROSPECT_URL])(
    'returns an OAuth error when %s omits token',
    async (url) => {
      await request(app.getHttpServer())
        .post(url)
        .type('form')
        .send({ client_id: 'test-client', client_secret: 'test-client-secret' })
        .expect(400, {
          error: 'invalid_request',
          error_description: 'token is required',
        });
    },
  );

  it('returns an OAuth error when scope appears twice in the token request', async () => {
    await request(app.getHttpServer())
      .post(TOKEN_URL)
      .type('form')
      .send('grant_type=client_credentials&scope=openid&scope=profile')
      .expect(400, {
        error: 'invalid_request',
        error_description: 'scope must be sent once as a string',
      });
  });

  // ─── 7. TOKEN REVOCATION ──────────────────────────────────────

  describe('Token Revocation', () => {
    it('should revoke a token so introspection returns active=false', async () => {
      // Obtain a token
      const tokenRes = {
        body: await userTokens(app, { realm: REALM_NAME, scope: 'openid' }),
      };

      const accessToken = tokenRes.body.access_token;

      // Revoke the token
      await request(app.getHttpServer())
        .post(REVOKE_URL)
        .type('form')
        .send({
          token: accessToken,
          client_id: 'test-client',
          client_secret: 'test-client-secret',
        })
        .expect(200);

      // Introspect — should now be inactive
      const introspectRes = await request(app.getHttpServer())
        .post(INTROSPECT_URL)
        .type('form')
        .send({
          token: accessToken,
          client_id: 'test-client',
          client_secret: 'test-client-secret',
        })
        .expect(200);

      expect(introspectRes.body).toHaveProperty('active', false);
    });
  });

  // ─── 8. USERINFO ENDPOINT ─────────────────────────────────────

  describe('Userinfo Endpoint', () => {
    it('sends a bare Bearer challenge when the token is absent', async () => {
      await request(app.getHttpServer())
        .get(USERINFO_URL)
        .expect('WWW-Authenticate', 'Bearer')
        .expect(401);
    });

    it.each(['Bearer', 'DPoP'])(
      'sends invalid_token and a %s challenge for an invalid token',
      async (scheme) => {
        await request(app.getHttpServer())
          .get(USERINFO_URL)
          .set('Authorization', `${scheme} malformed`)
          .expect(
            'WWW-Authenticate',
            `${scheme} error="invalid_token", error_description="Invalid access token"`,
          )
          .expect(401, {
            error: 'invalid_token',
            error_description: 'Invalid access token',
          });
      },
    );

    it('should return user claims when called with a valid Bearer token', async () => {
      // Obtain a token with profile and email scopes so userinfo returns those claims
      const tokenRes = {
        body: await userTokens(app, {
          realm: REALM_NAME,
          scope: 'openid profile email',
        }),
      };

      const accessToken = tokenRes.body.access_token;

      // Call userinfo
      const userinfoRes = await request(app.getHttpServer())
        .get(USERINFO_URL)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(userinfoRes.body).toHaveProperty('sub');
      expect(userinfoRes.body).toHaveProperty('preferred_username', 'testuser');
      expect(userinfoRes.body).toHaveProperty('email', 'testuser@example.com');
    });
  });

  // ─── 9. UNSUPPORTED GRANT TYPE ────────────────────────────────

  describe('Unsupported grant_type', () => {
    it('should return 400 for an unknown grant_type', async () => {
      const res = await request(app.getHttpServer())
        .post(TOKEN_URL)
        .type('form')
        .send({
          grant_type: 'foo',
          client_id: 'test-client',
          client_secret: 'test-client-secret',
        })
        .expect(400);

      expect(res.body).toHaveProperty('error');
    });
  });

  // ─── 10. CLIENT CREDENTIALS WITH WRONG SECRET ─────────────────

  describe('Client Credentials — wrong secret', () => {
    it('should return 401 when client_secret is incorrect', async () => {
      const res = await request(app.getHttpServer())
        .post(TOKEN_URL)
        .type('form')
        .send({
          grant_type: 'client_credentials',
          client_id: 'test-client',
          client_secret: 'wrong-secret',
        })
        .expect(401);

      expect(res.body).toHaveProperty('error');
    });
  });
});
