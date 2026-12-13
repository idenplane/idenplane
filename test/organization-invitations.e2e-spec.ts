import request from 'supertest';
import { randomBytes } from 'crypto';
import {
  createTestApp,
  TEST_ADMIN_API_KEY,
  type SeededRealm,
  type TestContext,
} from './setup';
import { CryptoService } from '../src/crypto/crypto.service';
import { EmailService } from '../src/email/email.service';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';

/**
 * Organization invitations: only a SHA-256 of the token is stored, the raw
 * token is returned once by the create call, and accepting hashes the
 * presented token. Covers create → accept, a wrong token, a token used or
 * expired, a row as the previous schema stored it, and the SQL backfill
 * expression the migration uses for the oldest rows.
 */
describe('Organization invitations (e2e)', () => {
  let ctx: TestContext;
  let seeded: SeededRealm;
  const crypto = new CryptoService();
  const REALM = 'e2e-org-invitations';
  const ORG = 'invite-org';
  const base = `/admin/realms/${REALM}/organizations/${ORG}`;
  const api = () => request(ctx.app.getHttpServer());
  const admin = <T extends request.Test>(req: T) =>
    req.set('x-admin-api-key', TEST_ADMIN_API_KEY);

  const invite = async (email: string) => {
    const res = await admin(api().post(`${base}/invitations`))
      .send({ email, role: 'admin' })
      .expect(201);
    return res.body as { token: string; expiresAt: string };
  };
  const accept = (token: string) =>
    admin(api().post(`${base}/invitations/${token}/accept`)).send({});

  const verifiedUser = async (username: string) =>
    ctx.prisma.user.create({
      data: {
        realmId: seeded.realm.id,
        username,
        email: `${username}@example.test`,
        emailVerified: true,
      },
    });

  beforeAll(async () => {
    ctx = await createTestApp();
    useThemeViews(ctx.app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
    await ctx.prisma.realm.update({
      where: { id: seeded.realm.id },
      data: { adminEventsEnabled: true },
    });
    await admin(api().post(`/admin/realms/${REALM}/organizations`))
      .send({ name: 'Invite Org', slug: ORG })
      .expect(201);
  }, 30_000);

  afterAll(async () => {
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  it('stores only the hash; the raw token is returned once and accepted', async () => {
    const user = await verifiedUser('alice');
    const created = await invite('Alice@Example.test');
    expect(created.token).toMatch(/^[0-9a-f]{64}$/);

    const row = await ctx.prisma.organizationInvitation.findFirstOrThrow({
      where: { email: 'alice@example.test' },
    });
    expect(row.tokenHash).toBe(crypto.sha256(created.token));
    expect(JSON.stringify(row)).not.toContain(created.token);

    // No admin listing returns the token or its hash.
    const list = await admin(api().get(`${base}/invitations`)).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).not.toHaveProperty('token');
    expect(list.body[0]).not.toHaveProperty('tokenHash');
    expect(list.body[0]).toMatchObject({
      email: 'alice@example.test',
      role: 'admin',
      acceptedAt: null,
    });
    expect(JSON.stringify(list.body)).not.toContain(row.tokenHash);

    const accepted = await accept(created.token).expect(201);
    expect(accepted.body).toMatchObject({ userId: user.id, role: 'admin' });

    // The admin event of the accept call does not keep the token either
    // (it is recorded after the response).
    let events: Array<{ resourcePath: string }> = [];
    for (let i = 0; i < 50; i++) {
      events = await ctx.prisma.adminEvent.findMany({
        where: { realmId: seeded.realm.id },
      });
      if (events.some((e) => e.resourcePath.endsWith('/accept'))) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(events.map((e) => e.resourcePath)).toContain(
      `${base}/invitations/[REDACTED]/accept`,
    );
    expect(
      JSON.stringify(events, (_k, v: unknown) =>
        typeof v === 'bigint' ? String(v) : v,
      ),
    ).not.toContain(created.token);
  });

  it('refuses a wrong token, and the hash itself', async () => {
    await verifiedUser('bob');
    const created = await invite('bob@example.test');
    await accept(randomBytes(32).toString('hex')).expect(404);
    await accept(crypto.sha256(created.token)).expect(404);
    await accept('short').expect(404);
    await accept(created.token).expect(201);
  });

  it('a token works once', async () => {
    await verifiedUser('carol');
    const created = await invite('carol@example.test');
    await accept(created.token).expect(201);
    await accept(created.token).expect(410);
  });

  it('two concurrent accepts: one succeeds', async () => {
    await verifiedUser('erin');
    const created = await invite('erin@example.test');
    const results = await Promise.all([
      accept(created.token),
      accept(created.token),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 410]);
  });

  it('an expired token is refused', async () => {
    await verifiedUser('dave');
    const created = await invite('dave@example.test');
    await ctx.prisma.organizationInvitation.updateMany({
      where: { tokenHash: crypto.sha256(created.token) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await accept(created.token).expect(410);
  });

  it('an invitation stored before this version is still accepted', async () => {
    // Since 0.2.0 the column held sha256(token) already; the migration only
    // renamed it. Such a row, written straight to the table:
    await verifiedUser('frank');
    const raw = randomBytes(32).toString('hex');
    const org = await ctx.prisma.organization.findFirstOrThrow({
      where: { realmId: seeded.realm.id, slug: ORG },
    });
    await ctx.prisma.$executeRaw`
      INSERT INTO "organization_invitations"
        ("id", "organization_id", "email", "role", "token_hash", "expires_at")
      VALUES (gen_random_uuid()::text, ${org.id}, 'frank@example.test', 'member',
              ${crypto.sha256(raw)}, now() + interval '1 day')`;
    await accept(raw).expect(201);
  });

  it("the migration's SQL hash matches the application's", async () => {
    const raw = randomBytes(32).toString('hex');
    const [row] = await ctx.prisma.$queryRaw<Array<{ hash: string }>>`
      SELECT encode(sha256(convert_to(${raw}, 'UTF8')), 'hex') AS hash`;
    expect(row.hash).toBe(crypto.sha256(raw));
  });

  /**
   * The invited user accepts the invitation themselves: the create call
   * emails a link (here to a stub mail transport), the user opens it, signs
   * in with the invited address and accepts. No admin API key is involved.
   */
  describe('accepted by the invited user from the email link', () => {
    const mail: Array<{ to: string; subject: string; html: string }> = [];
    const PAGE = `/realms/${REALM}/account/organization-invitation`;

    beforeEach(() => {
      mail.length = 0;
      const email = ctx.app.get(EmailService);
      jest.spyOn(email, 'isConfigured').mockResolvedValue(true);
      jest
        .spyOn(email, 'sendEmail')
        .mockImplementation(async (_realm, to, subject, html) => {
          mail.push({ to, subject, html });
        });
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      await ctx.prisma.organizationMember.deleteMany({
        where: { userId: seeded.user.id },
      });
      await ctx.prisma.loginSession.deleteMany({
        where: { userId: seeded.user.id },
      });
    });

    /** The link in the last email, as a path the test app serves. */
    const linkFromMail = () => {
      const href = /href="([^"]+)"/.exec(mail[mail.length - 1].html)?.[1];
      expect(href).toBeTruthy();
      const url = new URL(
        (href as string).replace(/&#x3D;/g, '=').replace(/&amp;/g, '&'),
      );
      return `${url.pathname}${url.search}`;
    };

    const signIn = async (browser: Browser, username = 'testuser') => {
      const page = await browser.get(`/realms/${REALM}/login`);
      const res = await browser.post(`/realms/${REALM}/login`, {
        username,
        password: 'TestPassword123!',
        _csrf: csrfFrom(page.text),
      });
      expect(res.status).toBe(302);
      return res;
    };

    /** Opens the emailed link, signs in, and lands on the invitation page. */
    const openAndSignIn = async (browser: Browser, link: string) => {
      const opened = await browser.get(link);
      expect(opened.status).toBe(302);
      expect(opened.headers['location']).toBe(PAGE);
      expect(browser.jar.has('IDENPLANE_ORG_INVITATION')).toBe(true);
      expect(browser.raw.get('IDENPLANE_ORG_INVITATION')).toMatch(/HttpOnly/i);

      const unsigned = await browser.get(PAGE);
      expect(unsigned.headers['location']).toBe(`/realms/${REALM}/login`);

      await signIn(browser);
      const account = await browser.get(`/realms/${REALM}/account`);
      expect(account.status).toBe(302);
      expect(account.headers['location']).toBe(PAGE);
      return browser.get(PAGE);
    };

    it('emails the link, and the user signs in and accepts it', async () => {
      const created = await admin(api().post(`${base}/invitations`))
        .send({ email: 'TestUser@Example.com', role: 'admin' })
        .expect(201);
      expect(created.body).toMatchObject({
        emailSent: true,
        acceptUrl: expect.stringContaining(
          `${PAGE}?token=${(created.body as { token: string }).token}`,
        ),
      });
      expect(mail).toHaveLength(1);
      expect(mail[0].to).toBe('testuser@example.com');
      expect(mail[0].subject).toBe("You're invited to join an organization");
      expect(mail[0].html).toContain('Invite Org');

      const browser = new Browser(ctx.app);
      const page = await openAndSignIn(browser, linkFromMail());
      expect(page.status).toBe(200);
      expect(page.text).toContain('You have been invited to join Invite Org.');

      const accepted = await browser.post(PAGE, {
        action: 'accept',
        _csrf: csrfFrom(page.text),
      });
      expect(accepted.text).toContain('You are now a member of Invite Org.');
      expect(browser.jar.has('IDENPLANE_ORG_INVITATION')).toBe(false);
      await expect(
        ctx.prisma.organizationMember.findFirst({
          where: { userId: seeded.user.id },
        }),
      ).resolves.toMatchObject({ role: 'admin' });

      // The account page no longer comes back here, and the link is used up.
      expect((await browser.get(`/realms/${REALM}/account`)).status).toBe(200);
      await browser.get(linkFromMail());
      const again = await browser.get(PAGE);
      expect(again.text).toContain(
        'This invitation has already been accepted.',
      );
    });

    it('refuses an invitation sent to another address', async () => {
      await admin(api().post(`${base}/invitations`))
        .send({ email: 'someone-else@example.com' })
        .expect(201);
      const browser = new Browser(ctx.app);
      const page = await openAndSignIn(browser, linkFromMail());
      expect(page.text).toContain(
        'This invitation was sent to a different email address.',
      );
      expect(page.text).not.toContain('name="_csrf"');
      await expect(
        ctx.prisma.organizationMember.count({
          where: { userId: seeded.user.id },
        }),
      ).resolves.toBe(0);
    });

    it('refuses an accept posted for another address', async () => {
      // Opened as the invited user would, but the session is someone else's.
      await admin(api().post(`${base}/invitations`))
        .send({ email: 'testuser@example.com' })
        .expect(201);
      const browser = new Browser(ctx.app);
      const page = await openAndSignIn(browser, linkFromMail());
      await ctx.prisma.user.update({
        where: { id: seeded.user.id },
        data: { email: 'renamed@example.com' },
      });
      try {
        const res = await browser.post(PAGE, {
          action: 'accept',
          _csrf: csrfFrom(page.text),
        });
        expect(res.text).toContain(
          'This invitation was sent to a different email address.',
        );
      } finally {
        await ctx.prisma.user.update({
          where: { id: seeded.user.id },
          data: { email: seeded.user.email },
        });
      }
      await expect(
        ctx.prisma.organizationMember.count({
          where: { userId: seeded.user.id },
        }),
      ).resolves.toBe(0);
    });

    it('refuses an unverified address', async () => {
      await admin(api().post(`${base}/invitations`))
        .send({ email: 'testuser@example.com' })
        .expect(201);
      await ctx.prisma.user.update({
        where: { id: seeded.user.id },
        data: { emailVerified: false },
      });
      try {
        const page = await openAndSignIn(new Browser(ctx.app), linkFromMail());
        expect(page.text).toContain('Verify your email address first');
      } finally {
        await ctx.prisma.user.update({
          where: { id: seeded.user.id },
          data: { emailVerified: true },
        });
      }
    });

    it('refuses an expired invitation', async () => {
      const created = await admin(api().post(`${base}/invitations`))
        .send({ email: 'testuser@example.com' })
        .expect(201);
      await ctx.prisma.organizationInvitation.update({
        where: { id: (created.body as { id: string }).id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const page = await openAndSignIn(new Browser(ctx.app), linkFromMail());
      expect(page.text).toContain('This invitation has expired.');
    });

    it('a revoked invitation no longer works; an accepted one cannot be revoked', async () => {
      const created = await admin(api().post(`${base}/invitations`))
        .send({ email: 'testuser@example.com' })
        .expect(201);
      const { id } = created.body as { id: string };
      const link = linkFromMail();

      await admin(api().delete(`${base}/invitations/${id}`)).expect(204);
      await admin(api().delete(`${base}/invitations/${id}`)).expect(404);
      const list = await admin(api().get(`${base}/invitations`)).expect(200);
      expect(
        (list.body as Array<{ id: string }>).map((i) => i.id),
      ).not.toContain(id);
      const page = await openAndSignIn(new Browser(ctx.app), link);
      expect(page.text).toContain('This invitation link is not valid.');

      const accepted = await invite('carol@example.test');
      const row = await ctx.prisma.organizationInvitation.findFirstOrThrow({
        where: { tokenHash: crypto.sha256(accepted.token) },
      });
      await ctx.prisma.organizationInvitation.update({
        where: { id: row.id },
        data: { acceptedAt: new Date() },
      });
      await admin(api().delete(`${base}/invitations/${row.id}`)).expect(409);
    });

    it('refuses an accept without the CSRF token', async () => {
      await admin(api().post(`${base}/invitations`))
        .send({ email: 'testuser@example.com' })
        .expect(201);
      const browser = new Browser(ctx.app);
      await openAndSignIn(browser, linkFromMail());
      const res = await browser.post(PAGE, { action: 'accept' });
      expect(res.status).toBe(303);
      const retry = await browser.get(res.headers.location as string);
      expect(retry.text).toContain('This page has expired. Please try again.');
      await expect(
        ctx.prisma.organizationMember.count({
          where: { userId: seeded.user.id },
        }),
      ).resolves.toBe(0);
    });

    it('still creates the invitation when the realm has no email set up', async () => {
      jest
        .spyOn(ctx.app.get(EmailService), 'isConfigured')
        .mockResolvedValue(false);
      const created = await admin(api().post(`${base}/invitations`))
        .send({ email: 'nomail@example.com' })
        .expect(201);
      expect(created.body).toMatchObject({ emailSent: false });
      expect(mail).toHaveLength(0);
    });
  });
});
