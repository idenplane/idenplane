import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createLocalJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  importPKCS8,
  jwtVerify,
  SignJWT,
  type JSONWebKeySet,
} from 'jose';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';
import { userTokens } from './helpers/user-tokens';

/**
 * Token exchange (RFC 8693), internal to a realm: a confidential client
 * trades a user's access token it was given for one meant for another
 * client of the same realm, never with more scope, only for audiences an
 * admin allowed it, and never with a refresh token.
 */
describe('Token exchange (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;

  const REALM = 'e2e-token-exchange';
  const OTHER_REALM = 'e2e-token-exchange-other';
  const GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';
  const ACCESS_TOKEN = 'urn:ietf:params:oauth:token-type:access_token';
  const http = () => request(app.getHttpServer());
  const tokenUrl = (realm: string) =>
    `/realms/${realm}/protocol/openid-connect/token`;

  let userId: string;
  let jobSecret: string;

  const admin = (method: 'post' | 'put', path: string) =>
    http()[method](path).set('x-admin-api-key', TEST_ADMIN_API_KEY);

  /** A user's access token issued to test-client (authorization code grant). */
  const userToken = async (realm = REALM, scope = 'openid profile email') =>
    (await userTokens(app, { realm, scope })) as unknown as {
      access_token: string;
      scope: string;
    };

  const exchange = (
    fields: Record<string, string>,
    client = { id: 'test-client', secret: 'test-client-secret' },
  ) =>
    http()
      .post(tokenUrl(REALM))
      .auth(client.id, client.secret)
      .type('form')
      .send({
        grant_type: GRANT,
        subject_token_type: ACCESS_TOKEN,
        ...fields,
      });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    const seeded = await ctx.seedTestRealm(REALM);
    userId = seeded.user.id;
    await ctx.seedTestRealm(OTHER_REALM);

    for (const clientId of ['orders-api', 'reports-api']) {
      await admin('post', `/admin/realms/${REALM}/clients`)
        .send({
          clientId,
          clientType: 'CONFIDENTIAL',
          grantTypes: ['client_credentials'],
          ...(clientId === 'reports-api' && {
            resourceIdentifier: 'https://reports.example.com',
          }),
        })
        .expect(201);
    }
    const job = await admin('post', `/admin/realms/${REALM}/clients`)
      .send({
        clientId: 'batch-job',
        clientType: 'CONFIDENTIAL',
        grantTypes: ['client_credentials'],
      })
      .expect(201);
    jobSecret = (job.body as { clientSecret: string }).clientSecret;

    // test-client may exchange, for orders-api only.
    await admin('put', `/admin/realms/${REALM}/clients/test-client`)
      .send({
        grantTypes: [
          'authorization_code',
          'client_credentials',
          'refresh_token',
          GRANT,
        ],
        tokenExchangeAudiences: ['orders-api'],
      })
      .expect(200);
  }, 60_000);

  afterAll(async () => {
    for (const name of [REALM, OTHER_REALM]) {
      await ctx.prisma.realm.delete({ where: { name } }).catch(() => {});
    }
    await ctx.cleanup();
  });

  it('advertises the grant in discovery', async () => {
    const res = await http()
      .get(`/realms/${REALM}/.well-known/openid-configuration`)
      .expect(200);
    expect(res.body.grant_types_supported).toContain(GRANT);
  });

  it('refuses an audience outside the client list a client was given', async () => {
    await admin('put', `/admin/realms/${REALM}/clients/test-client`)
      .send({ tokenExchangeAudiences: ['no-such-client'] })
      .expect(400);
  });

  it('exchanges a user token for one meant for an allowed audience', async () => {
    const subject = await userToken();

    const res = await exchange({
      subject_token: subject.access_token,
      audience: 'orders-api',
    }).expect(200);

    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      access_token: expect.any(String),
      issued_token_type: ACCESS_TOKEN,
      token_type: 'Bearer',
      expires_in: expect.any(Number),
      scope: subject.scope,
    });
    expect(res.body).not.toHaveProperty('refresh_token');
    expect(res.body).not.toHaveProperty('id_token');

    // What orders-api does: verify against the published keys.
    const jwks = (
      await http().get(`/realms/${REALM}/protocol/openid-connect/certs`)
    ).body as JSONWebKeySet;
    const { payload } = await jwtVerify(
      res.body.access_token as string,
      createLocalJWKSet(jwks),
      { audience: 'orders-api' },
    );
    const original = decodeJwt(subject.access_token);
    expect(payload).toMatchObject({
      sub: userId,
      aud: 'orders-api',
      azp: 'test-client',
      typ: 'Bearer',
      scope: subject.scope,
    });
    expect(payload).not.toHaveProperty('act');
    expect(payload.exp!).toBeLessThanOrEqual(original.exp!);
    expect(payload.jti).not.toBe(original.jti);
  });

  it('exchanges an unscoped service account token only for an ordinary client', async () => {
    const id = 'exchange-job';
    const created = await admin('post', `/admin/realms/${REALM}/clients`)
      .send({
        clientId: id,
        clientType: 'CONFIDENTIAL',
        grantTypes: ['client_credentials', GRANT],
        tokenExchangeAudiences: ['orders-api', 'reports-api'],
      })
      .expect(201);
    const secret = created.body.clientSecret as string;
    const subject = await http()
      .post(tokenUrl(REALM))
      .auth(id, secret)
      .type('form')
      .send({ grant_type: 'client_credentials' })
      .expect(200);
    expect(subject.body).not.toHaveProperty('scope');

    const denied = await exchange(
      { subject_token: subject.body.access_token, audience: 'reports-api' },
      { id, secret },
    ).expect(400);
    expect(denied.body.error).toBe('invalid_scope');
    expect(denied.body).not.toHaveProperty('access_token');

    const result = await exchange(
      { subject_token: subject.body.access_token, audience: 'orders-api' },
      { id, secret },
    ).expect(200);
    expect(result.body).not.toHaveProperty('scope');
    expect(decodeJwt(result.body.access_token)).not.toHaveProperty('scope');
  });

  it('narrows the scope on request and never widens it', async () => {
    const subject = await userToken();

    const narrowed = await exchange({
      subject_token: subject.access_token,
      audience: 'orders-api',
      scope: 'openid',
    }).expect(200);
    expect(narrowed.body.scope).toBe('openid');
    const payload = decodeJwt(narrowed.body.access_token as string);
    expect(payload.scope).toBe('openid');
    expect(payload).not.toHaveProperty('email');

    const widened = await exchange({
      subject_token: (await userToken(REALM, 'openid')).access_token,
      audience: 'orders-api',
      scope: 'openid email',
    }).expect(400);
    expect(widened.body.error).toBe('invalid_scope');
  });

  it('refuses an audience the client was not allowed', async () => {
    const subject = await userToken();
    for (const audience of ['reports-api', 'no-such-client']) {
      const res = await exchange({
        subject_token: subject.access_token,
        audience,
      }).expect(400);
      expect(res.body.error).toBe('invalid_target');
    }
  });

  it('refuses a client without exchange permission', async () => {
    const subject = await userToken();
    const res = await exchange(
      { subject_token: subject.access_token, audience: 'orders-api' },
      { id: 'batch-job', secret: jobSecret },
    ).expect(400);
    expect(res.body.error).toBe('unauthorized_client');
  });

  it("refuses another realm's token", async () => {
    const foreign = await userToken(OTHER_REALM);
    const res = await exchange({
      subject_token: foreign.access_token,
      audience: 'orders-api',
    }).expect(400);
    expect(res.body.error).toBe('invalid_request');
  });

  it('refuses an expired subject token', async () => {
    const subject = await userToken();
    // The same token, re-signed with the realm's key, expired a minute ago.
    const key = await ctx.prisma.realmSigningKey.findFirstOrThrow({
      where: { realm: { name: REALM }, active: true },
    });
    const now = Math.floor(Date.now() / 1000);
    const expired = await new SignJWT({
      ...decodeJwt(subject.access_token),
      iat: now - 600,
      exp: now - 60,
    })
      .setProtectedHeader(decodeProtectedHeader(subject.access_token) as never)
      .sign(await importPKCS8(key.privateKey, 'RS256'));

    const res = await exchange({
      subject_token: expired,
      audience: 'orders-api',
    }).expect(400);
    expect(res.body.error).toBe('invalid_request');
    expect(res.body.error_description).toMatch(/subject_token/);
  });

  it('refuses a token that was not issued to or for the client', async () => {
    // batch-job's own token, presented by test-client.
    const other = await http()
      .post(tokenUrl(REALM))
      .auth('batch-job', jobSecret)
      .type('form')
      .send({ grant_type: 'client_credentials' })
      .expect(200);
    const res = await exchange({
      subject_token: other.body.access_token as string,
      audience: 'orders-api',
    }).expect(400);
    expect(res.body.error).toBe('invalid_request');
  });

  it('names the actor in an act claim', async () => {
    const subject = await userToken();
    const actor = await http()
      .post(tokenUrl(REALM))
      .auth('batch-job', jobSecret)
      .type('form')
      .send({ grant_type: 'client_credentials' })
      .expect(200);
    const actorSub = decodeJwt(actor.body.access_token as string).sub;

    const res = await exchange({
      subject_token: subject.access_token,
      audience: 'orders-api',
      actor_token: actor.body.access_token as string,
      actor_token_type: ACCESS_TOKEN,
    }).expect(200);

    const payload = decodeJwt(res.body.access_token as string);
    expect(payload.sub).toBe(userId);
    expect(payload['act']).toEqual({ sub: actorSub, client_id: 'batch-job' });

    // An actor token needs its type.
    const untyped = await exchange({
      subject_token: subject.access_token,
      audience: 'orders-api',
      actor_token: actor.body.access_token as string,
    }).expect(400);
    expect(untyped.body.error).toBe('invalid_request');
  });

  it('records the exchange as a login event', async () => {
    await admin('put', `/admin/realms/${REALM}`)
      .send({ eventsEnabled: true })
      .expect(200);
    try {
      const subject = await userToken();
      await exchange({
        subject_token: subject.access_token,
        audience: 'orders-api',
      }).expect(200);
      await exchange({
        subject_token: subject.access_token,
        audience: 'reports-api',
      }).expect(400);

      const realm = await ctx.prisma.realm.findUniqueOrThrow({
        where: { name: REALM },
      });
      const types = async () =>
        (
          await ctx.prisma.loginEvent.findMany({
            where: {
              realmId: realm.id,
              type: { startsWith: 'TOKEN_EXCHANGE' },
            },
          })
        ).map((e) => e.type);
      for (let i = 0; i < 20 && (await types()).length < 2; i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(await types()).toEqual(
        expect.arrayContaining(['TOKEN_EXCHANGE', 'TOKEN_EXCHANGE_ERROR']),
      );
    } finally {
      await admin('put', `/admin/realms/${REALM}`)
        .send({ eventsEnabled: false })
        .expect(200);
    }
  });
});
