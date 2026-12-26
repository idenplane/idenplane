import { CsrfService } from '../common/csrf/csrf.service.js';
import { ForbiddenException } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { AccountPortalController } from './account-portal.controller.js';
import { serverText } from '../theme/server-messages.js';

describe('AccountPortalController', () => {
  let controller: AccountPortalController;
  let loginService: { validateLoginSession: jest.Mock };
  let passwords: { verifyUserPassword: jest.Mock };
  let bruteForce: {
    checkLocked: jest.Mock;
    recordFailure: jest.Mock;
    resetFailures: jest.Mock;
  };
  let csrf: {
    formToken: CsrfService['formToken'];
    refreshFormToken: CsrfService['refreshFormToken'];
    isToken: (value: unknown) => boolean;
    assertValid: CsrfService['assertValid'];
    validate: jest.Mock;
    generateToken: jest.Mock;
    cookieName: jest.Mock;
  };
  let themeRender: { render: jest.Mock };
  let portal: Record<string, jest.Mock>;
  let launcher: { listApplications: jest.Mock };
  let broker: { initiateAccountLink: jest.Mock };
  let res: { redirect: jest.Mock; cookie: jest.Mock; clearCookie: jest.Mock };

  const realm = { id: 'realm-1', name: 'acme' } as Realm;
  const user = {
    id: 'user-1',
    username: 'jdoe',
    email: 'jdoe@example.com',
    emailVerified: true,
    passwordHash: 'hash',
    federationLink: null,
  };
  const req = (extra: Record<string, unknown> = {}) =>
    ({
      cookies: { IDENPLANE_SESSION: 'session-token' },
      query: {},
      headers: { 'user-agent': 'jest' },
      socket: { remoteAddress: '203.0.113.7' },
      ...extra,
    }) as never;
  const location = () => decodeURIComponent(res.redirect.mock.calls[0][0]);

  beforeEach(() => {
    loginService = { validateLoginSession: jest.fn().mockResolvedValue(user) };
    passwords = { verifyUserPassword: jest.fn().mockResolvedValue(true) };
    bruteForce = {
      checkLocked: jest.fn().mockReturnValue({ locked: false }),
      recordFailure: jest.fn().mockResolvedValue(undefined),
      resetFailures: jest.fn().mockResolvedValue(undefined),
    };
    csrf = {
      formToken: CsrfService.prototype.formToken,
      refreshFormToken: CsrfService.prototype.refreshFormToken,
      isToken: () => false,
      assertValid: CsrfService.prototype.assertValid,
      validate: jest.fn().mockReturnValue(true),
      generateToken: jest.fn().mockReturnValue('csrf-token'),
      cookieName: jest.fn().mockReturnValue('IDENPLANE_CSRF'),
    };
    themeRender = { render: jest.fn() };
    portal = {
      listSessions: jest.fn().mockResolvedValue([]),
      signOutSession: jest.fn().mockResolvedValue('signed_out'),
      signOutOtherSessions: jest.fn().mockResolvedValue(undefined),
      listApplications: jest.fn().mockResolvedValue([]),
      revokeApplication: jest.fn().mockResolvedValue('Billing'),
      pendingEmailChange: jest.fn().mockResolvedValue(null),
      emailChangeBlocked: jest.fn().mockReturnValue(null),
      directoryManaged: jest.fn().mockResolvedValue(false),
      verifyDirectoryPassword: jest.fn().mockResolvedValue(false),
      checkNewEmail: jest.fn((_r, _u, email: string) => ({ email })),
      requestEmailChange: jest.fn().mockResolvedValue({ ok: true }),
      confirmEmailChange: jest.fn(),
      listLinkedAccounts: jest.fn().mockResolvedValue([]),
      listLinkableProviders: jest
        .fn()
        .mockResolvedValue([{ alias: 'github', name: 'GitHub' }]),
      unlinkAccount: jest
        .fn()
        .mockResolvedValue({ ok: true, provider: 'Google' }),
    };
    res = { redirect: jest.fn(), cookie: jest.fn(), clearCookie: jest.fn() };
    const crypto = {
      sha256: jest.fn((v: string) => `sha(${v})`),
    };
    launcher = { listApplications: jest.fn().mockResolvedValue([]) };
    broker = {
      initiateAccountLink: jest
        .fn()
        .mockResolvedValue('https://github.example.com/authorize?state=s'),
    };
    controller = new AccountPortalController(
      loginService as never,
      crypto as never,
      passwords as never,
      bruteForce as never,
      csrf as never,
      themeRender as never,
      portal as never,
      launcher as never,
      broker as never,
    );
  });

  describe('without a session', () => {
    beforeEach(() => loginService.validateLoginSession.mockResolvedValue(null));

    it.each([
      'showSessions',
      'showApplications',
      'showEmail',
      'showLinkedAccounts',
      'showMyApplications',
    ] as const)('%s sends the browser to sign in', async (page) => {
      await controller[page](realm, req({ cookies: {} }), res as never);
      expect(res.redirect).toHaveBeenCalledWith('/realms/acme/login');
      expect(themeRender.render).not.toHaveBeenCalled();
    });

    it('changes nothing', async () => {
      await controller.signOutOtherSessions(
        realm,
        { _csrf: 'csrf-token' },
        req(),
        res as never,
      );
      await controller.revokeApplication(
        realm,
        { _csrf: 'csrf-token', clientId: 'uuid-1' },
        req(),
        res as never,
      );
      expect(portal.signOutOtherSessions).not.toHaveBeenCalled();
      expect(portal.revokeApplication).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['signOutSession', { sessionId: 's1', type: 'sso' }],
    ['signOutOtherSessions', {}],
    ['revokeApplication', { clientId: 'uuid-1' }],
    ['requestEmailChange', { email: 'new@example.com' }],
    ['unlinkAccount', { linkId: 'link-1' }],
  ] as const)('%s needs the CSRF token', async (action, body) => {
    csrf.validate.mockReturnValue(false);
    await expect(
      controller[action](realm, body, req(), res as never),
    ).rejects.toThrow(ForbiddenException);
    expect(loginService.validateLoginSession).not.toHaveBeenCalled();
  });

  // ─── Sessions ─────────────────────────────────────────────

  it('renders the sessions, marking this browser and dating each', async () => {
    portal.listSessions.mockResolvedValue([
      {
        id: 'sso-1',
        type: 'sso',
        current: true,
        browser: 'Firefox',
        os: 'Linux',
        ipAddress: '203.0.113.7',
        location: 'Cairo, Egypt',
        clientName: null,
        offline: false,
        createdAt: new Date('2026-12-01T08:05:00Z'),
        lastActiveAt: new Date('2026-12-01T09:10:00Z'),
      },
    ]);

    await controller.showSessions(realm, req(), res as never);

    expect(portal.listSessions).toHaveBeenCalledWith(
      realm,
      'user-1',
      'sha(session-token)',
    );
    const [, , type, template, data] = themeRender.render.mock.calls[0];
    expect([type, template]).toEqual(['account', 'sessions']);
    expect(data).toMatchObject({
      pageTitle: serverText('pageTitleSessions'),
      hasOtherSessions: false,
      csrfToken: 'csrf-token',
      sessions: [
        {
          id: 'sso-1',
          current: true,
          browser: 'Firefox',
          location: 'Cairo, Egypt',
          clientName: '',
          ipAddress: '203.0.113.7',
          privateNetwork: false,
          createdAt: '2026-12-01 08:05 UTC',
          lastActiveAt: '2026-12-01 09:10 UTC',
        },
      ],
    });
  });

  it('does not disclose a private address', async () => {
    const at = new Date('2026-12-01T08:05:00Z');
    portal.listSessions.mockResolvedValue(
      ['127.0.0.1', null].map((ipAddress, i) => ({
        id: `s${i}`,
        type: 'sso',
        current: false,
        browser: null,
        os: null,
        ipAddress,
        location: null,
        clientName: null,
        offline: false,
        createdAt: at,
        lastActiveAt: at,
      })),
    );

    await controller.showSessions(realm, req(), res as never);

    const { sessions } = themeRender.render.mock.calls[0][4] as {
      sessions: Array<{ ipAddress: string; privateNetwork: boolean }>;
    };
    expect(sessions.map((s) => [s.ipAddress, s.privateNetwork])).toEqual([
      ['', true],
      ['', false],
    ]);
  });

  it('signs out one session', async () => {
    await controller.signOutSession(
      realm,
      { _csrf: 'x', sessionId: 's1', type: 'oauth' },
      req(),
      res as never,
    );
    expect(portal.signOutSession).toHaveBeenCalledWith(
      realm,
      'user-1',
      's1',
      'oauth',
      'sha(session-token)',
      { ipAddress: '203.0.113.7', userAgent: 'jest' },
    );
    expect(location()).toBe(
      `/realms/acme/account/sessions?success=${serverText('msgSessionSignedOut')}`,
    );
  });

  it("signs this browser out when it was this browser's session", async () => {
    portal.signOutSession.mockResolvedValue('current');
    await controller.signOutSession(
      realm,
      { _csrf: 'x', sessionId: 's1', type: 'sso' },
      req(),
      res as never,
    );
    expect(res.clearCookie).toHaveBeenCalledWith(
      'IDENPLANE_SESSION',
      expect.objectContaining({ path: '/realms/acme' }),
    );
    expect(location()).toBe('/realms/acme/login?signedOut=1');
  });

  it("says so for a session that is not the user's", async () => {
    portal.signOutSession.mockResolvedValue('not_found');
    await controller.signOutSession(
      realm,
      { _csrf: 'x', sessionId: 'bob', type: 'sso' },
      req(),
      res as never,
    );
    expect(location()).toBe(
      `/realms/acme/account/sessions?error=${serverText('msgSessionNotFound')}`,
    );
  });

  it('signs out every other session', async () => {
    await controller.signOutOtherSessions(
      realm,
      { _csrf: 'x' },
      req(),
      res as never,
    );
    expect(portal.signOutOtherSessions).toHaveBeenCalledWith(
      realm,
      'user-1',
      'sha(session-token)',
      expect.any(Object),
    );
    expect(location()).toContain(serverText('msgOtherSessionsSignedOut'));
  });

  // ─── Applications ─────────────────────────────────────────

  it('renders the applications', async () => {
    portal.listApplications.mockResolvedValue([
      {
        id: 'uuid-1',
        name: 'Billing',
        description: null,
        scopes: ['openid', 'email'],
        grantedAt: new Date('2026-11-30T12:00:00Z'),
      },
    ]);
    await controller.showApplications(realm, req(), res as never);
    expect(themeRender.render.mock.calls[0][4]).toMatchObject({
      applications: [
        {
          id: 'uuid-1',
          name: 'Billing',
          description: '',
          scopeList: 'openid, email',
          grantedAt: '2026-11-30 12:00 UTC',
        },
      ],
    });
  });

  it('revokes an application', async () => {
    await controller.revokeApplication(
      realm,
      { _csrf: 'x', clientId: 'uuid-1' },
      req(),
      res as never,
    );
    expect(portal.revokeApplication).toHaveBeenCalledWith(
      realm,
      'user-1',
      'uuid-1',
      expect.any(Object),
      undefined,
    );
    expect(location()).toBe(
      `/realms/acme/account/applications?success=${serverText('msgApplicationRevoked', 'Billing')}`,
    );
  });

  it('says so for an application the user has not granted', async () => {
    portal.revokeApplication.mockResolvedValue(null);
    await controller.revokeApplication(
      realm,
      { _csrf: 'x', clientId: 'uuid-9' },
      req(),
      res as never,
    );
    expect(location()).toContain(
      `error=${serverText('msgApplicationNotFound')}`,
    );
  });

  // ─── Email address ────────────────────────────────────────

  describe('email', () => {
    const post = (body: Record<string, string>) =>
      controller.requestEmailChange(
        realm,
        { _csrf: 'x', ...body },
        req(),
        res as never,
      );

    it('renders the form, and the request waiting for its link', async () => {
      portal.pendingEmailChange.mockResolvedValue({
        email: 'new@example.com',
        expiresAt: new Date('2026-12-01T10:30:00Z'),
      });
      await controller.showEmail(realm, req(), res as never);
      expect(themeRender.render.mock.calls[0][3]).toBe('email');
      expect(themeRender.render.mock.calls[0][4]).toMatchObject({
        email: 'jdoe@example.com',
        canChange: true,
        message: '',
        usernameIsEmail: false,
        pendingEmail: 'new@example.com',
        pendingExpiresAt: '2026-12-01 10:30 UTC',
      });
    });

    it('explains instead of showing the form when it cannot be changed', async () => {
      portal.emailChangeBlocked.mockReturnValue(
        serverText('msgEmailChangeFederated'),
      );
      await controller.showEmail(realm, req(), res as never);
      expect(themeRender.render.mock.calls[0][4]).toMatchObject({
        canChange: false,
        message: serverText('msgEmailChangeFederated'),
      });
    });

    it('sends the link once the password is right', async () => {
      await post({ email: 'new@example.com', currentPassword: 'pw' });
      expect(passwords.verifyUserPassword).toHaveBeenCalledWith(user, 'pw');
      expect(bruteForce.resetFailures).toHaveBeenCalledWith(
        'realm-1',
        'user-1',
      );
      expect(portal.requestEmailChange).toHaveBeenCalledWith(
        realm,
        user,
        'new@example.com',
        expect.any(Object),
      );
      expect(location()).toBe(
        `/realms/acme/account/email?success=${serverText('msgEmailChangeSent', 'new@example.com')}`,
      );
    });

    it('checks the directory password of a user of a WRITABLE LDAP provider', async () => {
      const ldapUser = {
        ...user,
        passwordHash: null,
        federationLink: 'ldap-1',
      };
      loginService.validateLoginSession.mockResolvedValue(ldapUser);
      portal.directoryManaged.mockResolvedValue(true);
      portal.verifyDirectoryPassword.mockResolvedValueOnce(false);
      await post({ email: 'new@example.com', currentPassword: 'nope' });
      expect(bruteForce.recordFailure).toHaveBeenCalled();
      expect(portal.requestEmailChange).not.toHaveBeenCalled();

      portal.verifyDirectoryPassword.mockResolvedValueOnce(true);
      await post({ email: 'new@example.com', currentPassword: 'ldap-pw' });
      expect(portal.verifyDirectoryPassword).toHaveBeenLastCalledWith(
        ldapUser,
        'ldap-pw',
      );
      expect(passwords.verifyUserPassword).not.toHaveBeenCalled();
      expect(portal.requestEmailChange).toHaveBeenCalledWith(
        realm,
        ldapUser,
        'new@example.com',
        expect.any(Object),
      );
    });

    it('counts a wrong password like a failed sign-in', async () => {
      passwords.verifyUserPassword.mockResolvedValue(false);
      await post({ email: 'new@example.com', currentPassword: 'nope' });
      expect(bruteForce.recordFailure).toHaveBeenCalledWith(
        realm,
        'user-1',
        expect.any(String),
      );
      expect(portal.requestEmailChange).not.toHaveBeenCalled();
      expect(location()).toContain(
        `error=${serverText('msgPasswordIncorrect')}`,
      );
    });

    it('does not check the password while the account is locked', async () => {
      bruteForce.checkLocked.mockReturnValue({ locked: true });
      await post({ email: 'new@example.com', currentPassword: 'pw' });
      expect(passwords.verifyUserPassword).not.toHaveBeenCalled();
      expect(location()).toContain(serverText('msgAccountLockedAttempts'));
    });

    it('refuses a blocked user and a bad address before the password', async () => {
      portal.emailChangeBlocked.mockReturnValueOnce(
        serverText('msgEmailChangeAdminOnly'),
      );
      await post({ email: 'new@example.com', currentPassword: 'pw' });
      expect(location()).toContain(serverText('msgEmailChangeAdminOnly'));

      res.redirect.mockClear();
      portal.checkNewEmail.mockReturnValueOnce({
        error: serverText('msgEmailChangeInvalid'),
      });
      await post({ email: 'nope', currentPassword: 'pw' });
      expect(location()).toContain(serverText('msgEmailChangeInvalid'));
      expect(passwords.verifyUserPassword).not.toHaveBeenCalled();
      expect(portal.requestEmailChange).not.toHaveBeenCalled();
    });

    it('shows why the link could not be sent', async () => {
      portal.requestEmailChange.mockResolvedValue({
        ok: false,
        error: serverText('msgEmailChangeUnavailable'),
      });
      await post({ email: 'new@example.com', currentPassword: 'pw' });
      expect(location()).toContain(
        `error=${serverText('msgEmailChangeUnavailable')}`,
      );
    });

    it('confirms in the browser signed in as the user', async () => {
      portal.confirmEmailChange.mockResolvedValue({
        ok: true,
        userId: 'user-1',
        email: 'new@example.com',
      });
      await controller.confirmEmailChange(realm, 'tok', req(), res as never);
      expect(portal.confirmEmailChange).toHaveBeenCalledWith(
        realm,
        'tok',
        expect.any(Object),
      );
      expect(location()).toBe(
        `/realms/acme/account/email?success=${serverText('msgEmailChanged', 'new@example.com')}`,
      );
    });

    it('confirms in another browser too, and says so on the sign-in page', async () => {
      loginService.validateLoginSession.mockResolvedValue(null);
      portal.confirmEmailChange.mockResolvedValue({
        ok: true,
        userId: 'user-1',
        email: 'new@example.com',
      });
      await controller.confirmEmailChange(
        realm,
        'tok',
        req({ cookies: {} }),
        res as never,
      );
      expect(location()).toBe(
        `/realms/acme/login?info=${serverText('msgEmailChanged', 'new@example.com')}`,
      );
    });

    it('does not tell another signed-in user about the change', async () => {
      loginService.validateLoginSession.mockResolvedValue({
        ...user,
        id: 'user-2',
      });
      portal.confirmEmailChange.mockResolvedValue({
        ok: true,
        userId: 'user-1',
        email: 'new@example.com',
      });
      await controller.confirmEmailChange(realm, 'tok', req(), res as never);
      expect(location()).toMatch(/^\/realms\/acme\/login\?info=/);
    });

    it('shows an invalid link as an error', async () => {
      loginService.validateLoginSession.mockResolvedValue(null);
      portal.confirmEmailChange.mockResolvedValue({
        ok: false,
        error: serverText('msgEmailChangeLinkInvalid'),
      });
      await controller.confirmEmailChange(
        realm,
        undefined,
        req({ cookies: {} }),
        res as never,
      );
      expect(location()).toBe(
        `/realms/acme/login?error=${serverText('msgEmailChangeLinkInvalid')}`,
      );
    });
  });

  // ─── Linked accounts ──────────────────────────────────────

  describe('linked accounts', () => {
    it('renders the links, asking for the password where there is one', async () => {
      portal.listLinkedAccounts.mockResolvedValue([
        {
          id: 'link-1',
          provider: 'Google',
          externalUsername: null,
          linkedAt: new Date('2026-01-01T00:00:00Z'),
          canUnlink: true,
        },
      ]);
      await controller.showLinkedAccounts(realm, req(), res as never);
      expect(themeRender.render.mock.calls[0][4]).toMatchObject({
        requirePassword: true,
        links: [
          {
            id: 'link-1',
            provider: 'Google',
            externalUsername: '',
            linkedAt: '2026-01-01 00:00 UTC',
            canUnlink: true,
          },
        ],
      });
    });

    it('needs the password of a user who has one', async () => {
      passwords.verifyUserPassword.mockResolvedValue(false);
      await controller.unlinkAccount(
        realm,
        { _csrf: 'x', linkId: 'link-1', currentPassword: 'nope' },
        req(),
        res as never,
      );
      expect(portal.unlinkAccount).not.toHaveBeenCalled();
      expect(location()).toContain(serverText('msgPasswordIncorrect'));
    });

    it('unlinks', async () => {
      await controller.unlinkAccount(
        realm,
        { _csrf: 'x', linkId: 'link-1', currentPassword: 'pw' },
        req(),
        res as never,
      );
      expect(portal.unlinkAccount).toHaveBeenCalledWith(
        realm,
        user,
        'link-1',
        expect.any(Object),
      );
      expect(location()).toBe(
        `/realms/acme/account/linked-accounts?success=${serverText('msgAccountUnlinked', 'Google')}`,
      );
    });

    it('unlinks for a passwordless user without a password, and refuses the last way in', async () => {
      loginService.validateLoginSession.mockResolvedValue({
        ...user,
        passwordHash: null,
      });
      portal.unlinkAccount.mockResolvedValue({ ok: false, reason: 'last' });
      await controller.unlinkAccount(
        realm,
        { _csrf: 'x', linkId: 'link-1' },
        req(),
        res as never,
      );
      expect(passwords.verifyUserPassword).not.toHaveBeenCalled();
      expect(location()).toContain(serverText('msgCannotUnlinkLast'));
    });
  });

  // ─── My applications ──────────────────────────────────────

  describe('my applications', () => {
    it('renders the applications the user may open, as links', async () => {
      launcher.listApplications.mockResolvedValue([
        {
          name: 'Grafana',
          description: null,
          url: 'https://grafana.example.com/',
          kind: 'proxy',
        },
      ]);
      await controller.showMyApplications(realm, req(), res as never);
      expect(launcher.listApplications).toHaveBeenCalledWith(realm, user);
      const [, , type, template, data] = themeRender.render.mock.calls[0];
      expect([type, template]).toEqual(['account', 'my-applications']);
      expect(data).toMatchObject({
        pageTitle: serverText('pageTitleMyApplications'),
        applications: [
          {
            name: 'Grafana',
            description: '',
            url: 'https://grafana.example.com/',
          },
        ],
      });
    });
  });

  // ─── Linking an account ───────────────────────────────────

  describe('linking an account', () => {
    it('offers the providers the user can link', async () => {
      await controller.showLinkedAccounts(realm, req(), res as never);
      expect(themeRender.render.mock.calls[0][4]).toMatchObject({
        providers: [{ alias: 'github', name: 'GitHub' }],
      });
    });

    it('refuses without the CSRF token', async () => {
      csrf.validate.mockReturnValue(false);
      await expect(
        controller.linkAccount(
          realm,
          { alias: 'github', currentPassword: 'pw' },
          req(),
          res as never,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(broker.initiateAccountLink).not.toHaveBeenCalled();
    });

    it('sends the browser to sign in without a session', async () => {
      loginService.validateLoginSession.mockResolvedValue(null);
      await controller.linkAccount(
        realm,
        { _csrf: 'x', alias: 'github', currentPassword: 'pw' },
        req({ cookies: {} }),
        res as never,
      );
      expect(res.redirect).toHaveBeenCalledWith('/realms/acme/login');
      expect(broker.initiateAccountLink).not.toHaveBeenCalled();
    });

    it('refuses a provider the user cannot link', async () => {
      await controller.linkAccount(
        realm,
        { _csrf: 'x', alias: 'okta', currentPassword: 'pw' },
        req(),
        res as never,
      );
      expect(broker.initiateAccountLink).not.toHaveBeenCalled();
      expect(location()).toContain(
        serverText('msgIdentityProviderUnavailable'),
      );
    });

    it('needs the password of a user who has one', async () => {
      passwords.verifyUserPassword.mockResolvedValue(false);
      await controller.linkAccount(
        realm,
        { _csrf: 'x', alias: 'github', currentPassword: 'nope' },
        req(),
        res as never,
      );
      expect(broker.initiateAccountLink).not.toHaveBeenCalled();
      expect(bruteForce.recordFailure).toHaveBeenCalled();
      expect(location()).toContain(serverText('msgPasswordIncorrect'));
    });

    it('binds the link to this browser and session, then goes to the provider', async () => {
      await controller.linkAccount(
        realm,
        { _csrf: 'x', alias: 'github', currentPassword: 'pw' },
        req(),
        res as never,
      );
      expect(broker.initiateAccountLink).toHaveBeenCalledWith(realm, 'github', {
        userId: 'user-1',
        session: 'sha(session-token)',
        nonce: expect.any(String),
      });
      const [, binding] = res.cookie.mock.calls[0];
      expect(broker.initiateAccountLink.mock.calls[0][2].nonce).toBe(
        `sha(${binding})`,
      );
      expect(res.cookie).toHaveBeenCalledWith(
        'IDENPLANE_IDP_LINK',
        binding,
        expect.objectContaining({
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: '/realms/acme/broker/github',
        }),
      );
      expect(res.redirect).toHaveBeenCalledWith(
        'https://github.example.com/authorize?state=s',
      );
    });

    it('starts without a password for a passwordless user', async () => {
      loginService.validateLoginSession.mockResolvedValue({
        ...user,
        passwordHash: null,
      });
      await controller.linkAccount(
        realm,
        { _csrf: 'x', alias: 'github' },
        req(),
        res as never,
      );
      expect(passwords.verifyUserPassword).not.toHaveBeenCalled();
      expect(broker.initiateAccountLink).toHaveBeenCalled();
    });

    it('says so when the provider cannot start', async () => {
      broker.initiateAccountLink.mockRejectedValue(new Error('disabled'));
      await controller.linkAccount(
        realm,
        { _csrf: 'x', alias: 'github', currentPassword: 'pw' },
        req(),
        res as never,
      );
      expect(res.cookie).not.toHaveBeenCalledWith(
        'IDENPLANE_IDP_LINK',
        expect.anything(),
        expect.anything(),
      );
      expect(location()).toContain(
        serverText('msgIdentityProviderUnavailable'),
      );
    });
  });
});
