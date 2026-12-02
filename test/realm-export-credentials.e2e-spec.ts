import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import * as OTPAuth from 'otpauth';
import { createTestApp, TEST_ADMIN_API_KEY, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { MfaService } from '../src/mfa/mfa.service.js';

type Row = Record<string, any>;

/**
 * A realm exported with its users' credentials (includeCredentials) and
 * imported into a fresh realm: the user signs in there with the same
 * password and the same authenticator app. The credentials are encrypted
 * with the passphrase; the import needs it, and both ends are recorded in
 * the admin event trail without it.
 */
describe('Realm export with encrypted credentials (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let authenticator: OTPAuth.TOTP;
  let exported: Row;

  const SOURCE = 'e2e-cred-export-src';
  const COPY = 'e2e-cred-export-copy';
  const PASSWORD = 'TestPassword123!';
  const PASSPHRASE = 'staging to production, december';
  const REDIRECT_URI = 'http://localhost:3000/callback';

  const admin = () => request(app.getHttpServer());
  const importFile = (payload: unknown, passphrase?: string) => {
    const req = admin()
      .post('/admin/realms/import')
      .set('x-admin-api-key', TEST_ADMIN_API_KEY);
    if (passphrase) req.set('x-credentials-passphrase', passphrase);
    return req.send(payload as object);
  };
  /**
   * The event is in the realm's tamper-evident chain like every other admin
   * event (recorded with `always`, so also when the realm does not record
   * admin events), and the chain verifies.
   */
  const expectChained = async (
    realm: string,
    event: { seq: bigint | null; hash: string | null },
  ) => {
    expect(event.seq).not.toBeNull();
    expect(event.hash).toBeTruthy();
    const verified = await admin()
      .get(`/admin/realms/${realm}/admin-events/verify`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .expect(200);
    expect(verified.body).toMatchObject({ ok: true });
  };
  const renamed = (e: Row, name: string): Row => ({
    ...structuredClone(e),
    realm: { ...structuredClone(e['realm']), name },
  });

  const signIn = async (browser: Browser, realm: string, password: string) => {
    const query = new URLSearchParams({
      client_id: 'test-client',
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: 'openid',
      state: 'xyz',
    }).toString();
    const page = await browser.get(`/realms/${realm}/login?${query}`);
    expect(page.status).toBe(200);
    const form: Record<string, string> = {
      username: 'testuser',
      password,
      _csrf: csrfFrom(page.text),
    };
    for (const m of page.text.matchAll(
      /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
    )) {
      if (m[1] !== '_csrf') form[m[1]] = m[2].replaceAll('&amp;', '&');
    }
    return browser.post(`/realms/${realm}/login`, form);
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    useThemeViews(app);
    const seeded = await ctx.seedTestRealm(SOURCE);

    // testuser enrols an authenticator app in the source realm.
    const mfa = app.get(MfaService);
    const { secret } = await mfa.setupTotp(seeded.user.id, SOURCE, 'testuser');
    authenticator = new OTPAuth.TOTP({
      secret: OTPAuth.Secret.fromBase32(secret),
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
    });
    expect(
      await mfa.verifyAndActivateTotp(seeded.user.id, authenticator.generate()),
    ).not.toBeNull();

    exported = (
      await admin()
        .post(`/admin/realms/${SOURCE}/export`)
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send({
          includeSecrets: true,
          includeCredentials: true,
          passphrase: PASSPHRASE,
        })
        .expect(200)
    ).body as Row;
  }, 60_000);

  afterAll(async () => {
    for (const name of [SOURCE, COPY]) {
      await ctx.prisma.realm.delete({ where: { name } }).catch(() => {});
    }
    await ctx.cleanup();
  });

  it('exports the credentials encrypted, and nothing readable', async () => {
    const user = await ctx.prisma.user.findFirstOrThrow({
      where: { username: 'testuser', realm: { name: SOURCE } },
    });
    expect(exported['usersIncluded']).toBe(true);
    expect(exported['credentials']).toMatchObject({
      format: 'idenplane-credentials',
      version: 1,
      kdf: { name: 'scrypt' },
      cipher: 'aes-256-gcm',
    });
    const json = JSON.stringify(exported);
    // (The client secret hash is there: includeSecrets.)
    expect(json).not.toContain(user.passwordHash!);
    expect(json).not.toContain(PASSPHRASE);
    expect(json).not.toContain('passwordHash');
  });

  it('records the export in the admin event trail, without the passphrase', async () => {
    const source = await ctx.prisma.realm.findUniqueOrThrow({
      where: { name: SOURCE },
    });
    const events = await ctx.prisma.adminEvent.findMany({
      where: {
        realmId: source.id,
        resourcePath: `/admin/realms/${SOURCE}/export`,
      },
    });
    expect(events).toHaveLength(1);
    expect(events[0].representation).toMatchObject({
      action: 'export-credentials',
      usersWithCredentials: 1,
    });
    expect(
      JSON.stringify(events, (_k, v: unknown) =>
        typeof v === 'bigint' ? v.toString() : v,
      ),
    ).not.toContain(PASSPHRASE);
    await expectChained(SOURCE, events[0]);
  });

  it('refuses a credentials export without a good passphrase', async () => {
    await admin()
      .post(`/admin/realms/${SOURCE}/export`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ includeCredentials: true, passphrase: 'short' })
      .expect(400);
  });

  it('exports as before without the option', async () => {
    const res = await admin()
      .post(`/admin/realms/${SOURCE}/export`)
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ includeUsers: true })
      .expect(200);
    expect(res.body['credentials']).toBeUndefined();
  });

  it('needs the passphrase to import, and the right one', async () => {
    const copy = renamed(exported, COPY);
    const missing = await importFile(copy).expect(400);
    expect(missing.body['code']).toBe('credentials_passphrase_required');

    const wrong = await importFile(copy, 'not the passphrase at all').expect(
      400,
    );
    expect(wrong.body['code']).toBe('credentials_passphrase_invalid');

    const tampered = renamed(exported, COPY);
    const ciphertext = Buffer.from(
      tampered['credentials']['ciphertext'],
      'base64',
    );
    ciphertext[0] ^= 1;
    tampered['credentials']['ciphertext'] = ciphertext.toString('base64');
    expect(
      (await importFile(tampered, PASSPHRASE).expect(400)).body['code'],
    ).toBe('credentials_passphrase_invalid');

    expect(
      await ctx.prisma.realm.findUnique({ where: { name: COPY } }),
    ).toBeNull();
  });

  it('imports into a fresh realm where the same password and authenticator work', async () => {
    const res = await importFile(renamed(exported, COPY), PASSPHRASE).expect(
      201,
    );
    expect(res.body['credentialsImported']).toBe(1);

    const browser = new Browser(app);
    const first = await signIn(browser, COPY, PASSWORD);
    expect(first.status).toBe(302);
    expect(first.headers['location']).toBe(`/realms/${COPY}/totp`);

    const page = await browser.get(`/realms/${COPY}/totp`);
    const done = await browser.post(`/realms/${COPY}/totp`, {
      code: authenticator.generate(),
      _csrf: csrfFrom(page.text),
    });
    expect(done.status).toBe(302);
    const url = new URL(done.headers['location'] as string);
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT_URI);
    expect(url.searchParams.get('code')).toBeTruthy();

    const copy = await ctx.prisma.realm.findUniqueOrThrow({
      where: { name: COPY },
    });
    const events = await ctx.prisma.adminEvent.findMany({
      where: { realmId: copy.id, resourcePath: '/admin/realms/import' },
    });
    expect(events).toHaveLength(1);
    expect(events[0].representation).toMatchObject({
      action: 'import-credentials',
      usersWithCredentials: 1,
    });
    await expectChained(COPY, events[0]);
  });

  it('still refuses a wrong password in the copy', async () => {
    const browser = new Browser(app);
    const res = await signIn(browser, COPY, 'NotTheRightPassword!');
    expect(res.status).toBe(302);
    expect(res.headers['location']).toMatch(
      new RegExp(`^/realms/${COPY}/login\\?`),
    );
  });
});
