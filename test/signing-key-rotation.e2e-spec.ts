import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { decodeJwt, decodeProtectedHeader, importPKCS8, SignJWT } from 'jose';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { CacheBusService } from '../src/cache/cache-bus.service';
import { TEST_REDIRECT_URI, userTokens } from './helpers/user-tokens';

/**
 * Rotating a realm's signing key through the admin API, against a real
 * database: tokens signed before the rotation keep working until their key
 * is retired, new tokens carry the new key, the JWKS and SAML metadata
 * publish both, and an emergency rotation ends every old token at once.
 * Every process learns of a change from the database's own announcement
 * (realm_signing_keys has a cache trigger), so checks after a change retry
 * for a moment.
 */
describe('Signing key rotation (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  const REALM = 'e2e-signing-key-rotation';
  const OIDC = `/realms/${REALM}/protocol/openid-connect`;
  const http = () => request(app.getHttpServer());
  const admin = (r: request.Test) =>
    r.set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const eventually = async <T>(
    check: () => Promise<T>,
    ms = 3000,
  ): Promise<T> => {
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

  const signIn = async () => {
    const res = {
      body: await userTokens(app, { realm: REALM, scope: 'openid' }),
    };
    return {
      access: res.body.access_token as string,
      id: res.body.id_token as string,
      refresh: res.body.refresh_token as string,
    };
  };
  const kidOf = (jwt: string) => decodeProtectedHeader(jwt).kid;
  const userinfo = (access: string) =>
    http().get(`${OIDC}/userinfo`).set('Authorization', `Bearer ${access}`);
  const introspect = async (token: string) =>
    (
      await http()
        .post(`${OIDC}/token/introspect`)
        .type('form')
        .send({
          client_id: 'test-client',
          client_secret: 'test-client-secret',
          token,
        })
        .expect(200)
    ).body.active as boolean;
  const jwksKids = async () =>
    (
      (await http().get(`${OIDC}/certs`).expect(200)).body.keys as {
        kid: string;
      }[]
    ).map((k) => k.kid);

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    seeded = await ctx.seedTestRealm(REALM);
    // The fixture turns admin events off; rotations must be on the record.
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { adminEventsEnabled: true },
    });
    const bus = app.get(CacheBusService);
    await eventually(async () => expect(bus.isConnected()).toBe(true), 10_000);
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm
      .delete({ where: { name: REALM } })
      .catch(() => undefined);
    await ctx.cleanup();
  });

  it('lists the one key a realm starts with, as current, with no key material', async () => {
    const res = await admin(http().get(`/admin/realms/${REALM}/keys`)).expect(
      200,
    );
    expect(res.body).toEqual([
      {
        kid: seeded.signingKey.kid,
        algorithm: 'RS256',
        createdAt: expect.any(String),
        current: true,
        status: 'current',
        activatesAt: null,
        // The fixture realm rotates on schedule (the column default), but a
        // key that is current is not retired.
        retiresAt: null,
      },
    ]);
    await admin(http().get('/admin/realms/no-such-realm/keys')).expect(404);
  });

  it('needs an admin to rotate', async () => {
    const res = await http()
      .post(`/admin/realms/${REALM}/keys/rotate`)
      .send({});
    expect([401, 403]).toContain(res.status);
    expect(
      await ctx.prisma.realmSigningKey.count({
        where: { realmId: seeded.realm.id },
      }),
    ).toBe(1);
  });

  it('after a rotation, old tokens keep working, new ones carry the new key, and both keys are published', async () => {
    const before = await signIn();
    expect(kidOf(before.access)).toBe(seeded.signingKey.kid);

    const rotated = await admin(
      http().post(`/admin/realms/${REALM}/keys/rotate`).send({}),
    ).expect(200);
    const next = rotated.body.current as string;
    expect(next).not.toBe(seeded.signingKey.kid);
    expect(rotated.body.retired).toEqual([]);
    expect(
      rotated.body.keys.map((k: { kid: string; current: boolean }) => [
        k.kid,
        k.current,
      ]),
    ).toEqual([
      [next, true],
      [seeded.signingKey.kid, false],
    ]);

    await eventually(async () =>
      expect(await jwksKids()).toEqual([next, seeded.signingKey.kid]),
    );
    const after = await eventually(async () => {
      const t = await signIn();
      expect(kidOf(t.access)).toBe(next);
      expect(kidOf(t.id)).toBe(next);
      return t;
    });

    // Signed before the rotation, still valid: userinfo, introspection, logout's id_token_hint.
    await userinfo(before.access).expect(200);
    expect(await introspect(before.access)).toBe(true);
    await userinfo(after!.access).expect(200);
    expect(await introspect(after!.access)).toBe(true);
    // A refresh token is opaque, not signed with the key: it still introspects and refreshes.
    expect(await introspect(before.refresh)).toBe(true);

    const oldKey = await ctx.prisma.realmSigningKey.findUniqueOrThrow({
      where: { id: seeded.signingKey.id },
    });
    const claims = decodeJwt(before.id);
    const expiredHint = await new SignJWT(claims)
      .setIssuer(claims.iss!.replace(`/realms/${REALM}`, `//realms/${REALM}`))
      .setProtectedHeader({ alg: 'RS256', kid: oldKey.kid })
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(await importPKCS8(oldKey.privateKey, 'RS256'));
    await http()
      .get(`${OIDC}/logout`)
      .query({
        id_token_hint: expiredHint,
        post_logout_redirect_uri: TEST_REDIRECT_URI,
        state: 'return-state',
      })
      .expect('Location', `${TEST_REDIRECT_URI}?state=return-state`)
      .expect(302);
    expect(await introspect(before.refresh)).toBe(false);
    expect(await introspect(after!.refresh)).toBe(true);

    // SAML metadata publishes both keys, so a service provider can follow the rotation.
    const metadata = (
      await http().get(`/realms/${REALM}/protocol/saml/descriptor`).expect(200)
    ).text;
    expect(metadata.match(/<KeyDescriptor use="signing">/g)).toHaveLength(2);
  });

  it('the current key cannot be retired; a previous one can, and what it signed stops verifying', async () => {
    const keys = (
      await admin(http().get(`/admin/realms/${REALM}/keys`)).expect(200)
    ).body as { kid: string; current: boolean }[];
    const current = keys.find((k) => k.current)!.kid;
    const previous = keys.find((k) => !k.current)!.kid;

    const fresh = await signIn();
    expect(kidOf(fresh.access)).toBe(current);

    await admin(http().delete(`/admin/realms/${REALM}/keys/${current}`)).expect(
      409,
    );
    const retired = await admin(
      http().delete(`/admin/realms/${REALM}/keys/${previous}`),
    ).expect(200);
    expect(retired.body).toEqual({
      retired: previous,
      keys: [expect.objectContaining({ kid: current, current: true })],
    });
    await admin(
      http().delete(`/admin/realms/${REALM}/keys/${previous}`),
    ).expect(404);
    expect(
      await ctx.prisma.realmSigningKey.count({ where: { kid: previous } }),
    ).toBe(0);

    await eventually(async () => expect(await jwksKids()).toEqual([current]));
    // Tokens under the current key are untouched.
    await userinfo(fresh.access).expect(200);
  });

  it('a token signed with a retired key is refused everywhere it is checked', async () => {
    // Sign in, rotate, retire the key that signed it.
    const t = await signIn();
    const signedWith = kidOf(t.access)!;
    await admin(
      http().post(`/admin/realms/${REALM}/keys/rotate`).send({}),
    ).expect(200);
    await admin(
      http().delete(`/admin/realms/${REALM}/keys/${signedWith}`),
    ).expect(200);
    await eventually(async () => {
      await userinfo(t.access).expect(401);
    });
    expect(await introspect(t.access)).toBe(false);
  });

  it('an emergency rotation retires every other key at once: all earlier tokens stop working, sign-in works', async () => {
    const t = await signIn();
    await userinfo(t.access).expect(200);
    const res = await admin(
      http()
        .post(`/admin/realms/${REALM}/keys/rotate`)
        .send({ retirePrevious: true }),
    ).expect(200);
    expect(res.body.retired).toContain(kidOf(t.access));
    expect(res.body.keys).toEqual([
      expect.objectContaining({ kid: res.body.current, current: true }),
    ]);
    await eventually(async () => {
      await userinfo(t.access).expect(401);
    });
    expect(await introspect(t.access)).toBe(false);
    await eventually(async () =>
      expect(await jwksKids()).toEqual([res.body.current]),
    );
    const again = await eventually(async () => {
      const n = await signIn();
      expect(kidOf(n.access)).toBe(res.body.current);
      return n;
    });
    await userinfo(again!.access).expect(200);
  });

  it('records every rotation and retirement as an admin event of the realm', async () => {
    await eventually(async () => {
      const events = await ctx.prisma.adminEvent.findMany({
        where: { realmId: seeded.realm.id },
      });
      const paths = events.map((e) => `${e.operationType} ${e.resourcePath}`);
      expect(
        paths.filter((p) => p.includes('/keys/rotate')).length,
      ).toBeGreaterThanOrEqual(3);
      expect(
        paths.some((p) => p.startsWith('DELETE') && p.includes('/keys/')),
      ).toBe(true);
    });
  });

  it('rejects a body that is not what rotate takes', async () => {
    await admin(
      http()
        .post(`/admin/realms/${REALM}/keys/rotate`)
        .send({ retirePrevious: 'yes' }),
    ).expect(400);
  });
});
