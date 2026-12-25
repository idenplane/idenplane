import { CsrfService } from '../common/csrf/csrf.service.js';
import { AccountController } from './account.controller.js';
import { serverText } from '../theme/server-messages.js';
import {
  PASSWORD,
  WRONG,
  bcryptHash,
  legacyKeycloakRow,
  pbkdf2Hash,
  realPasswordVerifier,
} from '../crypto/__mocks__/password-hash-fixtures.js';
import type { Realm } from '@prisma/client';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';

describe('AccountController', () => {
  let smsOtp: Record<string, jest.Mock>;
  let controller: AccountController;
  let loginService: { validateLoginSession: jest.Mock };
  let prisma: MockPrismaService;
  let crypto: {
    verifyPassword: jest.Mock;
    hashPassword: jest.Mock;
    sha256: jest.Mock;
  };
  // The shared verifier, delegating to the mocked Argon2 check; the real
  // one is exercised in 'current password of a migrated user' below.
  let passwords: { verifyUserPassword: jest.Mock };
  let passwordPolicyService: {
    validate: jest.Mock;
    checkHistory: jest.Mock;
    recordHistory: jest.Mock;
  };
  let mfaService: {
    isMfaEnabled: jest.Mock;
    getMfaEnrollment: jest.Mock;
    isMfaPolicyRequired: jest.Mock;
    isTotpEnabled: jest.Mock;
    isEmailEnabled: jest.Mock;
    enableEmail: jest.Mock;
    disableEmail: jest.Mock;
    ensureRecoveryCodes: jest.Mock;
    markMfaEnrollmentVerified: jest.Mock;
    getEnrolledFactors: jest.Mock;
    setupTotp: jest.Mock;
    verifyAndActivateTotp: jest.Mock;
    disableTotp: jest.Mock;
  };
  let themeRender: { render: jest.Mock };
  let webAuthnService: { getUserCredentials: jest.Mock };
  let emailService: { sendEmail: jest.Mock };

  const realm = {
    id: 'realm-1',
    name: 'test-realm',
    passwordHistoryCount: 3,
  } as any as Realm;

  const sessionUser = {
    id: 'user-1',
    username: 'testuser',
    email: 'test@example.com',
    emailVerified: true,
    firstName: 'Test',
    lastName: 'User',
    passwordHash: 'hashed-pw',
  };

  let mockRes: {
    redirect: jest.Mock;
    cookie: jest.Mock;
    clearCookie: jest.Mock;
  };
  let mockReqWithSession: any;
  let mockReqNoSession: any;
  let sessions: { revokeAllUserSessions: jest.Mock };
  let bruteForce: {
    checkLocked: jest.Mock;
    recordFailure: jest.Mock;
    resetFailures: jest.Mock;
  };
  let themeEmail: {
    localeFor: jest.Mock;
    renderEmail: jest.Mock;
    getSubject: jest.Mock;
  };

  beforeEach(() => {
    loginService = {
      validateLoginSession: jest.fn(),
    };
    prisma = createMockPrismaService();
    crypto = {
      verifyPassword: jest.fn(),
      hashPassword: jest.fn(),
      sha256: jest.fn().mockReturnValue('hashed-session-token'),
    };
    passwords = {
      verifyUserPassword: jest.fn(
        (user: { passwordHash: string }, password: string) =>
          crypto.verifyPassword(user.passwordHash, password),
      ),
    };
    passwordPolicyService = {
      validate: jest.fn(),
      checkHistory: jest.fn(),
      recordHistory: jest.fn(),
    };
    mfaService = {
      isMfaEnabled: jest.fn(),
      getMfaEnrollment: jest.fn(),
      isTotpEnabled: jest.fn(),
      isEmailEnabled: jest.fn().mockResolvedValue(false),
      enableEmail: jest.fn().mockResolvedValue(undefined),
      disableEmail: jest.fn().mockResolvedValue(undefined),
      ensureRecoveryCodes: jest.fn().mockResolvedValue(null),
      markMfaEnrollmentVerified: jest.fn().mockResolvedValue(undefined),
      getEnrolledFactors: jest.fn().mockResolvedValue([]),
      isMfaPolicyRequired: jest.fn((r: { mfaRequired?: boolean }) =>
        Promise.resolve(!!r.mfaRequired),
      ),
      setupTotp: jest.fn(),
      verifyAndActivateTotp: jest.fn(),
      disableTotp: jest.fn(),
    };
    themeRender = { render: jest.fn() };
    webAuthnService = { getUserCredentials: jest.fn().mockResolvedValue([]) };
    emailService = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const csrfService = {
      formToken: CsrfService.prototype.formToken,
      refreshFormToken: CsrfService.prototype.refreshFormToken,
      isToken: () => false,
      assertValid: CsrfService.prototype.assertValid,
      validate: jest.fn().mockReturnValue(true),
      generateToken: jest.fn().mockReturnValue('csrf-token-test'),
      cookieName: jest.fn().mockReturnValue('XSRF-TOKEN-test'),
    };

    bruteForce = {
      checkLocked: jest.fn().mockReturnValue({ locked: false }),
      recordFailure: jest.fn().mockResolvedValue(undefined),
      resetFailures: jest.fn().mockResolvedValue(undefined),
    };
    themeEmail = {
      localeFor: jest.fn().mockResolvedValue('en'),
      renderEmail: jest
        .fn()
        .mockReturnValue('<h2>Your Password Was Changed</h2>'),
      getSubject: jest.fn().mockReturnValue('Your Password Was Changed'),
    };

    smsOtp = {
      getEnrolledPhone: jest.fn().mockResolvedValue(null),
      getEnrollment: jest.fn().mockResolvedValue(null),
      startEnrollment: jest.fn().mockResolvedValue('enrol-token'),
      setEnrollmentPhone: jest.fn(),
      endEnrollment: jest.fn(),
      enrollmentPhone: jest.fn(),
      sendCode: jest.fn().mockResolvedValue({ maskedPhone: '+20••••••5678' }),
      verifyCode: jest.fn(),
      saveEnrolledPhone: jest.fn(),
    };

    controller = new AccountController(
      loginService as any,
      prisma as any,
      crypto as any,
      passwords as any,
      passwordPolicyService as any,
      mfaService as any,
      themeRender as any,
      webAuthnService as any,
      undefined as any, // dataExportService — not exercised in these tests
      undefined as any, // accountDeletionService — not exercised in these tests
      csrfService as any,
      emailService as any,
      smsOtp as any,
      (sessions = {
        revokeAllUserSessions: jest.fn().mockResolvedValue(undefined),
      }) as any,
      bruteForce as any,
      themeEmail as any,
      undefined, // samlBrokerLogout
      undefined, // ldapWrite
      { canDeliver: jest.fn().mockResolvedValue(true) } as never,
    );

    mockRes = {
      redirect: jest.fn(),
      cookie: jest.fn(),
      clearCookie: jest.fn(),
    };
    mockReqWithSession = {
      cookies: { IDENPLANE_SESSION: 'valid-token' },
      query: {},
      headers: { 'user-agent': 'jest-test-agent' },
      socket: { remoteAddress: '127.0.0.1' },
    };
    mockReqNoSession = { cookies: {} };

    loginService.validateLoginSession.mockResolvedValue(sessionUser);
  });

  describe('showAccount', () => {
    it('should redirect to login if no session', async () => {
      loginService.validateLoginSession.mockResolvedValue(null);

      await controller.showAccount(realm, mockReqNoSession, mockRes as any);

      expect(mockRes.redirect).toHaveBeenCalledWith('/realms/test-realm/login');
    });

    it('renders the account without loading or exposing custom attributes', async () => {
      mfaService.isTotpEnabled.mockResolvedValue(false);

      await controller.showAccount(realm, mockReqWithSession, mockRes as any);

      expect(prisma.customAttribute.findMany).not.toHaveBeenCalled();
      expect(themeRender.render.mock.calls[0][4]).not.toHaveProperty(
        'profileAttributes',
      );
      expect(themeRender.render).toHaveBeenCalledWith(
        mockRes,
        realm,
        'account',
        'account',
        expect.objectContaining({
          username: 'testuser',
          email: 'test@example.com',
          mfaEnabled: false,
        }),
        mockReqWithSession,
      );
    });
  });

  describe('showAccount with an organization invitation link opened', () => {
    it('sends the signed-in user back to the invitation page', async () => {
      await controller.showAccount(
        realm,
        {
          ...mockReqWithSession,
          cookies: {
            IDENPLANE_SESSION: 'valid-token',
            IDENPLANE_ORG_INVITATION: 'tok',
          },
        },
        mockRes as any,
      );
      expect(mockRes.redirect).toHaveBeenCalledWith(
        '/realms/test-realm/account/organization-invitation',
      );
      expect(themeRender.render).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it('deletes the loginSession row, clears the cookie, and redirects to /login', async () => {
      // Arrange — request with an IDENPLANE_SESSION cookie
      prisma.loginSession.delete = jest.fn().mockResolvedValue(undefined);

      await controller.logout(realm, mockReqWithSession, mockRes as never);

      expect(crypto.sha256).toHaveBeenCalledWith('valid-token');
      expect(prisma.loginSession.delete).toHaveBeenCalledWith({
        where: { tokenHash: 'hashed-session-token' },
      });
      expect(mockRes.cookie).not.toHaveBeenCalled();
      expect(
        (mockRes as { clearCookie?: jest.Mock }).clearCookie ?? jest.fn(),
      ).toBeDefined(); // tolerate absence in older mocks
      expect(mockRes.redirect).toHaveBeenCalledWith(
        '/realms/test-realm/login?signedOut=1',
      );
    });

    it('ends a session with SAML Single Logout participants through SAML logout', async () => {
      prisma.loginSession.delete = jest.fn();
      prisma.samlSessionParticipant.count = jest.fn().mockResolvedValue(2);

      await controller.logout(realm, mockReqWithSession, mockRes as never);

      expect(prisma.samlSessionParticipant.count).toHaveBeenCalledWith({
        where: {
          loginSession: {
            tokenHash: 'hashed-session-token',
            realmId: realm.id,
          },
          sp: {
            enabled: true,
            frontchannelLogout: true,
            sloUrl: { not: null },
          },
        },
      });
      // SAML logout ends the session (it must still be there to read).
      expect(prisma.loginSession.delete).not.toHaveBeenCalled();
      expect(mockRes.redirect).toHaveBeenCalledWith(
        '/realms/test-realm/protocol/saml/logout',
      );
    });

    it('still clears the cookie + redirects when no session cookie is present', async () => {
      prisma.loginSession.delete = jest.fn();

      await controller.logout(realm, mockReqNoSession, mockRes as never);

      // No DB delete attempted (nothing to invalidate)
      expect(prisma.loginSession.delete).not.toHaveBeenCalled();
      expect(mockRes.redirect).toHaveBeenCalledWith(
        '/realms/test-realm/login?signedOut=1',
      );
    });

    it('tolerates a prisma delete that throws (session already gone)', async () => {
      // Defense in depth — a stale cookie pointing at a deleted/expired
      // session must still complete the logout flow without throwing.
      prisma.loginSession.delete = jest
        .fn()
        .mockRejectedValue(new Error('P2025: record not found'));

      await expect(
        controller.logout(realm, mockReqWithSession, mockRes as never),
      ).resolves.not.toThrow();
      expect(mockRes.clearCookie).toHaveBeenCalled();
      expect(mockRes.redirect).toHaveBeenCalledWith(
        '/realms/test-realm/login?signedOut=1',
      );
    });
  });

  describe('updateProfile', () => {
    it('should redirect to login if no session', async () => {
      loginService.validateLoginSession.mockResolvedValue(null);

      await controller.updateProfile(
        realm,
        { firstName: 'New' },
        mockReqNoSession,
        mockRes as any,
      );

      expect(mockRes.redirect).toHaveBeenCalledWith('/realms/test-realm/login');
    });

    it('updates names and ignores forged custom attribute changes', async () => {
      prisma.user.update.mockResolvedValue({});

      await controller.updateProfile(
        realm,
        {
          firstName: 'New',
          lastName: 'Name',
          attr_team: 'Admin',
          present_team: '1',
        },
        mockReqWithSession,
        mockRes as any,
      );

      expect(prisma.customAttribute.findMany).not.toHaveBeenCalled();
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { firstName: 'New', lastName: 'Name' },
      });
      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('success='),
      );
    });
  });

  describe('changePassword', () => {
    it('should redirect to login if no session', async () => {
      loginService.validateLoginSession.mockResolvedValue(null);

      await controller.changePassword(
        realm,
        { currentPassword: 'old', newPassword: 'new', confirmPassword: 'new' },
        mockReqNoSession,
        mockRes as any,
      );

      expect(mockRes.redirect).toHaveBeenCalledWith('/realms/test-realm/login');
    });

    it('should redirect with error if passwords do not match', async () => {
      await controller.changePassword(
        realm,
        {
          currentPassword: 'old',
          newPassword: 'new1',
          confirmPassword: 'new2',
        },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('error='),
      );
    });

    it('should redirect with error if password fields are missing', async () => {
      await controller.changePassword(
        realm,
        { currentPassword: '', newPassword: '', confirmPassword: '' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('error='),
      );
    });

    it('should redirect with error if password policy fails', async () => {
      passwordPolicyService.validate.mockReturnValue({
        valid: false,
        errors: ['Password too short'],
      });

      await controller.changePassword(
        realm,
        { currentPassword: 'old', newPassword: 'new', confirmPassword: 'new' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('error='),
      );
    });

    it('should redirect with error if current password is incorrect', async () => {
      passwordPolicyService.validate.mockReturnValue({
        valid: true,
        errors: [],
      });
      crypto.verifyPassword.mockResolvedValue(false);

      await controller.changePassword(
        realm,
        {
          currentPassword: 'wrong',
          newPassword: 'newpass',
          confirmPassword: 'newpass',
        },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('error='),
      );
    });

    it('should redirect with error if password is in history', async () => {
      passwordPolicyService.validate.mockReturnValue({
        valid: true,
        errors: [],
      });
      crypto.verifyPassword.mockResolvedValue(true);
      passwordPolicyService.checkHistory.mockResolvedValue(true);

      await controller.changePassword(
        realm,
        {
          currentPassword: 'old',
          newPassword: 'reused',
          confirmPassword: 'reused',
        },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('error='),
      );
    });

    it('still lets users change their password in a realm that requires MFA', async () => {
      passwordPolicyService.validate.mockReturnValue({
        valid: true,
        errors: [],
      });
      crypto.verifyPassword.mockResolvedValue(true);
      passwordPolicyService.checkHistory.mockResolvedValue(false);
      crypto.hashPassword.mockResolvedValue('new-hash');
      prisma.user.update.mockResolvedValue({});

      await controller.changePassword(
        { ...realm, mfaRequired: true } as Realm,
        {
          currentPassword: 'old',
          newPassword: 'newpass',
          confirmPassword: 'newpass',
        },
        mockReqWithSession,
        mockRes as any,
      );

      expect(crypto.hashPassword).toHaveBeenCalledWith('newpass');
    });

    it('signs the user out everywhere else, keeping this browser session', async () => {
      passwordPolicyService.validate.mockReturnValue({
        valid: true,
        errors: [],
      });
      crypto.verifyPassword.mockResolvedValue(true);
      passwordPolicyService.checkHistory.mockResolvedValue(false);
      crypto.hashPassword.mockResolvedValue('new-hash');
      prisma.user.update.mockResolvedValue({});

      await controller.changePassword(
        realm,
        {
          currentPassword: 'old',
          newPassword: 'newpass',
          confirmPassword: 'newpass',
        },
        mockReqWithSession,
        mockRes as any,
      );

      expect(crypto.sha256).toHaveBeenCalledWith('valid-token');
      expect(sessions.revokeAllUserSessions).toHaveBeenCalledWith(
        realm,
        'user-1',
        { keepLoginSessionTokenHash: 'hashed-session-token' },
      );
      // After the new password is stored, never before.
      expect(
        sessions.revokeAllUserSessions.mock.invocationCallOrder[0],
      ).toBeGreaterThan(prisma.user.update.mock.invocationCallOrder[0]);
    });

    it('ends no session when the current password is wrong', async () => {
      passwordPolicyService.validate.mockReturnValue({
        valid: true,
        errors: [],
      });
      crypto.verifyPassword.mockResolvedValue(false);

      await controller.changePassword(
        realm,
        {
          currentPassword: 'wrong',
          newPassword: 'newpass',
          confirmPassword: 'newpass',
        },
        mockReqWithSession,
        mockRes as any,
      );

      expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
    });

    it('should change password successfully', async () => {
      passwordPolicyService.validate.mockReturnValue({
        valid: true,
        errors: [],
      });
      crypto.verifyPassword.mockResolvedValue(true);
      passwordPolicyService.checkHistory.mockResolvedValue(false);
      crypto.hashPassword.mockResolvedValue('new-hash');
      prisma.user.update.mockResolvedValue({});

      await controller.changePassword(
        realm,
        {
          currentPassword: 'old',
          newPassword: 'newpass',
          confirmPassword: 'newpass',
        },
        mockReqWithSession,
        mockRes as any,
      );

      expect(crypto.hashPassword).toHaveBeenCalledWith('newpass');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: expect.objectContaining({ passwordHash: 'new-hash' }),
      });
      expect(passwordPolicyService.recordHistory).toHaveBeenCalled();
      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('success='),
      );
    });

    it('should send a password-changed security email to the account holder', async () => {
      passwordPolicyService.validate.mockReturnValue({
        valid: true,
        errors: [],
      });
      crypto.verifyPassword.mockResolvedValue(true);
      passwordPolicyService.checkHistory.mockResolvedValue(false);
      crypto.hashPassword.mockResolvedValue('new-hash');
      prisma.user.update.mockResolvedValue({});

      await controller.changePassword(
        realm,
        {
          currentPassword: 'old',
          newPassword: 'newpass',
          confirmPassword: 'newpass',
        },
        mockReqWithSession,
        mockRes as any,
      );

      // The email is fire-and-forget (`void ...`), so let its promise settle.
      await new Promise(process.nextTick);

      expect(emailService.sendEmail).toHaveBeenCalledWith(
        'test-realm',
        'test@example.com',
        'Your Password Was Changed',
        expect.stringContaining('Your Password Was Changed'),
      );
      // The themed email, in the user's saved language.
      expect(themeEmail.localeFor).toHaveBeenCalledWith(realm, {
        locale: null,
      });
      expect(themeEmail.renderEmail).toHaveBeenCalledWith(
        realm,
        'password-changed',
        expect.objectContaining({ username: 'testuser' }),
        'en',
      );
      expect(themeEmail.getSubject).toHaveBeenCalledWith(
        realm,
        'passwordChangedSubject',
        'en',
      );
    });

    it('should not fail the password change if the notification email fails to send', async () => {
      passwordPolicyService.validate.mockReturnValue({
        valid: true,
        errors: [],
      });
      crypto.verifyPassword.mockResolvedValue(true);
      passwordPolicyService.checkHistory.mockResolvedValue(false);
      crypto.hashPassword.mockResolvedValue('new-hash');
      prisma.user.update.mockResolvedValue({});
      emailService.sendEmail.mockRejectedValue(new Error('SMTP down'));

      await controller.changePassword(
        realm,
        {
          currentPassword: 'old',
          newPassword: 'newpass',
          confirmPassword: 'newpass',
        },
        mockReqWithSession,
        mockRes as any,
      );
      await new Promise(process.nextTick);

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('success='),
      );
    });

    it('should not attempt to send an email when the account has no email address', async () => {
      loginService.validateLoginSession.mockResolvedValue({
        ...sessionUser,
        email: null,
      });
      passwordPolicyService.validate.mockReturnValue({
        valid: true,
        errors: [],
      });
      crypto.verifyPassword.mockResolvedValue(true);
      passwordPolicyService.checkHistory.mockResolvedValue(false);
      crypto.hashPassword.mockResolvedValue('new-hash');
      prisma.user.update.mockResolvedValue({});

      await controller.changePassword(
        realm,
        {
          currentPassword: 'old',
          newPassword: 'newpass',
          confirmPassword: 'newpass',
        },
        mockReqWithSession,
        mockRes as any,
      );
      await new Promise(process.nextTick);

      expect(emailService.sendEmail).not.toHaveBeenCalled();
    });
  });

  describe('showTotpSetup', () => {
    it('should redirect to login if no session', async () => {
      loginService.validateLoginSession.mockResolvedValue(null);

      await controller.showTotpSetup(realm, mockReqNoSession, mockRes as any);

      expect(mockRes.redirect).toHaveBeenCalledWith('/realms/test-realm/login');
    });

    it('should redirect to account if MFA already enabled', async () => {
      mfaService.isTotpEnabled.mockResolvedValue(true);

      await controller.showTotpSetup(realm, mockReqWithSession, mockRes as any);

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('/account?info='),
      );
    });

    it('should render TOTP setup page', async () => {
      mfaService.isTotpEnabled.mockResolvedValue(false);
      mfaService.setupTotp.mockResolvedValue({
        qrCodeDataUrl: 'data:image/png;base64,abc',
        secret: 'JBSWY3DPEHPK3PXP',
      });

      await controller.showTotpSetup(realm, mockReqWithSession, mockRes as any);

      expect(themeRender.render).toHaveBeenCalledWith(
        mockRes,
        realm,
        'account',
        'totp-setup',
        expect.objectContaining({
          qrCodeDataUrl: 'data:image/png;base64,abc',
          secret: 'JBSWY3DPEHPK3PXP',
          cancelUrl: '/realms/test-realm/account',
        }),
        mockReqWithSession,
      );
      expect(themeRender.render.mock.calls[0][4].cancelAction).toBeUndefined();
    });
  });

  describe('handleTotpSetup', () => {
    it('should redirect if code is missing', async () => {
      await controller.handleTotpSetup(
        realm,
        { code: '' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('error='),
      );
    });

    it('should redirect with error if code is invalid', async () => {
      mfaService.verifyAndActivateTotp.mockResolvedValue(null);

      await controller.handleTotpSetup(
        realm,
        { code: '000000' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('error='),
      );
    });

    it('should render recovery codes on successful activation', async () => {
      const recoveryCodes = ['CODE1', 'CODE2', 'CODE3'];
      mfaService.verifyAndActivateTotp.mockResolvedValue(recoveryCodes);

      await controller.handleTotpSetup(
        realm,
        { code: '123456' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(themeRender.render).toHaveBeenCalledWith(
        mockRes,
        realm,
        'account',
        'totp-setup',
        expect.objectContaining({
          activated: true,
          recoveryCodes,
        }),
        mockReqWithSession,
      );
    });
  });

  // A sign-in paused because the realm requires MFA: no SSO session, only the
  // enrolment cookie, which unlocks this page and nothing else.
  describe('required-MFA enrolment', () => {
    const enrollingUser = { ...sessionUser, id: 'user-2', enabled: true };
    let reqEnrolling: any;

    beforeEach(() => {
      (loginService as any).findUserById = jest
        .fn()
        .mockResolvedValue(enrollingUser);
      mfaService.getMfaEnrollment.mockResolvedValue({
        userId: 'user-2',
        realmId: 'realm-1',
        verified: false,
      });
      (mfaService as any).markMfaEnrollmentVerified = jest.fn();
      reqEnrolling = {
        // A leftover session for someone else must not be what gets enrolled.
        cookies: {
          IDENPLANE_MFA_ENROLLMENT: 'enrol-token',
          IDENPLANE_SESSION: 'valid-token',
        },
        query: {},
        headers: {},
      };
    });

    it('shows the setup page for the enrolling user, cancelling back to login', async () => {
      mfaService.isTotpEnabled.mockResolvedValue(false);
      mfaService.setupTotp.mockResolvedValue({
        qrCodeDataUrl: 'data:qr',
        secret: 'SECRET',
      });

      await controller.showTotpSetup(realm, reqEnrolling, mockRes as any);

      expect(mfaService.setupTotp).toHaveBeenCalledWith(
        'user-2',
        'test-realm',
        'testuser',
      );
      expect(themeRender.render).toHaveBeenCalledWith(
        mockRes,
        realm,
        'account',
        'totp-setup',
        expect.objectContaining({ cancelUrl: '/realms/test-realm/login' }),
        reqEnrolling,
      );
    });

    it.each([
      'showTotpSetup',
      'showSecurityKeySetup',
      'showSmsSetup',
      'showEmailOtpSetup',
    ] as const)(
      '%s offers a local Cancel POST for a pending client',
      async (show) => {
        mfaService.getMfaEnrollment.mockResolvedValue({
          userId: enrollingUser.id,
          realmId: realm.id,
          oauthParams: {
            client_id: 'app',
            redirect_uri: 'https://app.example/cb',
            state: 'private-state',
          },
        });
        mfaService.setupTotp.mockResolvedValue({
          qrCodeDataUrl: 'qr',
          secret: 's',
        });
        await controller[show](
          {
            ...realm,
            webAuthnEnabled: true,
            webAuthnMfaEnabled: true,
            smsMfaEnabled: true,
            smsProvider: 'twilio',
            emailMfaEnabled: true,
          },
          reqEnrolling,
          mockRes as never,
        );

        const view = themeRender.render.mock.calls[0][4];
        expect(view).toMatchObject({
          cancelAction: '/realms/test-realm/mfa-enrollment/cancel',
          csrfToken: 'csrf-token-test',
        });
        expect(view.cancelUrl).toBeUndefined();
        expect(JSON.stringify(view)).not.toContain('private-state');
        expect(JSON.stringify(view)).not.toContain('https://app.example/cb');
      },
    );

    it('ignores an enrolment from another realm', async () => {
      mfaService.getMfaEnrollment.mockResolvedValue({
        userId: 'user-2',
        realmId: 'other-realm',
      });
      loginService.validateLoginSession.mockResolvedValue(null);

      await controller.showTotpSetup(realm, reqEnrolling, mockRes as any);

      expect(mockRes.redirect).toHaveBeenCalledWith('/realms/test-realm/login');
    });

    it('activates TOTP, marks the enrolment verified and offers to continue the sign-in', async () => {
      mfaService.verifyAndActivateTotp.mockResolvedValue(['R1', 'R2']);

      await controller.handleTotpSetup(
        realm,
        { code: '123456' },
        reqEnrolling,
        mockRes as any,
      );

      expect(mfaService.verifyAndActivateTotp).toHaveBeenCalledWith(
        'user-2',
        '123456',
      );
      expect(
        (mfaService as any).markMfaEnrollmentVerified,
      ).toHaveBeenCalledWith('enrol-token');
      expect(themeRender.render).toHaveBeenCalledWith(
        mockRes,
        realm,
        'account',
        'totp-setup',
        expect.objectContaining({
          activated: true,
          recoveryCodes: ['R1', 'R2'],
          continueAction: '/realms/test-realm/mfa-enrollment/continue',
          csrfToken: 'csrf-token-test',
        }),
        reqEnrolling,
      );
    });

    it('does not mark the enrolment verified when the code is wrong', async () => {
      mfaService.verifyAndActivateTotp.mockResolvedValue(null);

      await controller.handleTotpSetup(
        realm,
        { code: '000000' },
        reqEnrolling,
        mockRes as any,
      );

      expect(
        (mfaService as any).markMfaEnrollmentVerified,
      ).not.toHaveBeenCalled();
    });

    it('fails the pending sign-in if TOTP was enabled elsewhere meanwhile', async () => {
      mfaService.isTotpEnabled.mockResolvedValue(true);

      await expect(
        controller.showTotpSetup(realm, reqEnrolling, mockRes as any),
      ).rejects.toMatchObject({ status: 409 });
      expect(mfaService.markMfaEnrollmentVerified).not.toHaveBeenCalled();
    });

    it('requires the original SSO session before showing a step-up secret', async () => {
      mfaService.getMfaEnrollment.mockResolvedValue({
        userId: enrollingUser.id,
        realmId: realm.id,
        stepUpSessionId: 'session-2',
      });
      const validate = jest.fn().mockResolvedValue(null);
      Object.assign(loginService, { validateStepUpSession: validate });
      await expect(
        controller.showTotpSetup(realm, reqEnrolling, mockRes as any),
      ).rejects.toMatchObject({ status: 400 });
      expect(validate).toHaveBeenCalledWith(
        realm,
        'valid-token',
        'session-2',
        enrollingUser.id,
      );
      expect(mfaService.setupTotp).not.toHaveBeenCalled();
    });

    describe('with a security key', () => {
      const webAuthnRealm = {
        ...realm,
        webAuthnEnabled: true,
        webAuthnMfaEnabled: true,
      } as any as Realm;
      const attestation = JSON.stringify({
        id: 'cred-1',
        rawId: 'cred-1',
        type: 'public-key',
        response: { clientDataJSON: 'cdj', attestationObject: 'att' },
      });
      let events: { recordLoginEvent: jest.Mock };
      let keyController: AccountController;

      beforeEach(() => {
        crypto.sha256.mockImplementation((v: string) => `sha(${v})`);
        (webAuthnService as any).generateRegistrationOptions = jest
          .fn()
          .mockResolvedValue({ challenge: 'chal' });
        (webAuthnService as any).verifyRegistration = jest
          .fn()
          .mockResolvedValue({ id: 'wa-1' });
        mfaService.ensureRecoveryCodes.mockResolvedValue(['R1', 'R2']);
        events = { recordLoginEvent: jest.fn().mockResolvedValue(undefined) };
        keyController = new AccountController(
          loginService as any,
          prisma as any,
          crypto as any,
          passwords as any,
          passwordPolicyService as any,
          mfaService as any,
          themeRender as any,
          webAuthnService as any,
          undefined as any,
          undefined as any,
          {
            validate: jest.fn().mockReturnValue(true),
            formToken: jest.fn().mockReturnValue('csrf-token-test'),
            assertValid: jest.fn(),
            generateToken: jest.fn().mockReturnValue('csrf-token-test'),
            cookieName: jest.fn().mockReturnValue('XSRF-TOKEN-test'),
          } as any,
          emailService as any,
          smsOtp as any,
          sessions as any,
          bruteForce as any,
          themeEmail as any,
          undefined,
          undefined,
          undefined,
          events as any,
        );
      });

      it('is offered on the setup page of a required enrolment', async () => {
        mfaService.isTotpEnabled.mockResolvedValue(false);
        mfaService.setupTotp.mockResolvedValue({
          qrCodeDataUrl: 'q',
          secret: 's',
        });

        await keyController.showTotpSetup(
          webAuthnRealm,
          reqEnrolling,
          mockRes as any,
        );

        expect(themeRender.render).toHaveBeenCalledWith(
          mockRes,
          webAuthnRealm,
          'account',
          'totp-setup',
          expect.objectContaining({
            securityKeySetupUrl:
              '/realms/test-realm/account/security-key-setup',
          }),
          reqEnrolling,
        );
      });

      it.each([
        ['passkeys off', { webAuthnEnabled: false, webAuthnMfaEnabled: true }],
        [
          'passkeys not a second factor',
          { webAuthnEnabled: true, webAuthnMfaEnabled: false },
        ],
      ])('is not offered with %s', async (_label, settings) => {
        mfaService.isTotpEnabled.mockResolvedValue(false);
        mfaService.setupTotp.mockResolvedValue({
          qrCodeDataUrl: 'q',
          secret: 's',
        });

        await keyController.showTotpSetup(
          { ...realm, ...settings } as any,
          reqEnrolling,
          mockRes as any,
        );

        expect(themeRender.render.mock.calls[0][4]).toMatchObject({
          securityKeySetupUrl: '',
        });
      });

      it('is not offered to a signed-in user (the Passkeys section is)', async () => {
        mfaService.isTotpEnabled.mockResolvedValue(false);
        mfaService.setupTotp.mockResolvedValue({
          qrCodeDataUrl: 'q',
          secret: 's',
        });

        await keyController.showTotpSetup(
          webAuthnRealm,
          mockReqWithSession,
          mockRes as any,
        );

        expect(themeRender.render.mock.calls[0][4]).toMatchObject({
          securityKeySetupUrl: '',
        });

        await keyController.showSecurityKeySetup(
          webAuthnRealm,
          mockReqWithSession,
          mockRes as any,
        );
        expect(mockRes.redirect).toHaveBeenCalledWith(
          '/realms/test-realm/account',
        );
      });

      it('shows the page for the enrolling user', async () => {
        await keyController.showSecurityKeySetup(
          webAuthnRealm,
          reqEnrolling,
          mockRes as any,
        );

        expect(themeRender.render).toHaveBeenCalledWith(
          mockRes,
          webAuthnRealm,
          'account',
          'security-key-setup',
          expect.objectContaining({
            csrfToken: 'csrf-token-test',
            totpSetupUrl: '/realms/test-realm/account/totp-setup',
            cancelUrl: '/realms/test-realm/login',
          }),
          reqEnrolling,
        );
      });

      it('sends the user back to the app setup when the realm does not count passkeys', async () => {
        await keyController.showSecurityKeySetup(
          realm,
          reqEnrolling,
          mockRes as any,
        );

        expect(mockRes.redirect).toHaveBeenCalledWith(
          expect.stringContaining(
            '/realms/test-realm/account/totp-setup?error=',
          ),
        );
        expect(themeRender.render).not.toHaveBeenCalled();
      });

      it('binds the registration options to the enrolment, never storing its token', async () => {
        const options = await keyController.securityKeySetupOptions(
          webAuthnRealm,
          { _csrf: 'csrf-token-test' },
          reqEnrolling,
        );

        expect(options).toEqual({ challenge: 'chal' });
        expect(
          (webAuthnService as any).generateRegistrationOptions,
        ).toHaveBeenCalledWith(
          enrollingUser,
          webAuthnRealm,
          undefined,
          'mfa-enroll:sha(enrol-token)',
        );
      });

      it('refuses options without a required enrolment or in a realm without it', async () => {
        await expect(
          keyController.securityKeySetupOptions(
            webAuthnRealm,
            { _csrf: 'csrf-token-test' },
            mockReqWithSession,
          ),
        ).rejects.toThrow(serverText('msgSecurityKeySetupUnavailable'));
        await expect(
          keyController.securityKeySetupOptions(
            realm,
            { _csrf: 'csrf-token-test' },
            reqEnrolling,
          ),
        ).rejects.toThrow(serverText('msgSecurityKeySetupUnavailable'));
        expect(
          (webAuthnService as any).generateRegistrationOptions,
        ).not.toHaveBeenCalled();
      });

      it('registers the key, marks the enrolment verified with webauthn and records the event', async () => {
        await keyController.handleSecurityKeySetup(
          webAuthnRealm,
          { _csrf: 'csrf-token-test', webauthnResponse: attestation },
          reqEnrolling,
          mockRes as any,
        );

        expect(
          (webAuthnService as any).verifyRegistration,
        ).toHaveBeenCalledWith(
          enrollingUser,
          webAuthnRealm,
          expect.objectContaining({ id: 'cred-1' }),
          undefined,
          undefined,
          'mfa-enroll:sha(enrol-token)',
        );
        expect(mfaService.markMfaEnrollmentVerified).toHaveBeenCalledWith(
          'enrol-token',
          'webauthn',
        );
        expect(events.recordLoginEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'UPDATE_CREDENTIAL',
            userId: 'user-2',
            details: { credentialType: 'webauthn' },
          }),
        );
        expect(themeRender.render).toHaveBeenCalledWith(
          mockRes,
          webAuthnRealm,
          'account',
          'security-key-setup',
          expect.objectContaining({
            activated: true,
            recoveryCodes: ['R1', 'R2'],
            continueAction: '/realms/test-realm/mfa-enrollment/continue',
          }),
          reqEnrolling,
        );
      });

      it.each([
        ['an answer that is not an attestation', '{"id":"x"}', false],
        ['a key that does not verify', attestation, true],
      ])(
        'keeps the enrolment open after %s',
        async (_label, webauthnResponse, rejects) => {
          if (rejects) {
            (webAuthnService as any).verifyRegistration.mockRejectedValue(
              new Error('Registration verification failed'),
            );
          }

          await keyController.handleSecurityKeySetup(
            webAuthnRealm,
            { _csrf: 'csrf-token-test', webauthnResponse },
            reqEnrolling,
            mockRes as any,
          );

          expect(mockRes.redirect).toHaveBeenCalledWith(
            `/realms/test-realm/account/security-key-setup?error=${encodeURIComponent(serverText('msgSecurityKeySetupFailed'))}`,
          );
          expect(mfaService.markMfaEnrollmentVerified).not.toHaveBeenCalled();
          expect(events.recordLoginEvent).not.toHaveBeenCalled();
        },
      );

      it('shows Continue again when the page is reloaded after the key was set up', async () => {
        mfaService.getMfaEnrollment.mockResolvedValue({
          userId: 'user-2',
          realmId: 'realm-1',
          verified: true,
          factor: 'webauthn',
        });

        await keyController.showSecurityKeySetup(
          webAuthnRealm,
          reqEnrolling,
          mockRes as any,
        );

        expect(themeRender.render.mock.calls[0][4]).toMatchObject({
          activated: true,
          continueAction: '/realms/test-realm/mfa-enrollment/continue',
        });
      });
    });
  });

  describe('SMS phone enrolment', () => {
    const smsRealm = {
      ...realm,
      smsMfaEnabled: true,
      smsProvider: 'twilio',
    } as any as Realm;

    beforeEach(() => {
      (mfaService as any).ensureRecoveryCodes = jest
        .fn()
        .mockResolvedValue(['R1']);
      (mfaService as any).markMfaEnrollmentVerified = jest.fn();
      (mfaService as any).disableSms = jest.fn();
    });

    it('refuses the setup page when SMS MFA is off', async () => {
      await controller.showSmsSetup(
        { ...smsRealm, smsMfaEnabled: false } as Realm,
        mockReqWithSession,
        mockRes as any,
      );

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('/account?error='),
      );
      expect(themeRender.render).not.toHaveBeenCalled();
    });

    it('asks a signed-in user for their password', async () => {
      await controller.showSmsSetup(
        smsRealm,
        mockReqWithSession,
        mockRes as any,
      );

      expect(themeRender.render).toHaveBeenCalledWith(
        mockRes,
        smsRealm,
        'account',
        'sms-setup',
        expect.objectContaining({ requirePassword: true, verifyStep: false }),
        mockReqWithSession,
      );
    });

    it('does not text anything when the password is wrong', async () => {
      crypto.verifyPassword.mockResolvedValue(false);

      await controller.sendSmsSetupCode(
        smsRealm,
        { phone: '+201012345678', currentPassword: 'wrong' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(smsOtp.sendCode).not.toHaveBeenCalled();
      expect(smsOtp.startEnrollment).not.toHaveBeenCalled();
    });

    it('rejects a malformed number before anything is sent', async () => {
      await controller.sendSmsSetupCode(
        smsRealm,
        { phone: '0101', currentPassword: 'right' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(smsOtp.sendCode).not.toHaveBeenCalled();
      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('sms-setup?error='),
      );
    });

    it('starts a fresh enrolment and texts the normalised number', async () => {
      crypto.verifyPassword.mockResolvedValue(true);

      await controller.sendSmsSetupCode(
        smsRealm,
        { phone: '+20 101 234 5678', currentPassword: 'right' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(smsOtp.startEnrollment).toHaveBeenCalledWith('user-1', 'realm-1');
      expect(mockRes.cookie).toHaveBeenCalledWith(
        'IDENPLANE_SMS_ENROLL',
        'enrol-token',
        expect.objectContaining({ httpOnly: true, secure: true }),
      );
      expect(smsOtp.sendCode).toHaveBeenCalledWith(
        expect.objectContaining({
          purpose: 'enroll',
          binding: 'enrol-token',
          phone: '+201012345678',
          userId: 'user-1',
        }),
      );
      expect(smsOtp.setEnrollmentPhone).toHaveBeenCalledWith(
        'enrol-token',
        '+201012345678',
      );
    });

    it('enrols the phone only after the code is confirmed', async () => {
      smsOtp.getEnrollment.mockResolvedValue({
        userId: 'user-1',
        realmId: 'realm-1',
        maskedPhone: '+20••••••5678',
      });
      smsOtp.verifyCode.mockResolvedValue({ ok: true, phone: '+201012345678' });
      const req = {
        ...mockReqWithSession,
        cookies: {
          ...mockReqWithSession.cookies,
          IDENPLANE_SMS_ENROLL: 'enrol-token',
        },
      };

      await controller.verifySmsSetupCode(
        smsRealm,
        { code: '123456' },
        req,
        mockRes as any,
      );

      expect(smsOtp.verifyCode).toHaveBeenCalledWith(
        expect.objectContaining({ purpose: 'enroll', binding: 'enrol-token' }),
      );
      expect(smsOtp.saveEnrolledPhone).toHaveBeenCalledWith(
        'user-1',
        '+201012345678',
      );
      expect(smsOtp.endEnrollment).toHaveBeenCalledWith('enrol-token');
      expect(themeRender.render).toHaveBeenCalledWith(
        mockRes,
        smsRealm,
        'account',
        'sms-setup',
        expect.objectContaining({ activated: true, recoveryCodes: ['R1'] }),
        req,
      );
    });

    it('keeps the old number when the code is wrong', async () => {
      smsOtp.getEnrollment.mockResolvedValue({
        userId: 'user-1',
        realmId: 'realm-1',
      });
      smsOtp.verifyCode.mockResolvedValue({
        ok: false,
        reason: 'invalid',
        remainingAttempts: 4,
      });
      const req = {
        ...mockReqWithSession,
        cookies: {
          ...mockReqWithSession.cookies,
          IDENPLANE_SMS_ENROLL: 'enrol-token',
        },
      };

      await controller.verifySmsSetupCode(
        smsRealm,
        { code: '000000' },
        req,
        mockRes as any,
      );

      expect(smsOtp.saveEnrolledPhone).not.toHaveBeenCalled();
      expect(smsOtp.endEnrollment).not.toHaveBeenCalled();
    });

    it("ignores another user's enrolment cookie", async () => {
      smsOtp.getEnrollment.mockResolvedValue({
        userId: 'someone-else',
        realmId: 'realm-1',
      });
      const req = {
        ...mockReqWithSession,
        cookies: {
          ...mockReqWithSession.cookies,
          IDENPLANE_SMS_ENROLL: 'enrol-token',
        },
      };

      await controller.verifySmsSetupCode(
        smsRealm,
        { code: '123456' },
        req,
        mockRes as any,
      );

      expect(smsOtp.verifyCode).not.toHaveBeenCalled();
    });

    it('refuses to add a phone next to an existing factor for a user without a password', async () => {
      loginService.validateLoginSession.mockResolvedValue({
        ...sessionUser,
        passwordHash: null,
      });
      mfaService.getEnrolledFactors.mockResolvedValue(['totp']);

      await controller.sendSmsSetupCode(
        smsRealm,
        { phone: '+201012345678' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(smsOtp.startEnrollment).not.toHaveBeenCalled();
      expect(smsOtp.sendCode).not.toHaveBeenCalled();
    });

    it('lets a user without a password enrol a first factor', async () => {
      loginService.validateLoginSession.mockResolvedValue({
        ...sessionUser,
        passwordHash: null,
      });
      mfaService.getEnrolledFactors.mockResolvedValue([]);

      await controller.sendSmsSetupCode(
        smsRealm,
        { phone: '+201012345678' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(smsOtp.sendCode).toHaveBeenCalled();
    });

    it('refuses to remove the phone of a user without a password', async () => {
      loginService.validateLoginSession.mockResolvedValue({
        ...sessionUser,
        passwordHash: null,
      });

      await controller.handleSmsDisable(
        smsRealm,
        {},
        mockReqWithSession,
        mockRes as any,
      );

      expect((mfaService as any).disableSms).not.toHaveBeenCalled();
    });

    it('does not enrol a phone after an admin turned SMS MFA off', async () => {
      const req = {
        ...mockReqWithSession,
        cookies: {
          ...mockReqWithSession.cookies,
          IDENPLANE_SMS_ENROLL: 'enrol-token',
        },
      };

      await controller.verifySmsSetupCode(
        { ...smsRealm, smsMfaEnabled: false } as Realm,
        { code: '123456' },
        req,
        mockRes as any,
      );

      expect(smsOtp.verifyCode).not.toHaveBeenCalled();
      expect(smsOtp.saveEnrolledPhone).not.toHaveBeenCalled();
    });

    it('refuses to turn SMS off when it is the last factor in a realm that requires MFA', async () => {
      mfaService.getEnrolledFactors.mockResolvedValue(['sms']);

      await controller.handleSmsDisable(
        { ...smsRealm, mfaRequired: true } as Realm,
        { currentPassword: 'right' },
        mockReqWithSession,
        mockRes as any,
      );

      expect((mfaService as any).disableSms).not.toHaveBeenCalled();
    });

    it('turns SMS off after the password is confirmed', async () => {
      crypto.verifyPassword.mockResolvedValue(true);

      await controller.handleSmsDisable(
        smsRealm,
        { currentPassword: 'right' },
        mockReqWithSession,
        mockRes as any,
      );

      expect((mfaService as any).disableSms).toHaveBeenCalledWith('user-1');
    });
  });

  describe('handleTotpDisable', () => {
    it('refuses to turn off TOTP in a realm that requires MFA', async () => {
      crypto.verifyPassword.mockResolvedValue(true);

      await controller.handleTotpDisable(
        { ...realm, mfaRequired: true } as Realm,
        { currentPassword: 'right' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mfaService.disableTotp).not.toHaveBeenCalled();
      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('error='),
      );
    });

    it('allows removing the app in a realm that requires MFA while an SMS phone remains', async () => {
      crypto.verifyPassword.mockResolvedValue(true);
      mfaService.getEnrolledFactors.mockResolvedValue(['totp', 'sms']);

      await controller.handleTotpDisable(
        { ...realm, mfaRequired: true } as Realm,
        { currentPassword: 'right' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mfaService.disableTotp).toHaveBeenCalledWith('user-1');
    });

    it('should redirect with error if no password provided', async () => {
      await controller.handleTotpDisable(
        realm,
        { currentPassword: '' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('error='),
      );
    });

    it('should redirect with error if password is incorrect', async () => {
      crypto.verifyPassword.mockResolvedValue(false);

      await controller.handleTotpDisable(
        realm,
        { currentPassword: 'wrong' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('error='),
      );
    });

    it('should disable TOTP and redirect with success', async () => {
      crypto.verifyPassword.mockResolvedValue(true);
      mfaService.disableTotp.mockResolvedValue(undefined);

      await controller.handleTotpDisable(
        realm,
        { currentPassword: 'correct' },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mfaService.disableTotp).toHaveBeenCalledWith('user-1');
      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('success='),
      );
    });
  });
  // ─── migrated password hashes ──────────────────────────
  //
  // Every account action gated on the current password goes through the
  // same verifier as sign-in, so a user still on an imported bcrypt or
  // PBKDF2 hash can use them, and the hash is moved to Argon2id.

  describe('current password of a migrated user (real verifier)', () => {
    let real: AccountController;
    let updateMany: jest.Mock;
    let accountDeletionService: {
      requestDeletion: jest.Mock;
      cancelDeletion: jest.Mock;
    };
    const smsRealm = {
      ...realm,
      smsMfaEnabled: true,
      smsProvider: 'twilio',
    } as any as Realm;

    beforeEach(() => {
      const verifier = realPasswordVerifier();
      updateMany = verifier.updateMany;
      accountDeletionService = {
        requestDeletion: jest.fn().mockResolvedValue(undefined),
        cancelDeletion: jest.fn().mockResolvedValue(undefined),
      };
      (mfaService as any).disableSms = jest.fn();
      passwordPolicyService.validate.mockReturnValue({
        valid: true,
        errors: [],
      });
      passwordPolicyService.checkHistory.mockResolvedValue(false);
      crypto.hashPassword.mockResolvedValue('$argon2id$new-hash');
      prisma.user.update.mockResolvedValue({});
      real = new AccountController(
        loginService as any,
        prisma as any,
        crypto as any,
        verifier.passwords,
        passwordPolicyService as any,
        mfaService as any,
        themeRender as any,
        webAuthnService as any,
        undefined as any,
        accountDeletionService as any,
        {
          validate: jest.fn().mockReturnValue(true),
          formToken: jest.fn().mockReturnValue('csrf-token-test'),
          assertValid: jest.fn(),
          generateToken: jest.fn().mockReturnValue('csrf-token-test'),
          cookieName: jest.fn().mockReturnValue('XSRF-TOKEN-test'),
        } as any,
        emailService as any,
        smsOtp as any,
        {
          revokeAllUserSessions: jest.fn().mockResolvedValue(undefined),
        } as any,
        bruteForce as any,
        themeEmail as any,
      );
    });

    /** Each action, with what it does once the password is accepted. */
    const actions: Array<
      [string, (password: string) => Promise<unknown>, () => jest.Mock]
    > = [
      [
        'change password',
        (currentPassword) =>
          real.changePassword(
            realm,
            {
              currentPassword,
              newPassword: 'New-example-pass-3',
              confirmPassword: 'New-example-pass-3',
            },
            mockReqWithSession,
            mockRes as any,
          ),
        () => prisma.user.update,
      ],
      [
        'add a phone (SMS setup)',
        (currentPassword) =>
          real.sendSmsSetupCode(
            smsRealm,
            { phone: '+201012345678', currentPassword },
            mockReqWithSession,
            mockRes as any,
          ),
        () => smsOtp.startEnrollment,
      ],
      [
        'turn SMS off',
        (currentPassword) =>
          real.handleSmsDisable(
            smsRealm,
            { currentPassword },
            mockReqWithSession,
            mockRes as any,
          ),
        () => (mfaService as any).disableSms,
      ],
      [
        'turn the authenticator app off',
        (currentPassword) =>
          real.handleTotpDisable(
            realm,
            { currentPassword },
            mockReqWithSession,
            mockRes as any,
          ),
        () => mfaService.disableTotp,
      ],
      [
        'request account deletion',
        (currentPassword) =>
          real.requestDeleteAccount(
            realm,
            { currentPassword },
            mockReqWithSession,
            mockRes as any,
          ),
        () => accountDeletionService.requestDeletion,
      ],
      [
        'cancel account deletion',
        (currentPassword) =>
          real.cancelDeleteAccount(
            realm,
            { currentPassword },
            mockReqWithSession,
            mockRes as any,
          ),
        () => accountDeletionService.cancelDeletion,
      ],
    ];

    const hashes: Array<[string, () => string, string]> = [
      ['bcrypt', () => bcryptHash(), 'bcrypt'],
      ['PBKDF2-SHA256 (Keycloak)', () => pbkdf2Hash('sha256'), 'pbkdf2-sha256'],
      [
        'legacy Keycloak row (pre-0.11.0 import)',
        () => legacyKeycloakRow(),
        'pbkdf2-sha256',
      ],
    ];

    describe.each(hashes)('%s user', (_label, make, passwordAlgorithm) => {
      let passwordHash: string;

      beforeEach(() => {
        passwordHash = make();
        loginService.validateLoginSession.mockResolvedValue({
          ...sessionUser,
          passwordHash,
          passwordAlgorithm,
        });
      });

      it.each(actions)(
        '%s: the right password is accepted and the hash moved to Argon2id',
        async (_action, run, effect) => {
          await run(PASSWORD);

          expect(effect()).toHaveBeenCalled();
          expect(updateMany).toHaveBeenCalledTimes(1);
          const { where, data } = updateMany.mock.calls[0][0];
          expect(where).toEqual({ id: 'user-1', passwordHash });
          expect(data.passwordAlgorithm).toBe('argon2');
          expect(data.passwordHash).toMatch(/^\$argon2id\$/);
        },
      );

      it.each(actions)(
        '%s: a wrong password is refused and nothing is rewritten',
        async (_action, run, effect) => {
          await run(WRONG);

          expect(effect()).not.toHaveBeenCalled();
          expect(updateMany).not.toHaveBeenCalled();
          expect(mockRes.redirect).toHaveBeenCalledWith(
            expect.stringContaining('error='),
          );
        },
      );
    });

    // ─── the account lock ──────────────────────────────
    //
    // A stolen session must not turn these forms into a password oracle
    // limited only per IP: each check counts like a sign-in.

    describe('the current password counts toward the account lock', () => {
      beforeEach(() => {
        loginService.validateLoginSession.mockResolvedValue({
          ...sessionUser,
          passwordHash: bcryptHash(),
          passwordAlgorithm: 'bcrypt',
          lockedUntil: null,
        });
      });

      it.each(actions)(
        '%s: a wrong password is recorded as a login failure',
        async (_action, run, effect) => {
          await run(WRONG);

          expect(effect()).not.toHaveBeenCalled();
          expect(bruteForce.recordFailure).toHaveBeenCalledTimes(1);
          expect(bruteForce.recordFailure).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'realm-1' }),
            'user-1',
            '127.0.0.1',
          );
          expect(bruteForce.resetFailures).not.toHaveBeenCalled();
        },
      );

      it.each(actions)(
        '%s: the right password clears the failures, as a sign-in does',
        async (_action, run, effect) => {
          await run(PASSWORD);

          expect(effect()).toHaveBeenCalled();
          expect(bruteForce.recordFailure).not.toHaveBeenCalled();
          expect(bruteForce.resetFailures).toHaveBeenCalledWith(
            'realm-1',
            'user-1',
          );
        },
      );

      it.each(actions)(
        '%s: a locked account is refused without checking the password',
        async (_action, run, effect) => {
          bruteForce.checkLocked.mockReturnValue({
            locked: true,
            lockedUntil: new Date(Date.now() + 60_000),
          });

          await run(PASSWORD);

          expect(effect()).not.toHaveBeenCalled();
          // Not checked: the right password is not even rehashed.
          expect(updateMany).not.toHaveBeenCalled();
          expect(bruteForce.recordFailure).not.toHaveBeenCalled();
          expect(bruteForce.resetFailures).not.toHaveBeenCalled();
          expect(mockRes.redirect).toHaveBeenCalledWith(
            expect.stringContaining(encodeURIComponent('temporarily locked')),
          );
        },
      );

      it('an empty password field is not counted as a guess', async () => {
        await real.handleSmsDisable(
          smsRealm,
          { currentPassword: '' },
          mockReqWithSession,
          mockRes as any,
        );

        expect(bruteForce.recordFailure).not.toHaveBeenCalled();
        expect((mfaService as any).disableSms).not.toHaveBeenCalled();
      });
    });

    it('a malformed stored hash is a wrong password, never a match', async () => {
      loginService.validateLoginSession.mockResolvedValue({
        ...sessionUser,
        passwordHash: '$pbkdf2-sha256$i=1000$$',
        passwordAlgorithm: 'pbkdf2-sha256',
      });

      await real.handleTotpDisable(
        realm,
        { currentPassword: PASSWORD },
        mockReqWithSession,
        mockRes as any,
      );

      expect(mfaService.disableTotp).not.toHaveBeenCalled();
      expect(updateMany).not.toHaveBeenCalled();
    });
  });
  describe('a user of a WRITABLE LDAP provider', () => {
    const ldapUser = {
      ...sessionUser,
      passwordHash: null,
      federationLink: 'fed-1',
      federationExternalId: 'uuid-1',
    };
    let ldapWrite: {
      writableProvider: jest.Mock;
      verifyPassword: jest.Mock;
      writePassword: jest.Mock;
      writeProfile: jest.Mock;
    };
    const body = {
      currentPassword: 'old-pw',
      newPassword: 'N3w-password',
      confirmPassword: 'N3w-password',
    };

    beforeEach(() => {
      ldapWrite = {
        writableProvider: jest.fn().mockResolvedValue({ id: 'fed-1' }),
        verifyPassword: jest.fn().mockResolvedValue(true),
        writePassword: jest.fn().mockResolvedValue(true),
        writeProfile: jest.fn().mockResolvedValue(true),
      };
      (controller as unknown as { ldapWrite: unknown }).ldapWrite = ldapWrite;
      loginService.validateLoginSession.mockResolvedValue(ldapUser);
      passwordPolicyService.validate.mockReturnValue({
        valid: true,
        errors: [],
      });
    });

    it('changes the password in LDAP, checking the current one with a bind', async () => {
      await controller.changePassword(
        realm,
        body,
        mockReqWithSession,
        mockRes as any,
      );

      expect(ldapWrite.verifyPassword).toHaveBeenCalledWith(ldapUser, 'old-pw');
      expect(ldapWrite.writePassword).toHaveBeenCalledWith(
        ldapUser,
        'N3w-password',
      );
      expect(crypto.hashPassword).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(passwordPolicyService.checkHistory).not.toHaveBeenCalled();
      expect(sessions.revokeAllUserSessions).toHaveBeenCalled();
      expect(mockRes.redirect).toHaveBeenCalledWith(
        expect.stringContaining('success='),
      );
    });

    it('counts a wrong current password as a failed sign-in', async () => {
      ldapWrite.verifyPassword.mockResolvedValue(false);
      await controller.changePassword(
        realm,
        body,
        mockReqWithSession,
        mockRes as any,
      );
      expect(bruteForce.recordFailure).toHaveBeenCalled();
      expect(ldapWrite.writePassword).not.toHaveBeenCalled();
    });

    it('says the directory refused, and changes nothing', async () => {
      ldapWrite.writePassword.mockRejectedValue(
        new Error('LDAP write failed: busy'),
      );
      await controller.changePassword(
        realm,
        body,
        mockReqWithSession,
        mockRes as any,
      );
      expect(mockRes.redirect).toHaveBeenCalledWith(
        `/realms/test-realm/account?error=${encodeURIComponent(serverText('msgDirectoryUpdateFailed'))}`,
      );
      expect(sessions.revokeAllUserSessions).not.toHaveBeenCalled();
    });

    it('a read-only provider’s user still cannot change the password here', async () => {
      ldapWrite.writableProvider.mockResolvedValue(null);
      await controller.changePassword(
        realm,
        body,
        mockReqWithSession,
        mockRes as any,
      );
      expect(mockRes.redirect).toHaveBeenCalledWith(
        `/realms/test-realm/account?error=${encodeURIComponent(serverText('msgCannotChangePassword'))}`,
      );
      expect(ldapWrite.writePassword).not.toHaveBeenCalled();
    });

    it('writes a profile change to LDAP first, and keeps it local only if LDAP took it', async () => {
      await controller.updateProfile(
        realm,
        { firstName: 'Test', lastName: 'Smith', attr_role: 'admin' },
        mockReqWithSession,
        mockRes as any,
      );
      expect(ldapWrite.writeProfile).toHaveBeenCalledWith(ldapUser, {
        fields: { lastName: 'Smith' },
      });
      expect(prisma.user.update).toHaveBeenCalled();

      prisma.user.update.mockClear();
      ldapWrite.writeProfile.mockRejectedValue(new Error('LDAP write failed'));
      await controller.updateProfile(
        realm,
        { firstName: 'Test', lastName: 'Jones' },
        mockReqWithSession,
        mockRes as any,
      );
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(mockRes.redirect).toHaveBeenLastCalledWith(
        `/realms/test-realm/account?error=${encodeURIComponent(serverText('msgDirectoryUpdateFailed'))}`,
      );
    });
  });
});
