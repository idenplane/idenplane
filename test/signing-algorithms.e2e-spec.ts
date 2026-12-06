import { createHash } from 'crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createLocalJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  jwtVerify,
  type JSONWebKeySet,
} from 'jose';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';
import { CacheBusService } from '../src/cache/cache-bus.service';

/**
 * ES256 and EdDSA token signing, against a real database: a realm adds EC
 * P-256 and Ed25519 keys, clients choose the algorithm of their tokens
 * (admin API and dynamic client registration), the tokens verify against the
 * JWKS with jose, and everything that checks Idenplane's own tokens
 * (introspection, userinfo, refresh, logout's id_token_hint) accepts them.
 */
describe('ES256 and EdDSA signing (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  const REALM = 'e2e-signing-algorithms';
  const OIDC = `/realms/${REALM}/protocol/openid-connect`;
  const http = () => request(app.getHttpServer());
  const admin = (r: request.Test) =>
    r.set('x-admin-api-key', TEST_ADMIN_API_KEY);
  const secrets: Record<string, string> = {};

  const eventually = async <T>(check: () => Promise<T>, ms = 3000) => {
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

  const jwks = async () =>
    createLocalJWKSet(
      (await http().get(`${OIDC}/certs`).expect(200)).body as JSONWebKeySet,
    );

  const signIn = async (clientId: string) => {
    const res = await http()
      .post(`${OIDC}/token`)
      .type('form')
      .send({
        grant_type: 'password',
        client_id: clientId,
        client_secret: secrets[clientId],
        username: 'testuser',
        password: 'TestPassword123!',
        scope: 'openid',
      })
      .expect(200);
    return res.body as {
      access_token: string;
      id_token: string;
      refresh_token: string;
    };
  };

  const createClient = (clientId: string, body: Record<string, unknown>) =>
    admin(
      http()
        .post(`/admin/realms/${REALM}/clients`)
        .send({
          clientId,
          grantTypes: ['password', 'refresh_token'],
          redirectUris: ['https://app.example.com/cb'],
          ...body,
        }),
    );

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    await ctx.seedTestRealm(REALM);
    const bus = app.get(CacheBusService);
    await eventually(async () => expect(bus.isConnected()).toBe(true), 10_000);
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm
      .delete({ where: { name: REALM } })
      .catch(() => undefined);
    await ctx.cleanup();
  });

  it('refuses an algorithm the realm has no key for', async () => {
    const res = await createClient('too-early', {
      idTokenSignedResponseAlg: 'EdDSA',
    }).expect(400);
    expect(JSON.stringify(res.body)).toMatch(/no active EdDSA signing key/);
    await admin(
      http().put(`/admin/realms/${REALM}`).send({ defaultSigningAlg: 'ES256' }),
    ).expect(400);
    await createClient('bad-alg', {
      accessTokenSignedResponseAlg: 'HS256',
    }).expect(400);
  });

  it('adds ES256 and EdDSA keys, published in the JWKS and discovery', async () => {
    for (const algorithm of ['ES256', 'EdDSA']) {
      const res = await admin(
        http().post(`/admin/realms/${REALM}/keys/rotate`).send({ algorithm }),
      ).expect(200);
      expect(res.body.retired).toEqual([]);
    }
    const keys = (
      await admin(http().get(`/admin/realms/${REALM}/keys`)).expect(200)
    ).body as { algorithm: string; status: string }[];
    expect(
      keys
        .filter((k) => k.status === 'current')
        .map((k) => k.algorithm)
        .sort(),
    ).toEqual(['ES256', 'EdDSA', 'RS256']);

    await eventually(async () => {
      const set = (await http().get(`${OIDC}/certs`).expect(200)).body as {
        keys: Record<string, string>[];
      };
      expect(
        set.keys.map((k) => [k['kty'], k['crv'], k['alg'], k['use']]).sort(),
      ).toEqual(
        [
          ['EC', 'P-256', 'ES256', 'sig'],
          ['OKP', 'Ed25519', 'EdDSA', 'sig'],
          ['RSA', undefined, 'RS256', 'sig'],
        ].sort(),
      );
      // The realm default's key first; no private parts.
      expect(set.keys[0]!['alg']).toBe('RS256');
      expect(set.keys.every((k) => k['d'] === undefined)).toBe(true);
    });
    await eventually(async () => {
      const discovery = (
        await http()
          .get(`/realms/${REALM}/.well-known/openid-configuration`)
          .expect(200)
      ).body as Record<string, unknown>;
      expect(discovery['id_token_signing_alg_values_supported']).toEqual([
        'RS256',
        'ES256',
        'EdDSA',
      ]);
    });
    // SAML keeps signing with RSA: its metadata has the RS256 key only.
    const metadata = (
      await http().get(`/realms/${REALM}/protocol/saml/descriptor`).expect(200)
    ).text;
    expect(metadata.match(/<KeyDescriptor use="signing">/g)).toHaveLength(1);
  });

  it.each([
    ['es-client', 'ES256', 'sha256'],
    ['ed-client', 'EdDSA', 'sha512'],
  ])(
    '%s gets %s tokens that verify, introspect, answer userinfo and refresh',
    async (clientId, alg, hash) => {
      const created = await createClient(clientId, {
        idTokenSignedResponseAlg: alg,
        accessTokenSignedResponseAlg: alg,
      }).expect(201);
      expect(created.body).toMatchObject({
        idTokenSignedResponseAlg: alg,
        accessTokenSignedResponseAlg: alg,
      });
      secrets[clientId] = created.body.clientSecret as string;

      const tokens = await eventually(() => signIn(clientId));
      const keySet = await jwks();
      for (const token of [tokens.access_token, tokens.id_token]) {
        const header = decodeProtectedHeader(token);
        expect(header.alg).toBe(alg);
        expect(header.kid).toEqual(expect.any(String));
        await jwtVerify(token, keySet, { algorithms: [alg] });
      }
      // at_hash with the hash of the ID token's algorithm (OIDC Core
      // 3.3.2.11; SHA-512 for Ed25519).
      const digest = createHash(hash).update(tokens.access_token).digest();
      expect(decodeJwt(tokens.id_token)['at_hash']).toBe(
        digest.subarray(0, digest.length / 2).toString('base64url'),
      );

      const introspection = await http()
        .post(`${OIDC}/token/introspect`)
        .type('form')
        .send({
          client_id: clientId,
          client_secret: secrets[clientId],
          token: tokens.access_token,
        })
        .expect(200);
      expect(introspection.body.active).toBe(true);

      const userinfo = await http()
        .get(`${OIDC}/userinfo`)
        .set('Authorization', `Bearer ${tokens.access_token}`)
        .expect(200);
      expect(userinfo.body.sub).toBe(decodeJwt(tokens.access_token).sub);

      const refreshed = await http()
        .post(`${OIDC}/token`)
        .type('form')
        .send({
          grant_type: 'refresh_token',
          client_id: clientId,
          client_secret: secrets[clientId],
          refresh_token: tokens.refresh_token,
        })
        .expect(200);
      expect(decodeProtectedHeader(refreshed.body.access_token).alg).toBe(alg);
      expect(decodeProtectedHeader(refreshed.body.id_token).alg).toBe(alg);

      // RP-initiated logout takes the ID token as id_token_hint and ends
      // the session: its refresh token stops working.
      await http()
        .get(`${OIDC}/logout`)
        .query({ id_token_hint: refreshed.body.id_token });
      await http()
        .post(`${OIDC}/token`)
        .type('form')
        .send({
          grant_type: 'refresh_token',
          client_id: clientId,
          client_secret: secrets[clientId],
          refresh_token: refreshed.body.refresh_token,
        })
        .expect(400);
    },
  );

  it('a client that chose nothing keeps RS256 until the realm default changes', async () => {
    secrets['test-client'] = 'test-client-secret';
    expect(
      decodeProtectedHeader((await signIn('test-client')).access_token).alg,
    ).toBe('RS256');
    await admin(
      http().put(`/admin/realms/${REALM}`).send({ defaultSigningAlg: 'ES256' }),
    ).expect(200);
    await eventually(async () =>
      expect(
        decodeProtectedHeader((await signIn('test-client')).id_token).alg,
      ).toBe('ES256'),
    );
    await admin(
      http().put(`/admin/realms/${REALM}`).send({ defaultSigningAlg: 'RS256' }),
    ).expect(200);
  });

  it('an algorithm still in use cannot lose its last key', async () => {
    const keys = (
      await admin(http().get(`/admin/realms/${REALM}/keys`)).expect(200)
    ).body as { kid: string; algorithm: string }[];
    const ed = keys.find((k) => k.algorithm === 'EdDSA')!;
    const res = await admin(
      http().delete(`/admin/realms/${REALM}/keys/${ed.kid}`),
    ).expect(409);
    expect(JSON.stringify(res.body)).toMatch(/ed-client/);
  });

  it('fails closed when a chosen algorithm loses its key: server_error, never RS256', async () => {
    // A client with RS256 access tokens and ES256 ID tokens: the ID token's
    // key is the one missing, and nothing may be written before that shows.
    const created = await createClient('mixed-client', {
      idTokenSignedResponseAlg: 'ES256',
    }).expect(201);
    secrets['mixed-client'] = created.body.clientSecret as string;
    const realm = await ctx.prisma.realm.findUniqueOrThrow({
      where: { name: REALM },
    });
    const sessions = () =>
      ctx.prisma.session.count({ where: { realmId: realm.id } });

    // A broken state the admin API refuses to create: the ES256 key is
    // deactivated in the database (the trigger evicts the cached key).
    await ctx.prisma.realmSigningKey.updateMany({
      where: { realmId: realm.id, algorithm: 'ES256' },
      data: { active: false },
    });
    try {
      for (const clientId of ['es-client', 'mixed-client']) {
        await eventually(async () => {
          const before = await sessions();
          const res = await http()
            .post(`${OIDC}/token`)
            .type('form')
            .send({
              grant_type: 'password',
              client_id: clientId,
              client_secret: secrets[clientId],
              username: 'testuser',
              password: 'TestPassword123!',
              scope: 'openid',
            })
            .expect(500);
          expect(res.body.error).toBe('server_error');
          expect(await sessions()).toBe(before);
        });
      }
      // Clients of other algorithms are unaffected.
      expect(
        decodeProtectedHeader((await signIn('ed-client')).id_token).alg,
      ).toBe('EdDSA');
    } finally {
      await ctx.prisma.realmSigningKey.updateMany({
        where: { realmId: realm.id, algorithm: 'ES256' },
        data: { active: true },
      });
    }
  });

  describe('dynamic client registration', () => {
    beforeAll(async () => {
      await admin(
        http()
          .put(`/admin/realms/${REALM}`)
          .send({
            clientRegistrationEnabled: true,
            clientRegistrationOpen: true,
            clientRegistrationRedirectHosts: ['app.example.com'],
          }),
      ).expect(200);
    });

    it('registers id_token_signed_response_alg and signs the ID token with it', async () => {
      const res = await http()
        .post(`/realms/${REALM}/clients-registrations/openid-connect`)
        .send({
          redirect_uris: ['https://app.example.com/cb'],
          id_token_signed_response_alg: 'EdDSA',
        })
        .expect(201);
      expect(res.body.id_token_signed_response_alg).toBe('EdDSA');
      const stored = await ctx.prisma.client.findFirstOrThrow({
        where: { clientId: res.body.client_id, realm: { name: REALM } },
      });
      expect(stored.idTokenSignedResponseAlg).toBe('EdDSA');

      // Left out: RS256 (OIDC Dynamic Client Registration 1.0 §2).
      const plain = await http()
        .post(`/realms/${REALM}/clients-registrations/openid-connect`)
        .send({ redirect_uris: ['https://app.example.com/cb'] })
        .expect(201);
      expect(plain.body.id_token_signed_response_alg).toBe('RS256');
    });

    it('refuses an algorithm Idenplane does not sign with', async () => {
      const res = await http()
        .post(`/realms/${REALM}/clients-registrations/openid-connect`)
        .send({
          redirect_uris: ['https://app.example.com/cb'],
          id_token_signed_response_alg: 'PS256',
        })
        .expect(400);
      expect(res.body.error).toBe('invalid_client_metadata');
    });
  });
});
