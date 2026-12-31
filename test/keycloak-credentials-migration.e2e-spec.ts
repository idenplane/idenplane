import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import * as OTPAuth from 'otpauth';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { CryptoService } from '../src/crypto/crypto.service';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';

/**
 * A Keycloak realm export with an authenticator app (OTP credential) and a
 * link to an identity provider account (federatedIdentities): after the
 * import the user signs in with their Keycloak password and the codes of
 * the same authenticator app, and stays linked to their IdP account.
 */
describe('Keycloak OTP and federated identity migration (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;

  const REALM = 'e2e-kc-otp-migration';
  const REDIRECT_URI = 'http://localhost:3000/callback';
  // Test values only; never real credentials.
  const PASSWORD = 'kc-otp-example-1';
  /** The Keycloak secret of the user's authenticator (its UTF-8 bytes are the key). */
  const KC_SEED = 'Kx7rPqLm2Nw9TzVb4Y';

  /** The app the user scanned Keycloak's QR code with. */
  const authenticator = new OTPAuth.TOTP({
    secret: OTPAuth.Secret.fromUTF8(KC_SEED),
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
  });

  const fixture = () => {
    const data = JSON.parse(
      readFileSync(
        join(
          __dirname,
          '..',
          'src',
          'migration',
          '__fixtures__',
          'keycloak-otp-federated.json',
        ),
        'utf8',
      ),
    ) as {
      users: Array<{ credentials: Array<Record<string, unknown>> }>;
    };
    // The fixture's password credential gets a real Keycloak PBKDF2 hash.
    const salt = randomBytes(16);
    const hash = pbkdf2Sync(PASSWORD, salt, 27500, 64, 'sha256');
    data.users[0].credentials[0]['secretData'] = JSON.stringify({
      value: hash.toString('base64'),
      salt: salt.toString('base64'),
      additionalParameters: {},
    });
    return data;
  };

  const signIn = async (browser: Browser, username: string) => {
    const query = new URLSearchParams({
      client_id: 'test-client',
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: 'openid',
      state: 'xyz',
    }).toString();
    const page = await browser.get(`/realms/${REALM}/login?${query}`);
    expect(page.status).toBe(200);
    const form: Record<string, string> = {
      username,
      password: PASSWORD,
      _csrf: csrfFrom(page.text),
    };
    for (const m of page.text.matchAll(
      /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
    )) {
      if (m[1] !== '_csrf') form[m[1]] = m[2].replaceAll('&amp;', '&');
    }
    return browser.post(`/realms/${REALM}/login`, form);
  };

  const answerTotp = async (browser: Browser, code: string) => {
    const page = await browser.get(`/realms/${REALM}/totp`);
    expect(page.status).toBe(200);
    return browser.post(`/realms/${REALM}/totp`, {
      code,
      _csrf: csrfFrom(page.text),
    });
  };

  let report: {
    summary: Record<string, { created: number; skipped: number }>;
    warnings: Array<{ message: string }>;
    errors: unknown[];
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    useThemeViews(app);
    seeded = await ctx.seedTestRealm(REALM);

    const res = await request(app.getHttpServer())
      .post('/admin/migration/keycloak')
      .set('x-admin-api-key', TEST_ADMIN_API_KEY)
      .send({ targetRealm: REALM, data: fixture() })
      .expect(200);
    report = res.body as typeof report;
  }, 60_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('skips duplicate users without rolling back the import and previews the same counts', async () => {
    const users = [
      ...Array.from({ length: 18 }, (_, i) => ({
        username: `batch-${i}`,
        email: `batch-${i}@example.test`,
      })),
      { username: 'batch-duplicate-email', email: 'BATCH-2@example.test' },
      { username: 'batch-4', email: 'different@example.test' },
      { username: 'batch-existing', email: 'OTP-USER@EXAMPLE.COM' },
    ];
    const run = (dryRun: boolean) =>
      request(app.getHttpServer())
        .post('/admin/migration/keycloak')
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send({ targetRealm: REALM, dryRun, data: { realm: REALM, users } })
        .expect(200);

    const dry = await run(true);
    const real = await run(false);
    expect(real.body.errors).toEqual([]);
    expect(real.body.summary).toEqual(dry.body.summary);
    expect(real.body.warnings).toEqual(dry.body.warnings);
    expect(real.body.summary.users).toEqual({
      created: 18,
      skipped: 3,
      failed: 0,
    });
    expect(
      await ctx.prisma.user.count({
        where: { realmId: seeded.realm.id, username: { startsWith: 'batch-' } },
      }),
    ).toBe(18);
  });

  it('creates a realm with the SMTP server of the export', async () => {
    const name = `${REALM}-smtp`;
    try {
      const res = await request(app.getHttpServer())
        .post('/admin/migration/keycloak')
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send({
          data: {
            realm: name,
            smtpServer: {
              host: 'smtp.example.test',
              port: '465',
              ssl: 'true',
              starttls: 'false',
              from: 'noreply@example.test',
              fromDisplayName: 'Acme, Inc.',
              auth: 'true',
              user: 'mailer',
              password: 'kc-smtp-example',
            },
          },
        })
        .expect(200);
      expect(res.body.errors).toEqual([]);
      expect(res.body.summary.realms.created).toBe(1);

      const realm = await ctx.prisma.realm.findUniqueOrThrow({
        where: { name },
      });
      expect(realm).toMatchObject({
        smtpHost: 'smtp.example.test',
        smtpPort: 465,
        smtpSecure: true,
        smtpFrom: '"Acme, Inc." <noreply@example.test>',
        smtpUser: 'mailer',
      });
      const crypto = app.get(CryptoService);
      expect(realm.smtpPassword).not.toBe('kc-smtp-example');
      expect(crypto.decryptSecret(realm.smtpPassword)).toBe('kc-smtp-example');
    } finally {
      await ctx.prisma.realm.deleteMany({ where: { name } });
    }
  });

  it('reports rollback in preview and import when a user cannot be read', async () => {
    const users = [
      { username: 'rollback-first' },
      { username: 'rollback-broken', credentials: [null] },
      { username: 'rollback-later' },
    ];
    const run = (dryRun: boolean) =>
      request(app.getHttpServer())
        .post('/admin/migration/keycloak')
        .set('x-admin-api-key', TEST_ADMIN_API_KEY)
        .send({ targetRealm: REALM, dryRun, data: { realm: REALM, users } })
        .expect(200);
    const dry = await run(true);
    const real = await run(false);
    expect(dry.body.summary).toEqual(real.body.summary);
    expect(dry.body.summary.users).toEqual({
      created: 0,
      skipped: 0,
      failed: 1,
    });
    expect(dry.body.errors).toEqual(real.body.errors);
    expect(dry.body.errors[0]).toMatchObject({
      entity: 'user',
      name: 'rollback-broken',
    });
    expect(dry.body.warnings).toContainEqual({
      entity: 'user',
      message:
        "Import would stop at user 'rollback-broken' and roll back all changes.",
    });
    expect(
      await ctx.prisma.user.count({
        where: {
          realmId: seeded.realm.id,
          username: { startsWith: 'rollback-' },
        },
      }),
    ).toBe(0);
  });

  it('reports the authenticators and the link it imported', () => {
    expect(report.errors).toEqual([]);
    expect(report.summary['otpCredentials'].created).toBe(2);
    expect(report.summary['federatedIdentities'].created).toBe(1);
    const messages = report.warnings.map((w) => w.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringContaining("OTP credential 'Hardware token' not imported"),
        expect.stringContaining('passkey/WebAuthn'),
        expect.stringContaining("link to identity provider 'not-imported'"),
      ]),
    );
  });

  it('signs the user in with the codes of their Keycloak authenticator app', async () => {
    const browser = new Browser(app);
    const first = await signIn(browser, 'otp-user');
    expect(first.status).toBe(302);
    expect(first.headers['location']).toBe(`/realms/${REALM}/totp`);

    const res = await answerTotp(browser, authenticator.generate());
    expect(res.status).toBe(302);
    const url = new URL(res.headers['location'] as string);
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT_URI);
    expect(url.searchParams.get('code')).toBeTruthy();
  });

  it('refuses a code from another authenticator', async () => {
    const browser = new Browser(app);
    await signIn(browser, 'otp-user');
    const other = new OTPAuth.TOTP({
      secret: OTPAuth.Secret.fromUTF8('Pq2Lm9Nw7TzVb4YcKx'),
    });
    const res = await answerTotp(browser, other.generate());
    expect(res.status).toBe(302);
    expect(res.headers['location']).toMatch(
      new RegExp(`^/realms/${REALM}/totp\\?error=`),
    );
  });

  it('keeps 8-digit SHA-256 60-second codes working', async () => {
    const user = await ctx.prisma.user.findUniqueOrThrow({
      where: {
        realmId_username: {
          realmId: seeded.realm.id,
          username: 'sha256-otp-user',
        },
      },
      include: { userCredentials: true },
    });
    expect(user.userCredentials).toEqual([
      expect.objectContaining({
        type: 'totp',
        algorithm: 'SHA256',
        digits: 8,
        period: 60,
        verified: true,
      }),
    ]);
    // The seed is encrypted at rest, not stored as the export had it.
    expect(user.userCredentials[0].secretKey).not.toContain('JBSWY3DP');
  });

  it('links the user to the imported identity provider', async () => {
    const link = await ctx.prisma.federatedIdentity.findFirstOrThrow({
      where: { externalUserId: 'corp-sub-1001' },
      include: { user: true, identityProvider: true },
    });
    expect(link.user.username).toBe('otp-user');
    expect(link.identityProvider.alias).toBe('corp-oidc');
    expect(link.identityProvider.realmId).toBe(seeded.realm.id);
    expect(link.externalUsername).toBe('otp.user@corp.example');
  });
});
