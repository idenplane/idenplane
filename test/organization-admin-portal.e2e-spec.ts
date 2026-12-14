import { promises as dns } from 'dns';
import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { createTestApp, type SeededRealm, type TestContext } from './setup';
import { Browser, csrfFrom, useThemeViews } from './helpers/browser';
import { forgetCachedRealm } from './helpers/realm-cache';
import { CryptoService } from '../src/crypto/crypto.service';
import { EmailService } from '../src/email/email.service';
import { ACR_MFA } from '../src/authn-core/acr';

/**
 * The organization admin portal: owners and admins of an organization
 * manage it from the account console, signed in as themselves. The
 * authorization boundaries are the point: a member of organization A never
 * reads or changes organization B, a plain member manages nothing, an admin
 * cannot make or change an owner, the last owner stays, and nothing works
 * while the realm has the portal off.
 */
describe('Organization admin portal (e2e)', () => {
  let app: INestApplication<App>;
  let ctx: TestContext;
  let seeded: SeededRealm;
  let send: jest.SpyInstance;

  const REALM = 'e2e-org-admin-portal';
  const base = `/realms/${REALM}/account/organizations`;
  const ids: Record<string, string> = {};
  const orgs: Record<string, string> = {};

  const user = async (username: string) => {
    const u = await ctx.prisma.user.create({
      data: {
        realmId: seeded.realm.id,
        username,
        email: `${username}@example.test`,
        emailVerified: true,
        enabled: true,
      },
    });
    ids[username] = u.id;
    return u;
  };

  const member = (org: string, username: string, role: string) =>
    ctx.prisma.organizationMember.create({
      data: { organizationId: orgs[org], userId: ids[username], role },
    });

  const roleOf = async (org: string, username: string) =>
    (
      await ctx.prisma.organizationMember.findUnique({
        where: {
          organizationId_userId: {
            organizationId: orgs[org],
            userId: ids[username],
          },
        },
      })
    )?.role ?? null;

  /** A browser with an SSO session made for the user directly. */
  const sessionFor = async (
    username: string,
    satisfiedAcr?: string,
    minutesAgo = 0,
  ) => {
    const token = `org-portal-session-${username}-${Math.random()}`;
    await ctx.prisma.loginSession.create({
      data: {
        userId: ids[username],
        realmId: seeded.realm.id,
        tokenHash: app.get(CryptoService).sha256(token),
        expiresAt: new Date(Date.now() + 3_600_000),
        createdAt: new Date(Date.now() - minutesAgo * 60_000),
        satisfiedAcr,
      },
    });
    const browser = new Browser(app);
    browser.jar.set('IDENPLANE_SESSION', token);
    return browser;
  };

  /** A CSRF token for the browser (one cookie per realm). */
  const csrf = async (browser: Browser) =>
    csrfFrom((await browser.get(`/realms/${REALM}/account`)).text);

  const post = async (
    browser: Browser,
    path: string,
    form: Record<string, string> = {},
  ) => browser.post(`${base}${path}`, { ...form, _csrf: await csrf(browser) });

  const locationOf = (res: { headers: Record<string, unknown> }) =>
    decodeURIComponent(String(res.headers['location'] ?? ''));

  const setRealm = async (data: Record<string, unknown>) => {
    await ctx.prisma.realm.update({ where: { id: seeded.realm.id }, data });
    await forgetCachedRealm(seeded.realm);
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app as INestApplication<App>;
    useThemeViews(app);
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    seeded = await ctx.seedTestRealm(REALM);
    await setRealm({ orgAdminPortalEnabled: true, adminEventsEnabled: false });
    for (const [slug, name] of [
      ['org-a', 'Org A'],
      ['org-b', 'Org B'],
    ]) {
      const org = await ctx.prisma.organization.create({
        data: { realmId: seeded.realm.id, slug, name },
      });
      orgs[slug] = org.id;
    }
    for (const name of ['alice', 'adam', 'mary', 'bob']) await user(name);
    await member('org-a', 'alice', 'owner');
    await member('org-a', 'adam', 'admin');
    await member('org-a', 'mary', 'member');
    await member('org-b', 'bob', 'owner');

    const email = app.get(EmailService);
    jest.spyOn(email, 'isConfigured').mockResolvedValue(true);
    send = jest.spyOn(email, 'sendEmail').mockResolvedValue(undefined);
  }, 30_000);

  afterEach(() => send.mockClear());

  afterAll(async () => {
    jest.restoreAllMocks();
    await ctx.prisma.realm.delete({ where: { name: REALM } }).catch(() => {});
    await ctx.cleanup();
  });

  describe('while the realm has the portal off', () => {
    beforeAll(() => setRealm({ orgAdminPortalEnabled: false }));
    afterAll(() => setRealm({ orgAdminPortalEnabled: true }));

    it('answers 404 to every page and change, and the account page has no link', async () => {
      const alice = await sessionFor('alice');
      expect((await alice.get(base)).status).toBe(404);
      expect((await alice.get(`${base}/org-a`)).status).toBe(404);
      expect((await alice.get(`${base}/org-a/sso`)).status).toBe(404);
      const res = await post(alice, '/org-a/mfa', { requireMfa: 'on' });
      expect(res.status).toBe(404);
      const account = await alice.get(`/realms/${REALM}/account`);
      expect(account.text).not.toContain(`account/organizations"`);
      const org = await ctx.prisma.organization.findUnique({
        where: { id: orgs['org-a'] },
      });
      expect(org?.requireMfa).toBe(false);
    });
  });

  it('links the portal from the account page of owners and admins only, in both themes', async () => {
    for (const theme of ['idenplane', 'midnight']) {
      await setRealm({ accountTheme: theme });
      for (const [name, linked] of [
        ['alice', true],
        ['adam', true],
        ['mary', false],
      ] as const) {
        const page = await (
          await sessionFor(name)
        ).get(`/realms/${REALM}/account`);
        expect(page.status).toBe(200);
        expect([theme, name, page.text.includes(`${base}"`)]).toEqual([
          theme,
          name,
          linked,
        ]);
      }
    }
    await setRealm({ accountTheme: 'idenplane' });
  });

  it('sends a signed-out browser to the sign-in page', async () => {
    const res = await new Browser(app).get(`${base}/org-a`);
    expect(res.status).toBe(302);
    expect(locationOf(res)).toBe(`/realms/${REALM}/login`);
  });

  it('opens the only organization of an owner, with its members and settings', async () => {
    const alice = await sessionFor('alice');
    const list = await alice.get(base);
    expect(list.status).toBe(302);
    expect(locationOf(list)).toBe(`${base}/org-a`);
    const page = await alice.get(`${base}/org-a`);
    expect(page.status).toBe(200);
    for (const name of ['alice', 'adam', 'mary'])
      expect(page.text).toContain(name);
    // Nothing of the other organization. "bob" is looked for as a whole
    // word only: the page's random CSP nonce and CSRF token are base64, so
    // they can contain "bob" by chance, but never with a non-base64
    // character on both sides of it.
    expect(page.text).not.toMatch(
      /(?<![A-Za-z0-9+/=_-])bob(?![A-Za-z0-9+/=_-])/,
    );
    expect(page.text).not.toContain('bob@example.test');
    expect(page.text).not.toContain(ids['bob']);
    expect(page.text).not.toContain('Org B');
  });

  describe('members of organization A never read or change organization B', () => {
    it('cannot open B’s pages', async () => {
      const alice = await sessionFor('alice');
      for (const path of ['/org-b', '/org-b/sso']) {
        const res = await alice.get(`${base}${path}`);
        expect(res.status).toBe(302);
        expect(locationOf(res)).toContain(`${base}?error=`);
        expect(locationOf(res)).toContain('cannot manage it');
      }
    });

    it('cannot change B’s settings, members, invitations, domains or SSO', async () => {
      const alice = await sessionFor('alice');
      const invitation = await ctx.prisma.organizationInvitation.create({
        data: {
          organizationId: orgs['org-b'],
          email: 'someone@example.test',
          role: 'member',
          tokenHash: `org-b-invite-${Math.random()}`,
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      });
      const attempts: Array<[string, Record<string, string>]> = [
        ['/org-b/settings', { displayName: 'Hijacked' }],
        ['/org-b/mfa', { requireMfa: 'on' }],
        ['/org-b/members/role', { userId: ids['bob'], role: 'member' }],
        ['/org-b/members/remove', { userId: ids['bob'] }],
        ['/org-b/invitations', { email: 'x@example.test', role: 'owner' }],
        ['/org-b/invitations/revoke', { invitationId: invitation.id }],
        ['/org-b/domains/verify', { domain: 'b.example' }],
        ['/org-b/domains/remove', { domain: 'b.example' }],
        [
          '/org-b/sso/oidc',
          {
            discoveryUrl: 'https://idp.example',
            clientId: 'c',
            clientSecret: 's',
          },
        ],
        ['/org-b/sso/redirect', { ssoRedirect: 'on' }],
        ['/org-b/sso/delete', {}],
      ];
      for (const [path, form] of attempts) {
        const res = await post(alice, path, form);
        expect([path, res.status]).toEqual([path, 302]);
        expect([path, locationOf(res)]).toEqual([
          path,
          expect.stringContaining(`${base}?error=`),
        ]);
      }
      const orgB = await ctx.prisma.organization.findUniqueOrThrow({
        where: { id: orgs['org-b'] },
      });
      expect(orgB.displayName).toBeNull();
      expect(orgB.requireMfa).toBe(false);
      expect(orgB.ssoRedirectByEmailDomain).toBe(false);
      expect(await roleOf('org-b', 'bob')).toBe('owner');
      expect(
        await ctx.prisma.organizationInvitation.count({
          where: { organizationId: orgs['org-b'] },
        }),
      ).toBe(1);
      expect(
        await ctx.prisma.identityProvider.count({
          where: { realmId: seeded.realm.id },
        }),
      ).toBe(0);
      expect(send).not.toHaveBeenCalled();
      await ctx.prisma.organizationInvitation.delete({
        where: { id: invitation.id },
      });
    });

    it('cannot reach B’s rows through A’s URLs either', async () => {
      const alice = await sessionFor('alice');
      const invitation = await ctx.prisma.organizationInvitation.create({
        data: {
          organizationId: orgs['org-b'],
          email: 'other@example.test',
          role: 'member',
          tokenHash: `org-b-invite-${Math.random()}`,
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      });
      let res = await post(alice, '/org-a/members/role', {
        userId: ids['bob'],
        role: 'member',
      });
      expect(locationOf(res)).toContain('That member was not found.');
      res = await post(alice, '/org-a/members/remove', { userId: ids['bob'] });
      expect(locationOf(res)).toContain('That member was not found.');
      res = await post(alice, '/org-a/invitations/revoke', {
        invitationId: invitation.id,
      });
      expect(locationOf(res)).toContain('That invitation was not found.');
      expect(await roleOf('org-b', 'bob')).toBe('owner');
      expect(
        await ctx.prisma.organizationInvitation.findUnique({
          where: { id: invitation.id },
        }),
      ).not.toBeNull();
      await ctx.prisma.organizationInvitation.delete({
        where: { id: invitation.id },
      });
    });
  });

  it('lets a plain member manage nothing', async () => {
    const mary = await sessionFor('mary');
    expect(locationOf(await mary.get(`${base}/org-a`))).toContain(
      `${base}?error=`,
    );
    const res = await post(mary, '/org-a/members/role', {
      userId: ids['mary'],
      role: 'owner',
    });
    expect(locationOf(res)).toContain(`${base}?error=`);
    expect(await roleOf('org-a', 'mary')).toBe('member');
  });

  it('refuses a change without the CSRF token', async () => {
    const alice = await sessionFor('alice');
    await alice.get(`/realms/${REALM}/account`);
    const res = await alice.post(`${base}/org-a/mfa`, { requireMfa: 'on' });
    expect(res.status).toBe(303);
    const retry = await alice.get(res.headers.location as string);
    expect(retry.text).toContain('This page has expired. Please try again.');
  });

  describe('roles', () => {
    it('does not let an admin make an owner, change or remove an owner', async () => {
      const adam = await sessionFor('adam');
      let res = await post(adam, '/org-a/members/role', {
        userId: ids['mary'],
        role: 'owner',
      });
      expect(locationOf(res)).toContain('Only an owner can');
      res = await post(adam, '/org-a/members/role', {
        userId: ids['alice'],
        role: 'member',
      });
      expect(locationOf(res)).toContain('Only an owner can');
      res = await post(adam, '/org-a/members/remove', { userId: ids['alice'] });
      expect(locationOf(res)).toContain('Only an owner can');
      res = await post(adam, '/org-a/invitations', {
        email: 'boss@example.test',
        role: 'owner',
      });
      expect(locationOf(res)).toContain('Only an owner can');
      expect(await roleOf('org-a', 'mary')).toBe('member');
      expect(await roleOf('org-a', 'alice')).toBe('owner');
    });

    it('lets an admin promote a member to admin, recorded with the acting user', async () => {
      const adam = await sessionFor('adam');
      const res = await post(adam, '/org-a/members/role', {
        userId: ids['mary'],
        role: 'admin',
      });
      expect(locationOf(res)).toContain(`${base}/org-a?success=`);
      expect(await roleOf('org-a', 'mary')).toBe('admin');
      // Recorded even though the realm has admin events off.
      const event = await ctx.prisma.adminEvent.findFirst({
        where: {
          realmId: seeded.realm.id,
          resourcePath: `organizations/org-a/members/${ids['mary']}`,
        },
        orderBy: { createdAt: 'desc' },
      });
      expect(event?.adminUserId).toBe(ids['adam']);
      expect(event?.representation).toEqual(
        expect.objectContaining({
          via: 'organization_admin_portal',
          role: 'admin',
          previousRole: 'member',
        }),
      );
      await ctx.prisma.organizationMember.update({
        where: {
          organizationId_userId: {
            organizationId: orgs['org-a'],
            userId: ids['mary'],
          },
        },
        data: { role: 'member' },
      });
    });

    it('keeps the last owner', async () => {
      const alice = await sessionFor('alice');
      let res = await post(alice, '/org-a/members/role', {
        userId: ids['alice'],
        role: 'admin',
      });
      expect(locationOf(res)).toContain('at least one owner');
      res = await post(alice, '/org-a/members/remove', {
        userId: ids['alice'],
      });
      expect(locationOf(res)).toContain('at least one owner');
      expect(await roleOf('org-a', 'alice')).toBe('owner');
    });
  });

  it('sends and revokes an invitation of the organization', async () => {
    const alice = await sessionFor('alice');
    const res = await post(alice, '/org-a/invitations', {
      email: 'New.Person@example.test',
      role: 'admin',
    });
    expect(locationOf(res)).toContain(
      'An invitation was sent to new.person@example.test.',
    );
    expect(send).toHaveBeenCalledTimes(1);
    const invitation = await ctx.prisma.organizationInvitation.findFirstOrThrow(
      {
        where: {
          organizationId: orgs['org-a'],
          email: 'new.person@example.test',
        },
      },
    );
    expect(invitation.role).toBe('admin');
    expect((await alice.get(`${base}/org-a`)).text).toContain(
      'new.person@example.test',
    );
    await post(alice, '/org-a/invitations/revoke', {
      invitationId: invitation.id,
    });
    expect(
      await ctx.prisma.organizationInvitation.findUnique({
        where: { id: invitation.id },
      }),
    ).toBeNull();
  });

  it('shows the DNS TXT record and verifies the domain', async () => {
    const alice = await sessionFor('alice');
    const added = await post(alice, '/org-a/domains', {
      domain: 'Acme.Example',
    });
    expect(locationOf(added)).toBe(`${base}/org-a?domain=acme.example#domains`);
    const page = await alice.get(`${base}/org-a?domain=acme.example`);
    expect(page.text).toContain('_idenplane-challenge.acme.example');
    const value = /id="dns-value"[^>]*>([^<]+)</
      .exec(page.text)?.[1]
      ?.replace(/&#x3D;/g, '=');
    expect(value).toMatch(/^idenplane-domain-verification=[0-9a-f]{32}$/);

    const resolveTxt = jest.spyOn(dns, 'resolveTxt');
    resolveTxt.mockResolvedValueOnce([['something-else']]);
    let res = await post(alice, '/org-a/domains/verify', {
      domain: 'acme.example',
    });
    expect(locationOf(res)).toContain('The DNS record was not found');
    resolveTxt.mockResolvedValueOnce([[value!]]);
    res = await post(alice, '/org-a/domains/verify', {
      domain: 'acme.example',
    });
    expect(locationOf(res)).toContain('The domain acme.example is verified.');
    resolveTxt.mockRestore();
    const org = await ctx.prisma.organization.findUniqueOrThrow({
      where: { id: orgs['org-a'] },
    });
    expect(org.verifiedDomains).toEqual(['acme.example']);

    // Bob's organization cannot take the verified domain.
    const bob = await sessionFor('bob');
    res = await post(bob, '/org-b/domains/verify', { domain: 'acme.example' });
    expect(locationOf(res)).toContain(
      'Another organization has already verified',
    );
  });

  it('turns the second-factor requirement on and off', async () => {
    // Signed in with a second factor: the requirement keeps them signed in.
    const adam = await sessionFor('adam', ACR_MFA);
    await post(adam, '/org-a/mfa', { requireMfa: 'on' });
    expect(
      (
        await ctx.prisma.organization.findUniqueOrThrow({
          where: { id: orgs['org-a'] },
        })
      ).requireMfa,
    ).toBe(true);
    // A member's password-only session no longer signs them in.
    const single = await (
      await sessionFor('mary')
    ).get(`/realms/${REALM}/account`);
    expect(locationOf(single)).toBe(`/realms/${REALM}/login`);
    await post(adam, '/org-a/mfa', {});
    expect(
      (
        await ctx.prisma.organization.findUniqueOrThrow({
          where: { id: orgs['org-a'] },
        })
      ).requireMfa,
    ).toBe(false);
  });

  it('shows the SSO page with what to register, and refuses a private provider address', async () => {
    const alice = await sessionFor('alice');
    const page = await alice.get(`${base}/org-a/sso`);
    expect([page.status, locationOf(page)]).toEqual([200, '']);
    expect(page.text).toContain(`/realms/${REALM}/broker/org-org-a/callback`);
    expect(page.text).toContain(`/realms/${REALM}/broker/org-org-a/saml/acs`);
    const res = await post(alice, '/org-a/sso/oidc', {
      discoveryUrl: 'https://127.0.0.1/realms/x',
      clientId: 'c',
      clientSecret: 's',
    });
    expect(locationOf(res)).toContain(`${base}/org-a/sso?error=`);
    expect(
      await ctx.prisma.identityProvider.count({
        where: { realmId: seeded.realm.id },
      }),
    ).toBe(0);
  });

  it('shows the SAML single logout URL to register', async () => {
    const page = await (await sessionFor('alice')).get(`${base}/org-a/sso`);
    expect(page.text).toContain('id="sp-slo-url"');
    expect(page.text).toContain(`/realms/${REALM}/broker/org-org-a/saml/slo`);
  });

  describe('a recent sign-in for SSO and MFA changes', () => {
    beforeAll(() => setRealm({ orgAdminReauthMinutes: 15 }));
    afterAll(() => setRealm({ orgAdminReauthMinutes: 0 }));

    const requireMfa = async () =>
      (
        await ctx.prisma.organization.findUniqueOrThrow({
          where: { id: orgs['org-a'] },
        })
      ).requireMfa;

    it('sends an older sign-in to sign in again, back to the page, and changes nothing', async () => {
      const alice = await sessionFor('alice', ACR_MFA, 30);
      const page = await alice.get(`${base}/org-a/sso`);
      expect(page.status).toBe(200);
      expect(page.text).toContain('id="reauth-notice"');
      // Handlebars escapes "=" in attribute values.
      expect(page.text).toMatch(
        new RegExp(`${base}/org-a/reauth\\?page(=|&#x3D;)sso`),
      );

      const res = await post(alice, '/org-a/mfa', { requireMfa: 'on' });
      expect(locationOf(res)).toMatch(
        new RegExp(`^/realms/${REALM}/login\\?info=`),
      );
      expect(
        decodeURIComponent(alice.jar.get('IDENPLANE_ORG_REAUTH') ?? ''),
      ).toBe(`${base}/org-a`);
      expect(await requireMfa()).toBe(false);

      const saml = await post(alice, '/org-a/sso/saml', {
        metadataXml: '<x/>',
      });
      expect(locationOf(saml)).toMatch(
        new RegExp(`^/realms/${REALM}/login\\?info=`),
      );
      expect(
        decodeURIComponent(alice.jar.get('IDENPLANE_ORG_REAUTH') ?? ''),
      ).toBe(`${base}/org-a/sso`);

      const again = await alice.get(`${base}/org-a/reauth?page=sso`);
      expect(locationOf(again)).toMatch(
        new RegExp(`^/realms/${REALM}/login\\?info=`),
      );
    });

    it('lets a recent sign-in make the change, without the notice', async () => {
      const alice = await sessionFor('alice', ACR_MFA, 2);
      const page = await alice.get(`${base}/org-a`);
      expect(page.text).not.toContain('id="reauth-notice"');
      await post(alice, '/org-a/mfa', { requireMfa: 'on' });
      expect(await requireMfa()).toBe(true);
      await post(alice, '/org-a/mfa', {});
      expect(await requireMfa()).toBe(false);
    });

    it('does not ask with the check off', async () => {
      await setRealm({ orgAdminReauthMinutes: 0 });
      try {
        const alice = await sessionFor('alice', ACR_MFA, 600);
        await post(alice, '/org-a/mfa', { requireMfa: 'on' });
        expect(await requireMfa()).toBe(true);
        await post(alice, '/org-a/mfa', {});
      } finally {
        await setRealm({ orgAdminReauthMinutes: 15 });
      }
    });
  });

  it('renders right to left in Arabic', async () => {
    await setRealm({ defaultLocale: 'ar', supportedLocales: ['ar', 'en'] });
    try {
      const page = await (await sessionFor('alice')).get(`${base}/org-a`);
      expect([page.status, locationOf(page)]).toEqual([200, '']);
      expect(page.text).toContain('dir="rtl"');
      // The page text is Arabic ("Members").
      expect(page.text).toContain('الأعضاء');
      // Addresses and DNS values stay left to right.
      expect(page.text).toMatch(/dir="ltr"/);
    } finally {
      await setRealm({ defaultLocale: 'en', supportedLocales: [] });
    }
  });
});
