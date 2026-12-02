import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { decodeProtectedHeader } from 'jose';
import { createPublicKey } from 'node:crypto';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { CacheBusService } from '../src/cache/cache-bus.service';
import { SigningKeyRotationScheduler } from '../src/realms/signing-key-rotation.scheduler';
import { SCHEDULE_REALM_SELECT } from '../src/realms/realm-signing-keys.service';
import { SamlIdpService } from '../src/saml/saml-idp.service';
import {
  parseStrictXml,
  verifySignedRoot,
} from '../src/saml/saml-request-verifier';

const DAY = 86_400_000;

/**
 * Scheduled signing key rotation against a real database, with the
 * scheduler driven at chosen instants (SigningKeyRotationScheduler.runRealm
 * takes the clock): the next key is in the JWKS and SAML metadata before it
 * signs anything, it takes over at its time, tokens signed by the previous
 * key keep verifying until the retention has passed, and then the previous
 * key is retired. Every process learns of each step from the database's
 * announcement, as with a manual rotation, so checks retry for a moment.
 */
describe('Scheduled signing key rotation (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let scheduler: SigningKeyRotationScheduler;
  const REALM = 'e2e-scheduled-key-rotation';
  const OIDC = `/realms/${REALM}/protocol/openid-connect`;
  const http = () => request(app.getHttpServer());
  const admin = (r: request.Test) =>
    r.set('x-admin-api-key', TEST_ADMIN_API_KEY);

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

  const signIn = async () => {
    const res = await http()
      .post(`${OIDC}/token`)
      .type('form')
      .send({
        grant_type: 'password',
        client_id: 'test-client',
        client_secret: 'test-client-secret',
        username: 'testuser',
        password: 'TestPassword123!',
        scope: 'openid',
      })
      .expect(200);
    return {
      access: res.body.access_token as string,
      id: res.body.id_token as string,
    };
  };
  const kidOf = (jwt: string) => decodeProtectedHeader(jwt).kid;
  const userinfo = (access: string) =>
    http().get(`${OIDC}/userinfo`).set('Authorization', `Bearer ${access}`);
  const jwksKids = async () =>
    (
      (await http().get(`${OIDC}/certs`).expect(200)).body.keys as {
        kid: string;
      }[]
    ).map((k) => k.kid);
  /**
   * The kids of the realm's keys that verify the signature of a SAML
   * Response (IdP-initiated: unsolicited) issued now.
   */
  const samlSignedBy = async () => {
    const realm = await ctx.prisma.realm.findUniqueOrThrow({
      where: { name: REALM },
    });
    const sp = await ctx.prisma.samlServiceProvider.findFirstOrThrow({
      where: { realmId: realm.id },
    });
    const { samlResponse } = await app
      .get(SamlIdpService)
      .issueSamlResponse(realm, sp, seeded.user);
    const xml = Buffer.from(samlResponse, 'base64').toString('utf-8');
    const keys = await ctx.prisma.realmSigningKey.findMany({
      where: { realmId: realm.id },
      select: { kid: true, publicKey: true },
    });
    return keys
      .filter((k) => {
        try {
          verifySignedRoot(
            xml,
            parseStrictXml(xml).documentElement,
            createPublicKey(k.publicKey),
            { unsigned: 'unsigned', failed: 'failed' },
          );
          return true;
        } catch {
          return false;
        }
      })
      .map((k) => k.kid);
  };
  const realmRow = () =>
    ctx.prisma.realm.findUniqueOrThrow({
      where: { name: REALM },
      select: SCHEDULE_REALM_SELECT,
    });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    seeded = await ctx.seedTestRealm(REALM);
    scheduler = app.get(SigningKeyRotationScheduler);
    await ctx.prisma.samlServiceProvider.create({
      data: {
        realmId: seeded.realm.id,
        entityId: 'https://sp.example.test/metadata',
        name: 'Test SP',
        acsUrl: 'https://sp.example.test/acs',
        validRedirectUris: [],
        signAssertions: false,
        signResponses: true,
      },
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

  it('a realm made outside the admin API gets the column default: rotation every 90 days', async () => {
    expect(await realmRow()).toMatchObject({
      signingKeyRotationDays: 90,
      signingKeyPrePublishHours: 24,
      signingKeyRetainDays: 0,
    });
  });

  it('the settings are admin API settings, checked together', async () => {
    await admin(
      http()
        .put(`/admin/realms/${REALM}`)
        .send({ signingKeyRotationDays: 1, signingKeyPrePublishHours: 24 }),
    ).expect(400);
    await admin(
      http().put(`/admin/realms/${REALM}`).send({ signingKeyRetainDays: -1 }),
    ).expect(400);
    const res = await admin(
      http()
        .put(`/admin/realms/${REALM}`)
        .send({ signingKeyRotationDays: 30, signingKeyPrePublishHours: 12 }),
    ).expect(200);
    expect(res.body).toMatchObject({
      signingKeyRotationDays: 30,
      signingKeyPrePublishHours: 12,
    });
    const schedule = await admin(
      http().get(`/admin/realms/${REALM}/keys/rotation`),
    ).expect(200);
    expect(schedule.body).toMatchObject({
      rotationDays: 30,
      prePublishHours: 12,
      retainDays: 0,
      // The 30-day "remember me" session, plus a day.
      effectiveRetainDays: 31,
      nextPublishAt: expect.any(String),
      nextActivationAt: expect.any(String),
    });
    await admin(
      http()
        .put(`/admin/realms/${REALM}`)
        .send({ signingKeyRotationDays: 90, signingKeyPrePublishHours: 24 }),
    ).expect(200);
  });

  it('publishes the next key before it signs, switches at its time, and retires the old key after the retention', async () => {
    const first = seeded.signingKey.kid;
    const created = (
      await ctx.prisma.realmSigningKey.findFirstOrThrow({
        where: { kid: first },
      })
    ).createdAt.getTime();
    const before = await signIn();
    expect(kidOf(before.access)).toBe(first);

    // Not due yet.
    expect(
      await scheduler.runRealm(await realmRow(), new Date(created + 88 * DAY)),
    ).toEqual({ activated: null, published: null, retired: [] });

    // A day before it is due: published, not signing.
    const published = await scheduler.runRealm(
      await realmRow(),
      new Date(created + 89 * DAY),
    );
    const next = published.published!.kid;
    expect(published.published!.activatesAt.getTime()).toBe(created + 90 * DAY);
    await eventually(async () =>
      expect(await jwksKids()).toEqual([first, next]),
    );
    const metadata = (
      await http().get(`/realms/${REALM}/protocol/saml/descriptor`).expect(200)
    ).text;
    expect(metadata.match(/<KeyDescriptor use="signing">/g)).toHaveLength(2);
    const listed = await admin(
      http().get(`/admin/realms/${REALM}/keys`),
    ).expect(200);
    expect(
      listed.body.map((k: { kid: string; status: string }) => [
        k.kid,
        k.status,
      ]),
    ).toEqual([
      [first, 'current'],
      [next, 'next'],
    ]);
    // Still signed with the current key.
    const meanwhile = await signIn();
    expect(kidOf(meanwhile.access)).toBe(first);
    expect(kidOf(meanwhile.id)).toBe(first);
    // SAML too: the metadata lists the next key, the current one signs.
    expect(await samlSignedBy()).toEqual([first]);

    // The same run again changes nothing.
    expect(
      await scheduler.runRealm(await realmRow(), new Date(created + 89 * DAY)),
    ).toEqual({ activated: null, published: null, retired: [] });

    // Its time: it signs from now on.
    const activated = await scheduler.runRealm(
      await realmRow(),
      new Date(created + 90 * DAY),
    );
    expect(activated.activated).toBe(next);
    const after = await eventually(async () => {
      const t = await signIn();
      expect(kidOf(t.access)).toBe(next);
      return t;
    });
    await eventually(async () =>
      expect(await jwksKids()).toEqual([next, first]),
    );
    await eventually(async () => expect(await samlSignedBy()).toEqual([next]));
    // A token signed before still verifies, while the old key is retained.
    await userinfo(before.access).expect(200);
    await userinfo(after.access).expect(200);

    // Retention (31 days with this realm's lifetimes) not over yet.
    expect(
      (
        await scheduler.runRealm(
          await realmRow(),
          new Date(created + 120 * DAY),
        )
      ).retired,
    ).toEqual([]);
    await userinfo(before.access).expect(200);

    // Over: the old key leaves the JWKS, and what it signed stops verifying.
    const retired = await scheduler.runRealm(
      await realmRow(),
      new Date(created + 121 * DAY),
    );
    expect(retired.retired).toEqual([first]);
    await eventually(async () => expect(await jwksKids()).toEqual([next]));
    await eventually(async () => {
      await userinfo(before.access).expect(401);
    });
    await userinfo(after.access).expect(200);
  });

  it('records every scheduled step as an admin event of the realm, by "system"', async () => {
    const events = await ctx.prisma.adminEvent.findMany({
      where: { realmId: seeded.realm.id, adminUserId: 'system' },
      orderBy: { createdAt: 'asc' },
    });
    expect(
      events.map(
        (e) => (e.representation as { action: string } | null)?.action,
      ),
    ).toEqual(['published', 'activated', 'retired']);
    // Chained like every admin event.
    expect(events.every((e) => e.hash !== null)).toBe(true);
  });

  it('a manual rotation drops a key the schedule published ahead of time', async () => {
    const currentKey = await ctx.prisma.realmSigningKey.findFirstOrThrow({
      where: { realmId: seeded.realm.id, active: true },
      orderBy: { createdAt: 'desc' },
    });
    // The schedule counts from when the current key started signing.
    const current = (currentKey.activatesAt ?? currentKey.createdAt).getTime();
    const out = await scheduler.runRealm(
      await realmRow(),
      new Date(current + 89 * DAY),
    );
    const pending = out.published!.kid;
    const rotated = await admin(
      http().post(`/admin/realms/${REALM}/keys/rotate`).send({}),
    ).expect(200);
    expect(rotated.body.keys.map((k: { kid: string }) => k.kid)).not.toContain(
      pending,
    );
    await eventually(async () =>
      expect(await jwksKids()).not.toContain(pending),
    );
  });
});
