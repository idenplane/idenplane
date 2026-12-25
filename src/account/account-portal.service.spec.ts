import { NotFoundException } from '@nestjs/common';
import type { Realm, User } from '@prisma/client';
import {
  AccountPortalService,
  EMAIL_CHANGE_ACTION,
} from './account-portal.service.js';
import { LoginEventType } from '../events/event-types.js';
import { serverText } from '../theme/server-messages.js';

const model = (...methods: string[]) =>
  Object.fromEntries(methods.map((m) => [m, jest.fn()]));

describe('AccountPortalService', () => {
  let prisma: Record<string, Record<string, jest.Mock>>;
  let sessions: {
    revokeSession: jest.Mock;
    revokeAllUserSessions: jest.Mock;
    revokeUserClientSessions: jest.Mock;
  };
  let consents: { revokeConsent: jest.Mock; withdrawCategory: jest.Mock };
  let events: { recordLoginEvent: jest.Mock };
  let emailService: { isConfigured: jest.Mock; sendEmail: jest.Mock };
  let themeEmail: {
    localeFor: jest.Mock;
    renderEmail: jest.Mock;
    getSubject: jest.Mock;
  };
  let crypto: { generateSecret: jest.Mock; sha256: jest.Mock };
  let config: { get: jest.Mock };
  let service: AccountPortalService;

  const realm = {
    id: 'realm-1',
    name: 'acme',
    allowedEmailDomains: [],
    webAuthnEnabled: true,
    ssoSessionIdleTimeout: 0,
    ssoSessionIdleTimeoutRememberMe: 0,
  } as unknown as Realm;

  const user = {
    id: 'user-1',
    realmId: 'realm-1',
    username: 'jdoe',
    email: 'jdoe@example.com',
    emailVerified: true,
    enabled: true,
    passwordHash: 'hash',
    federationLink: null,
    locale: 'ar',
  } as unknown as User;

  const context = { ipAddress: '203.0.113.7', userAgent: 'jest' };

  beforeEach(() => {
    prisma = {
      loginSession: model('findMany', 'findFirst', 'deleteMany'),
      session: model('findMany', 'findFirst'),
      client: model('findMany'),
      consentCategory: model('findMany'),
      userConsent: model('findMany', 'findFirst'),
      pendingAction: model('findFirst', 'findUnique', 'create', 'deleteMany'),
      user: model('findFirst', 'update'),
      verificationToken: model('deleteMany'),
      federatedIdentity: model('findMany', 'findFirst', 'count', 'deleteMany'),
      webAuthnCredential: model('count'),
      identityProvider: model('findMany'),
    };
    prisma.pendingAction.deleteMany.mockResolvedValue({ count: 1 });
    prisma.pendingAction.create.mockResolvedValue({ id: 'action-1' });
    prisma.client.findMany.mockResolvedValue([]);
    prisma.consentCategory.findMany.mockResolvedValue([]);
    sessions = {
      revokeSession: jest.fn().mockResolvedValue(undefined),
      revokeAllUserSessions: jest.fn().mockResolvedValue(undefined),
      revokeUserClientSessions: jest.fn().mockResolvedValue(1),
    };
    consents = {
      withdrawCategory: jest.fn(),
      revokeConsent: jest.fn().mockResolvedValue(undefined),
    };
    events = { recordLoginEvent: jest.fn().mockResolvedValue(undefined) };
    emailService = {
      isConfigured: jest.fn().mockResolvedValue(true),
      sendEmail: jest.fn().mockResolvedValue(undefined),
    };
    themeEmail = {
      localeFor: jest.fn().mockResolvedValue('ar'),
      renderEmail: jest.fn().mockReturnValue('<p>html</p>'),
      getSubject: jest.fn((_realm, key: string) => `subject:${key}`),
    };
    crypto = {
      generateSecret: jest.fn().mockReturnValue('raw-token'),
      sha256: jest.fn((v: string) => `sha(${v})`),
    };
    config = {
      get: jest.fn((_key: string, fallback: string) => fallback),
    };
    service = new AccountPortalService(
      prisma as never,
      crypto as never,
      sessions as never,
      consents as never,
      events as never,
      emailService as never,
      config as never,
      themeEmail as never,
    );
  });

  /** The service with an LDAP write-back (WRITABLE providers). */
  const withLdap = (ldapWrite: unknown) =>
    new AccountPortalService(
      prisma as never,
      crypto as never,
      sessions as never,
      consents as never,
      events as never,
      emailService as never,
      config as never,
      themeEmail as never,
      undefined,
      ldapWrite as never,
    );

  // ─── Sessions ─────────────────────────────────────────────

  describe('listSessions', () => {
    it("lists only this user's sessions, the current one first", async () => {
      prisma.loginSession.findMany.mockResolvedValue([
        {
          id: 'sso-other',
          tokenHash: 'other-hash',
          ipAddress: '203.0.113.9',
          userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0',
          createdAt: new Date('2026-12-01T08:00:00Z'),
          lastActivityAt: new Date('2026-12-01T11:00:00Z'),
        },
        {
          id: 'sso-here',
          tokenHash: 'current-hash',
          ipAddress: null,
          userAgent: null,
          createdAt: new Date('2026-12-01T09:00:00Z'),
          lastActivityAt: new Date('2026-12-01T09:30:00Z'),
        },
      ]);
      prisma.session.findMany.mockResolvedValue([
        {
          id: 'oauth-1',
          clientId: 'billing',
          ipAddress: '203.0.113.7',
          userAgent: 'curl/8.5.0',
          createdAt: new Date('2026-12-01T07:00:00Z'),
          refreshTokens: [
            { createdAt: new Date('2026-12-01T10:00:00Z'), isOffline: true },
          ],
        },
      ]);
      prisma.client.findMany.mockResolvedValue([
        { clientId: 'billing', name: 'Billing' },
      ]);

      const list = await service.listSessions(realm, 'user-1', 'current-hash');

      expect(list.map((s) => s.id)).toEqual([
        'sso-here',
        'sso-other',
        'oauth-1',
      ]);
      expect(list[0]).toMatchObject({ current: true, type: 'sso' });
      expect(list[1]).toMatchObject({
        current: false,
        browser: 'Firefox',
        os: 'Linux',
        // Geo-IP is off (GEOIP_PROVIDER unset): no location.
        location: null,
      });
      expect(list[2]).toMatchObject({
        type: 'oauth',
        clientName: 'Billing',
        offline: true,
        browser: 'curl',
        lastActiveAt: new Date('2026-12-01T10:00:00Z'),
      });
      expect(prisma.loginSession.findMany.mock.calls[0][0].where).toMatchObject(
        { userId: 'user-1', realmId: 'realm-1' },
      );
      expect(prisma.session.findMany.mock.calls[0][0].where).toMatchObject({
        userId: 'user-1',
        user: { realmId: 'realm-1' },
      });
      expect(prisma.client.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', clientId: { in: ['billing'] } },
        select: { clientId: true, name: true },
      });
    });

    it('shows a coarse location when geo-IP is on, never for a private address', async () => {
      const previous = process.env['GEOIP_PROVIDER'];
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            status: 'success',
            city: 'Cairo',
            country: 'Egypt',
          }),
      } as Response);
      try {
        prisma.loginSession.findMany.mockResolvedValue([
          {
            id: 'a',
            tokenHash: 'x',
            ipAddress: '198.51.100.20',
            userAgent: null,
            createdAt: new Date(),
            lastActivityAt: new Date(),
          },
          {
            id: 'b',
            tokenHash: 'y',
            ipAddress: '127.0.0.1',
            userAgent: null,
            createdAt: new Date(0),
            lastActivityAt: new Date(0),
          },
        ]);
        prisma.session.findMany.mockResolvedValue([]);

        const list = await service.listSessions(realm, 'user-1');

        expect(list[0].location).toBe('Cairo, Egypt');
        expect(list[1].location).toBeNull();
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        // Looked up once per process.
        await service.listSessions(realm, 'user-1');
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      } finally {
        fetchSpy.mockRestore();
        if (previous === undefined) delete process.env['GEOIP_PROVIDER'];
        else process.env['GEOIP_PROVIDER'] = previous;
      }
    });
  });

  describe('signOutSession', () => {
    it("never touches another user's SSO session", async () => {
      prisma.loginSession.findFirst.mockResolvedValue(null);

      await expect(
        service.signOutSession(
          realm,
          'user-1',
          'sso-of-bob',
          'sso',
          'current-hash',
          context,
        ),
      ).resolves.toBe('not_found');

      expect(prisma.loginSession.findFirst).toHaveBeenCalledWith({
        where: { id: 'sso-of-bob', userId: 'user-1', realmId: 'realm-1' },
        select: { tokenHash: true },
      });
      expect(prisma.loginSession.deleteMany).not.toHaveBeenCalled();
      expect(events.recordLoginEvent).not.toHaveBeenCalled();
    });

    it('ends an SSO session of the user and records the sign-out', async () => {
      prisma.loginSession.findFirst.mockResolvedValue({ tokenHash: 'other' });

      await expect(
        service.signOutSession(
          realm,
          'user-1',
          'sso-1',
          'sso',
          'current-hash',
          context,
        ),
      ).resolves.toBe('signed_out');

      expect(prisma.loginSession.deleteMany).toHaveBeenCalledWith({
        where: { id: 'sso-1', userId: 'user-1', realmId: 'realm-1' },
      });
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LoginEventType.LOGOUT,
          userId: 'user-1',
          sessionId: 'sso-1',
          details: { via: 'account_console', sessionType: 'sso' },
        }),
      );
    });

    it("says so when it was this browser's own session", async () => {
      prisma.loginSession.findFirst.mockResolvedValue({
        tokenHash: 'current-hash',
      });

      await expect(
        service.signOutSession(
          realm,
          'user-1',
          'sso-here',
          'sso',
          'current-hash',
          context,
        ),
      ).resolves.toBe('current');
    });

    it('ends an OAuth session of the user like the admin action (tokens, back-channel)', async () => {
      prisma.session.findFirst.mockResolvedValue({ id: 'oauth-1' });

      await expect(
        service.signOutSession(
          realm,
          'user-1',
          'oauth-1',
          'oauth',
          undefined,
          context,
        ),
      ).resolves.toBe('signed_out');
      expect(prisma.session.findFirst).toHaveBeenCalledWith({
        where: {
          id: 'oauth-1',
          userId: 'user-1',
          user: { realmId: 'realm-1' },
        },
        select: { id: true },
      });
      expect(sessions.revokeSession).toHaveBeenCalledWith(
        realm,
        'oauth-1',
        'oauth',
      );
    });

    it("refuses another user's OAuth session, or one that ended meanwhile", async () => {
      prisma.session.findFirst.mockResolvedValue(null);
      await expect(
        service.signOutSession(realm, 'user-1', 'x', 'oauth', undefined, {}),
      ).resolves.toBe('not_found');
      expect(sessions.revokeSession).not.toHaveBeenCalled();

      prisma.session.findFirst.mockResolvedValue({ id: 'x' });
      sessions.revokeSession.mockRejectedValue(new NotFoundException());
      await expect(
        service.signOutSession(realm, 'user-1', 'x', 'oauth', undefined, {}),
      ).resolves.toBe('not_found');
    });

    it('rejects an unknown session type', async () => {
      await expect(
        service.signOutSession(realm, 'user-1', 'x', 'saml', undefined, {}),
      ).resolves.toBe('not_found');
    });
  });

  it('signs out every other session, keeping this browser', async () => {
    await service.signOutOtherSessions(
      realm,
      'user-1',
      'current-hash',
      context,
    );

    expect(sessions.revokeAllUserSessions).toHaveBeenCalledWith(
      realm,
      'user-1',
      { keepLoginSessionTokenHash: 'current-hash' },
    );
    expect(events.recordLoginEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: LoginEventType.LOGOUT,
        details: { via: 'account_console', otherSessions: true },
      }),
    );
  });

  // ─── Applications ─────────────────────────────────────────

  describe('applications', () => {
    it('ends the client sessions after a successful category withdrawal only', async () => {
      prisma.userConsent.findFirst.mockResolvedValue({
        client: { clientId: 'billing', name: 'Billing' },
      });
      consents.withdrawCategory
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce('News');
      const remove = () =>
        service.revokeApplication(
          realm,
          'user-1',
          'uuid-1',
          context,
          'category',
        );
      expect(await remove()).toBeNull();
      expect(sessions.revokeUserClientSessions).not.toHaveBeenCalled();
      expect(await remove()).toBe('Billing / News');
      expect(consents.withdrawCategory).toHaveBeenCalledWith(
        realm.id,
        'user-1',
        'uuid-1',
        'category',
        context,
      );
      expect(sessions.revokeUserClientSessions).toHaveBeenCalledWith(
        realm,
        'user-1',
        'billing',
      );
      expect(consents.revokeConsent).not.toHaveBeenCalled();
    });
    it("lists the user's consents in this realm", async () => {
      prisma.userConsent.findMany.mockResolvedValue([
        {
          scopes: ['openid', 'email'],
          updatedAt: new Date('2026-11-30T12:00:00Z'),
          client: {
            id: 'uuid-1',
            clientId: 'billing',
            name: null,
            description: 'Invoices',
          },
        },
      ]);

      await expect(service.listApplications(realm, 'user-1')).resolves.toEqual([
        {
          id: 'uuid-1',
          name: 'billing',
          description: 'Invoices',
          scopes: ['openid', 'email'],
          categories: [],
          grantedAt: new Date('2026-11-30T12:00:00Z'),
        },
      ]);
      expect(prisma.userConsent.findMany.mock.calls[0][0].where).toEqual({
        userId: 'user-1',
        client: { realmId: 'realm-1' },
      });
    });

    it('revokes the consent and signs the user out of the client', async () => {
      prisma.userConsent.findFirst.mockResolvedValue({
        client: { clientId: 'billing', name: 'Billing' },
      });

      await expect(
        service.revokeApplication(realm, 'user-1', 'uuid-1', context),
      ).resolves.toBe('Billing');

      expect(prisma.userConsent.findFirst).toHaveBeenCalledWith({
        where: {
          userId: 'user-1',
          clientId: 'uuid-1',
          client: { realmId: 'realm-1' },
        },
        select: { client: { select: { clientId: true, name: true } } },
      });
      expect(consents.revokeConsent).toHaveBeenCalledWith(
        'realm-1',
        'user-1',
        'uuid-1',
        {
          ipAddress: '203.0.113.7',
          userAgent: 'jest',
          metadata: { source: 'account_console' },
        },
      );
      expect(sessions.revokeUserClientSessions).toHaveBeenCalledWith(
        realm,
        'user-1',
        'billing',
      );
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LoginEventType.REVOKE_GRANT,
          clientId: 'billing',
        }),
      );
    });

    it("does nothing for a client the user never granted (or another user's)", async () => {
      prisma.userConsent.findFirst.mockResolvedValue(null);

      await expect(
        service.revokeApplication(realm, 'user-1', 'uuid-1', context),
      ).resolves.toBeNull();
      expect(consents.revokeConsent).not.toHaveBeenCalled();
      expect(sessions.revokeUserClientSessions).not.toHaveBeenCalled();
    });
  });

  // ─── Email address ────────────────────────────────────────

  describe('emailChangeBlocked', () => {
    it('refuses a user of a READ_ONLY LDAP provider, whose address the directory manages', async () => {
      await expect(
        service.emailChangeBlocked({ ...user, federationLink: 'ldap-1' }),
      ).resolves.toBe(serverText('msgEmailChangeFederated'));
      const ldapWrite = { writableProvider: jest.fn().mockResolvedValue(null) };
      await expect(
        withLdap(ldapWrite).emailChangeBlocked({
          ...user,
          passwordHash: null,
          federationLink: 'ldap-1',
        }),
      ).resolves.toBe(serverText('msgEmailChangeFederated'));
    });

    it('lets a user of a WRITABLE LDAP provider change it, with their directory password', async () => {
      const ldapWrite = {
        writableProvider: jest.fn().mockResolvedValue({ id: 'ldap-1' }),
        verifyPassword: jest.fn().mockResolvedValue(true),
      };
      const ldapUser = {
        ...user,
        passwordHash: null,
        federationLink: 'ldap-1',
      };
      const portal = withLdap(ldapWrite);
      await expect(portal.emailChangeBlocked(ldapUser)).resolves.toBeNull();
      await expect(
        portal.verifyDirectoryPassword(ldapUser, 'pw'),
      ).resolves.toBe(true);
      expect(ldapWrite.verifyPassword).toHaveBeenCalledWith(ldapUser, 'pw');
      // Never for a local user.
      ldapWrite.writableProvider.mockResolvedValue(null);
      await expect(portal.verifyDirectoryPassword(user, 'pw')).resolves.toBe(
        false,
      );
    });

    it('refuses a user with no password to confirm the change with', async () => {
      await expect(
        service.emailChangeBlocked({ ...user, passwordHash: null }),
      ).resolves.toBe(serverText('msgEmailChangeAdminOnly'));
    });

    it('lets a local user with a password change it', async () => {
      await expect(service.emailChangeBlocked(user)).resolves.toBeNull();
    });
  });

  describe('checkNewEmail', () => {
    it.each(['', 'not-an-address', 'a@b', `${'x'.repeat(250)}@example.com`])(
      'refuses %j',
      (input) => {
        expect(service.checkNewEmail(realm, user, input)).toEqual({
          error: serverText('msgEmailChangeInvalid'),
        });
      },
    );

    it('refuses the current address, whatever its case', () => {
      expect(service.checkNewEmail(realm, user, ' JDoe@Example.com ')).toEqual({
        error: serverText('msgEmailChangeSame'),
      });
    });

    it("keeps to the realm's allowed domains", () => {
      const restricted = {
        ...realm,
        allowedEmailDomains: ['corp.example', 'example.org'],
      } as Realm;
      expect(
        service.checkNewEmail(restricted, user, 'jdoe@elsewhere.example'),
      ).toEqual({
        error: serverText('msgEmailChangeDomain', 'corp.example, example.org'),
      });
      expect(
        service.checkNewEmail(restricted, user, 'jdoe@CORP.example'),
      ).toEqual({ email: 'jdoe@CORP.example' });
    });

    it('accepts a new address, trimmed', () => {
      expect(service.checkNewEmail(realm, user, ' new@example.com ')).toEqual({
        email: 'new@example.com',
      });
    });
  });

  describe('requestEmailChange', () => {
    beforeEach(() => {
      prisma.pendingAction.findFirst.mockResolvedValue(null);
      prisma.user.findFirst.mockResolvedValue(null);
    });

    it('sends a single-use, short-lived link to the new address, in the user language', async () => {
      const before = Date.now();
      await expect(
        service.requestEmailChange(realm, user, 'new@example.com', context),
      ).resolves.toEqual({ ok: true });

      // The previous request is replaced.
      expect(prisma.pendingAction.deleteMany).toHaveBeenCalledWith({
        where: {
          type: EMAIL_CHANGE_ACTION,
          data: { path: ['userId'], equals: 'user-1' },
        },
      });
      const created = prisma.pendingAction.create.mock.calls[0][0].data;
      expect(created).toMatchObject({
        tokenHash: 'sha(raw-token)',
        type: EMAIL_CHANGE_ACTION,
        data: {
          userId: 'user-1',
          realmId: 'realm-1',
          email: 'new@example.com',
          previousEmail: 'jdoe@example.com',
        },
      });
      const ttl = (created.expiresAt as Date).getTime() - before;
      expect(ttl).toBeGreaterThan(29 * 60_000);
      expect(ttl).toBeLessThanOrEqual(30 * 60_000 + 1_000);

      expect(themeEmail.localeFor).toHaveBeenCalledWith(realm, {
        locale: 'ar',
      });
      expect(themeEmail.renderEmail).toHaveBeenCalledWith(
        realm,
        'email-change',
        {
          username: 'jdoe',
          confirmUrl:
            'http://localhost:3000/realms/acme/account/email/confirm?token=raw-token',
          minutes: 30,
        },
        'ar',
      );
      expect(emailService.sendEmail).toHaveBeenCalledWith(
        'acme',
        'new@example.com',
        'subject:emailChangeSubject',
        '<p>html</p>',
      );
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: LoginEventType.SEND_UPDATE_EMAIL }),
      );
    });

    it('sends nothing for an address another account has, and says the same', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'user-2' });

      await expect(
        service.requestEmailChange(realm, user, 'taken@example.com', context),
      ).resolves.toEqual({ ok: true });

      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          id: { not: 'user-1' },
          OR: [
            { email: { equals: 'taken@example.com', mode: 'insensitive' } },
            { username: { equals: 'taken@example.com', mode: 'insensitive' } },
          ],
        },
        select: { id: true },
      });
      expect(prisma.pendingAction.create).not.toHaveBeenCalled();
      expect(emailService.sendEmail).not.toHaveBeenCalled();
    });

    it('allows one request a minute', async () => {
      prisma.pendingAction.findFirst.mockResolvedValue({
        createdAt: new Date(Date.now() - 20_000),
      });

      const result = await service.requestEmailChange(
        realm,
        user,
        'new@example.com',
        context,
      );

      expect(result.ok).toBe(false);
      expect(!result.ok && result.error).toMatch(/^Please wait \d+ seconds/);
      expect(emailService.sendEmail).not.toHaveBeenCalled();
    });

    it('refuses when the realm cannot send email', async () => {
      emailService.isConfigured.mockResolvedValue(false);

      await expect(
        service.requestEmailChange(realm, user, 'new@example.com', context),
      ).resolves.toEqual({
        ok: false,
        error: serverText('msgEmailChangeUnavailable'),
      });
      expect(prisma.pendingAction.create).not.toHaveBeenCalled();
    });

    it('drops the request when the email cannot be sent', async () => {
      emailService.sendEmail.mockRejectedValue(new Error('smtp down'));

      await expect(
        service.requestEmailChange(realm, user, 'new@example.com', context),
      ).resolves.toEqual({
        ok: false,
        error: serverText('msgEmailChangeUnavailable'),
      });
      expect(prisma.pendingAction.deleteMany).toHaveBeenLastCalledWith({
        where: { id: 'action-1' },
      });
    });
  });

  describe('confirmEmailChange of a WRITABLE LDAP user', () => {
    const ldapUser = {
      ...user,
      passwordHash: null,
      federationLink: 'ldap-1',
      // A username that looks like the address stays the directory's.
      username: 'jdoe@example.com',
    };
    let ldapWrite: {
      writableProvider: jest.Mock;
      writeProfile: jest.Mock;
    };

    beforeEach(() => {
      ldapWrite = {
        writableProvider: jest.fn().mockResolvedValue({ id: 'ldap-1' }),
        writeProfile: jest.fn().mockResolvedValue(true),
      };
      prisma.pendingAction.findUnique.mockResolvedValue({
        id: 'action-1',
        type: EMAIL_CHANGE_ACTION,
        expiresAt: new Date(Date.now() + 600_000),
        data: {
          userId: 'user-1',
          realmId: 'realm-1',
          email: 'new@example.com',
          previousEmail: 'jdoe@example.com',
        },
      });
      prisma.user.findFirst
        .mockResolvedValueOnce(ldapUser)
        .mockResolvedValueOnce(null);
      prisma.user.update.mockResolvedValue({});
    });

    it('writes the confirmed address to LDAP first', async () => {
      await expect(
        withLdap(ldapWrite).confirmEmailChange(realm, 'raw-token', context),
      ).resolves.toMatchObject({ ok: true, email: 'new@example.com' });
      expect(ldapWrite.writeProfile).toHaveBeenCalledWith(ldapUser, {
        fields: { email: 'new@example.com' },
      });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { email: 'new@example.com', emailVerified: true },
      });
    });

    it('changes nothing when LDAP refuses', async () => {
      ldapWrite.writeProfile.mockRejectedValue(new Error('LDAP write failed'));
      await expect(
        withLdap(ldapWrite).confirmEmailChange(realm, 'raw-token', context),
      ).resolves.toEqual({
        ok: false,
        error: serverText('msgDirectoryUpdateFailed'),
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('confirmEmailChange', () => {
    const action = (data: Record<string, unknown> = {}, minutes = 10) => ({
      id: 'action-1',
      type: EMAIL_CHANGE_ACTION,
      expiresAt: new Date(Date.now() + minutes * 60_000),
      data: {
        userId: 'user-1',
        realmId: 'realm-1',
        email: 'new@example.com',
        previousEmail: 'jdoe@example.com',
        ...data,
      },
    });
    const invalid = {
      ok: false,
      error: serverText('msgEmailChangeLinkInvalid'),
    };

    beforeEach(() => {
      prisma.pendingAction.findUnique.mockResolvedValue(action());
      prisma.user.findFirst
        .mockResolvedValueOnce(user) // the user
        .mockResolvedValueOnce(null); // nobody else has the address
      prisma.user.update.mockResolvedValue({});
    });

    it('changes the address, verified, and tells the old one', async () => {
      await expect(
        service.confirmEmailChange(realm, 'raw-token', context),
      ).resolves.toEqual({
        ok: true,
        userId: 'user-1',
        email: 'new@example.com',
      });

      expect(prisma.pendingAction.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: 'sha(raw-token)' },
      });
      // Used up.
      expect(prisma.pendingAction.deleteMany).toHaveBeenCalledWith({
        where: { id: 'action-1' },
      });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { email: 'new@example.com', emailVerified: true },
      });
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LoginEventType.UPDATE_EMAIL,
          details: {
            previousEmail: 'jdoe@example.com',
            email: 'new@example.com',
            usernameChanged: false,
          },
        }),
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(themeEmail.renderEmail).toHaveBeenCalledWith(
        realm,
        'email-changed',
        { username: 'jdoe', newEmail: 'new@example.com' },
        'ar',
      );
      expect(emailService.sendEmail).toHaveBeenCalledWith(
        'acme',
        'jdoe@example.com',
        'subject:emailChangedSubject',
        '<p>html</p>',
      );
    });

    it('changes the username too when the user signs in with their address', async () => {
      prisma.user.findFirst
        .mockReset()
        .mockResolvedValueOnce({ ...user, username: 'JDoe@example.com' })
        .mockResolvedValueOnce(null);

      await service.confirmEmailChange(realm, 'raw-token', context);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: {
          email: 'new@example.com',
          emailVerified: true,
          username: 'new@example.com',
        },
      });
    });

    it.each<[string, () => void]>([
      ['no token', () => undefined],
      [
        'an unknown token',
        () => prisma.pendingAction.findUnique.mockResolvedValue(null),
      ],
      [
        'another kind of action',
        () =>
          prisma.pendingAction.findUnique.mockResolvedValue({
            ...action(),
            type: 'consent_request',
          }),
      ],
      [
        'a used token (a concurrent request took it)',
        () => prisma.pendingAction.deleteMany.mockResolvedValue({ count: 0 }),
      ],
      [
        'an expired token',
        () => prisma.pendingAction.findUnique.mockResolvedValue(action({}, -1)),
      ],
      [
        'an address changed since the request',
        () =>
          prisma.pendingAction.findUnique.mockResolvedValue(
            action({ previousEmail: 'older@example.com' }),
          ),
      ],
    ])('refuses %s', async (name, arrange) => {
      arrange();
      const token = name === 'no token' ? undefined : 'raw-token';
      await expect(
        service.confirmEmailChange(realm, token, context),
      ).resolves.toEqual(invalid);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it("refuses another realm's token without using it up", async () => {
      prisma.pendingAction.findUnique.mockResolvedValue(
        action({ realmId: 'realm-2' }),
      );

      await expect(
        service.confirmEmailChange(realm, 'raw-token', context),
      ).resolves.toEqual(invalid);
      expect(prisma.pendingAction.deleteMany).not.toHaveBeenCalled();
    });

    it('refuses an address taken meanwhile', async () => {
      prisma.user.findFirst
        .mockReset()
        .mockResolvedValueOnce(user)
        .mockResolvedValueOnce({ id: 'user-2' });

      await expect(
        service.confirmEmailChange(realm, 'raw-token', context),
      ).resolves.toEqual({
        ok: false,
        error: serverText('msgEmailChangeTaken'),
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('refuses when the unique index catches a concurrent change', async () => {
      prisma.user.update.mockRejectedValue(
        Object.assign(new Error('unique'), { code: 'P2002' }),
      );

      await expect(
        service.confirmEmailChange(realm, 'raw-token', context),
      ).resolves.toEqual({
        ok: false,
        error: serverText('msgEmailChangeTaken'),
      });
    });

    it('checks the allowed domains again', async () => {
      const restricted = {
        ...realm,
        allowedEmailDomains: ['corp.example'],
      } as Realm;

      await expect(
        service.confirmEmailChange(restricted, 'raw-token', context),
      ).resolves.toEqual({
        ok: false,
        error: serverText('msgEmailChangeDomain', 'corp.example'),
      });
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('refuses a user federated from LDAP since', async () => {
      prisma.user.findFirst
        .mockReset()
        .mockResolvedValueOnce({ ...user, federationLink: 'ldap-1' });

      await expect(
        service.confirmEmailChange(realm, 'raw-token', context),
      ).resolves.toEqual({
        ok: false,
        error: serverText('msgEmailChangeFederated'),
      });
    });
  });

  // ─── Linked accounts ──────────────────────────────────────

  describe('linked accounts', () => {
    const passwordless = { ...user, passwordHash: null } as User;

    it("offers the realm's enabled providers the user has no link to", async () => {
      prisma.identityProvider.findMany.mockResolvedValue([
        { alias: 'github', displayName: 'GitHub' },
        { alias: 'gitlab', displayName: null },
      ]);
      const providers = await service.listLinkableProviders(
        realm,
        user as User,
      );
      expect(providers).toEqual([
        { alias: 'github', name: 'GitHub' },
        { alias: 'gitlab', name: 'gitlab' },
      ]);
      expect(prisma.identityProvider.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            realmId: realm.id,
            enabled: true,
            federatedIdentities: { none: { userId: user.id } },
          },
        }),
      );
    });

    it("leaves out an organization's own providers", async () => {
      const homeRealm = {
        managedIdentityProviderAliases: jest
          .fn()
          .mockResolvedValue(['acme-sso']),
      };
      const withOrgs = new AccountPortalService(
        prisma as never,
        { sha256: jest.fn() } as never,
        sessions as never,
        consents as never,
        events as never,
        emailService as never,
        { get: jest.fn() } as never,
        themeEmail as never,
        homeRealm as never,
      );
      prisma.identityProvider.findMany.mockResolvedValue([]);
      await withOrgs.listLinkableProviders(realm, user as User);
      expect(
        prisma.identityProvider.findMany.mock.calls[0][0].where,
      ).toMatchObject({
        alias: { notIn: ['acme-sso'] },
      });
    });

    it('lists the links, and which can be unlinked', async () => {
      prisma.federatedIdentity.findMany.mockResolvedValue([
        {
          id: 'link-1',
          externalUsername: null,
          externalEmail: 'jdoe@gmail.example',
          createdAt: new Date('2026-01-01T00:00:00Z'),
          identityProvider: { alias: 'google', displayName: 'Google' },
        },
      ]);
      prisma.webAuthnCredential.count.mockResolvedValue(0);
      prisma.federatedIdentity.count.mockResolvedValue(0);

      const [link] = await service.listLinkedAccounts(realm, passwordless);

      expect(link).toEqual({
        id: 'link-1',
        provider: 'Google',
        externalUsername: 'jdoe@gmail.example',
        linkedAt: new Date('2026-01-01T00:00:00Z'),
        canUnlink: false,
      });
      expect(prisma.federatedIdentity.findMany.mock.calls[0][0].where).toEqual({
        userId: 'user-1',
        identityProvider: { realmId: 'realm-1' },
      });
    });

    it('unlinks when a password remains', async () => {
      prisma.federatedIdentity.findFirst.mockResolvedValue({
        identityProvider: { alias: 'google', displayName: null },
      });
      prisma.federatedIdentity.deleteMany.mockResolvedValue({ count: 1 });

      await expect(
        service.unlinkAccount(realm, user, 'link-1', context),
      ).resolves.toEqual({ ok: true, provider: 'google' });
      expect(prisma.federatedIdentity.deleteMany).toHaveBeenCalledWith({
        where: { id: 'link-1', userId: 'user-1' },
      });
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LoginEventType.REMOVE_FEDERATED_IDENTITY,
          details: { via: 'account_console', identityProvider: 'google' },
        }),
      );
    });

    it('unlinks when a passkey or another link remains', async () => {
      prisma.federatedIdentity.findFirst.mockResolvedValue({
        identityProvider: { alias: 'google', displayName: 'Google' },
      });
      prisma.webAuthnCredential.count.mockResolvedValue(1);
      prisma.federatedIdentity.count.mockResolvedValue(0);
      await expect(
        service.unlinkAccount(realm, passwordless, 'link-1', context),
      ).resolves.toMatchObject({ ok: true });

      prisma.webAuthnCredential.count.mockResolvedValue(0);
      prisma.federatedIdentity.count.mockResolvedValue(1);
      await expect(
        service.unlinkAccount(realm, passwordless, 'link-1', context),
      ).resolves.toMatchObject({ ok: true });
      expect(prisma.federatedIdentity.count).toHaveBeenLastCalledWith({
        where: {
          userId: 'user-1',
          id: { not: 'link-1' },
          identityProvider: { realmId: 'realm-1', enabled: true },
        },
      });
    });

    it('refuses to unlink the last way to sign in', async () => {
      prisma.federatedIdentity.findFirst.mockResolvedValue({
        identityProvider: { alias: 'google', displayName: 'Google' },
      });
      prisma.webAuthnCredential.count.mockResolvedValue(3);
      prisma.federatedIdentity.count.mockResolvedValue(0);
      // Passkeys do not count where the realm has them off.
      const noPasskeys = { ...realm, webAuthnEnabled: false } as Realm;

      await expect(
        service.unlinkAccount(noPasskeys, passwordless, 'link-1', context),
      ).resolves.toEqual({ ok: false, reason: 'last' });
      expect(prisma.federatedIdentity.deleteMany).not.toHaveBeenCalled();
    });

    it("refuses another user's link", async () => {
      prisma.federatedIdentity.findFirst.mockResolvedValue(null);

      await expect(
        service.unlinkAccount(realm, user, 'link-of-bob', context),
      ).resolves.toEqual({ ok: false, reason: 'not_found' });
      expect(prisma.federatedIdentity.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'link-of-bob',
            userId: 'user-1',
            identityProvider: { realmId: 'realm-1' },
          },
        }),
      );
      expect(prisma.federatedIdentity.deleteMany).not.toHaveBeenCalled();
    });
  });

  it('cleans up expired email change requests', async () => {
    await service.cleanupExpiredEmailChanges();

    expect(prisma.pendingAction.deleteMany).toHaveBeenCalledWith({
      where: { type: EMAIL_CHANGE_ACTION, expiresAt: { lt: expect.any(Date) } },
    });
  });
});
