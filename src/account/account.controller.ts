import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  Post,
  UseFilters,
  UseGuards,
  Body,
  Req,
  Res,
  Logger,
  Optional,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Realm, User } from '@prisma/client';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import {
  RateLimitGuard,
  RateLimitByIp,
} from '../rate-limit/rate-limit.guard.js';
import { LoginService } from '../login/login.service.js';
import { HostedMfaErrorFilter } from '../login/hosted-mfa-error.filter.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { PasswordVerificationService } from '../crypto/password-verification.service.js';
import {
  PasswordPolicyService,
  passwordInputMinLength,
} from '../password-policy/password-policy.service.js';
import {
  MfaService,
  MFA_ENROLLMENT_COOKIE,
  emailOtpBinding,
  webAuthnCountsAsSecondFactor,
} from '../mfa/mfa.service.js';
import {
  EmailOtpError,
  EmailOtpService,
} from '../auth-flow/email-otp.service.js';
import { EventsService } from '../events/events.service.js';
import { LoginEventType } from '../events/event-types.js';
import {
  SmsOtpService,
  SmsOtpError,
  SMS_ENROLLMENT_COOKIE,
  SMS_ENROLLMENT_TTL_SECONDS,
  type SmsEnrollmentData,
} from '../sms/sms-otp.service.js';
import { ThemeRenderService } from '../theme/theme-render.service.js';
import { ThemeEmailService } from '../theme/theme-email.service.js';
import { attachLocaleUser } from '../theme/i18n.service.js';
import { WebAuthnService } from '../webauthn/webauthn.service.js';
import { parseRegistrationAnswer } from '../login/webauthn-answer.js';
import { DataExportService } from './data-export.service.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { CsrfService } from '../common/csrf/csrf.service.js';
import { EmailService } from '../email/email.service.js';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { SESSION_COOKIE } from '../authn-core/cookies.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';
import { ORG_INVITATION_COOKIE } from './organization-invitation.controller.js';
import { serverText } from '../theme/server-messages.js';
import { LdapWriteService } from '../user-federation/ldap-write.service.js';
import {
  SamlBrokerLogoutService,
  type UpstreamSamlSession,
} from '../broker/saml/saml-broker-logout.service.js';

/** The outcome of re-entering the current password on the account page. */
type CurrentPasswordCheck = 'ok' | 'wrong' | 'locked';

/** Why a policy prevents removal of the last second factor. */
const MFA_REQUIRED_MESSAGE = serverText('msgMfaRequiredCannotDisable');

const ACCOUNT_LOCKED_MESSAGE = serverText('msgAccountLockedAttempts');

/**
 * The email-code enrolment in progress: a random handle the code is bound
 * to, so each enrolment has its own code and guess budget.
 */
export const EMAIL_MFA_SETUP_COOKIE = 'IDENPLANE_EMAIL_MFA_SETUP';
const EMAIL_MFA_SETUP_TTL_SECONDS = 10 * 60;

@ApiExcludeController()
@Controller('realms/:realmName/account')
@UseGuards(RealmGuard)
@Public()
export class AccountController {
  private readonly logger = new Logger(AccountController.name);

  constructor(
    private readonly loginService: LoginService,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly passwords: PasswordVerificationService,
    private readonly passwordPolicyService: PasswordPolicyService,
    private readonly mfaService: MfaService,
    private readonly themeRender: ThemeRenderService,
    private readonly webAuthnService: WebAuthnService,
    private readonly dataExportService: DataExportService,
    private readonly accountDeletionService: AccountDeletionService,
    private readonly csrfService: CsrfService,
    private readonly emailService: EmailService,
    private readonly smsOtp: SmsOtpService,
    private readonly sessions: SessionsService,
    private readonly bruteForce: BruteForceService,
    @Optional() private readonly themeEmail?: ThemeEmailService,
    @Optional() private readonly samlBrokerLogout?: SamlBrokerLogoutService,
    @Optional() private readonly ldapWrite?: LdapWriteService,
    @Optional() private readonly emailOtp?: EmailOtpService,
    @Optional() private readonly events?: EventsService,
  ) {}

  /** Audit event for a second factor the user added or removed. */
  private recordCredentialEvent(
    realm: Realm,
    userId: string,
    type: 'UPDATE_CREDENTIAL' | 'REMOVE_CREDENTIAL',
    credentialType: string,
    req: Request,
  ): void {
    void this.events?.recordLoginEvent({
      realmId: realm.id,
      type: LoginEventType[type],
      userId,
      ipAddress: resolveClientIp(req),
      details: { credentialType },
    });
  }

  /**
   * Checks the password a signed-in user re-enters to confirm a sensitive
   * change (new password, adding or removing a phone, turning off the
   * authenticator app, requesting or cancelling account deletion).
   *
   * It counts exactly like a sign-in, so a stolen session cannot be used to
   * guess the password at the IP rate limit alone: while the account is
   * locked the password is not checked at all; a wrong password is a login
   * failure towards the realm's lockout; a right one clears the failures,
   * as a completed sign-in does. An empty field is not a guess and is not
   * counted.
   */
  private async checkCurrentPassword(
    realm: Realm,
    user: User,
    password: string | undefined,
    req: Request,
  ): Promise<CurrentPasswordCheck> {
    if (this.bruteForce.checkLocked(realm, user).locked) return 'locked';
    if (!password) return 'wrong';
    let valid: boolean;
    if (user.passwordHash) {
      valid = await this.passwords.verifyUserPassword(user, password);
    } else if (await this.ldapManaged(user)) {
      // A user of a WRITABLE LDAP provider: checked with a bind as them.
      valid = await this.ldapWrite!.verifyPassword(user, password);
    } else {
      return 'wrong';
    }
    if (!valid) {
      await this.bruteForce.recordFailure(realm, user.id, resolveClientIp(req));
      return 'wrong';
    }
    await this.bruteForce.resetFailures(realm.id, user.id);
    return 'ok';
  }

  /** Whether the user's password lives in a WRITABLE LDAP provider. */
  private async ldapManaged(user: User): Promise<boolean> {
    return (
      !user.passwordHash &&
      !!user.federationLink &&
      !!this.ldapWrite &&
      !!(await this.ldapWrite.writableProvider(user))
    );
  }

  private async getSessionUser(realm: Realm, req: Request) {
    const sessionToken = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (!sessionToken) return null;
    const user = await this.loginService.validateLoginSession(
      realm,
      sessionToken,
    );
    // The account pages use the user's saved language, and save one they
    // pick here.
    if (user) attachLocaleUser(req, user);
    return user;
  }

  /**
   * Who is setting up TOTP: either a signed-in user, or a user whose sign-in
   * is paused because the realm requires MFA and they have not enrolled yet
   * (`enrollmentToken` set). The enrolment is checked first so a stale SSO
   * cookie for another account can never be what gets enrolled.
   */
  private async getTotpSetupUser(realm: Realm, req: Request) {
    const enrollmentToken = (
      req.cookies as Record<string, string | undefined>
    )?.[MFA_ENROLLMENT_COOKIE];
    if (enrollmentToken) {
      const enrollment =
        await this.mfaService.getMfaEnrollment(enrollmentToken);
      if (enrollment && enrollment.realmId === realm.id) {
        if (
          enrollment.stepUpSessionId &&
          !(await this.loginService.validateStepUpSession(
            realm,
            (req.cookies as Record<string, string>)?.[SESSION_COOKIE],
            enrollment.stepUpSessionId,
            enrollment.userId,
          ))
        ) {
          throw new BadRequestException(serverText('msgSignInExpiredAgain'));
        }
        const user = await this.loginService.findUserById(enrollment.userId);
        if (user?.enabled) {
          return {
            user,
            enrollmentToken,
            enrollmentVerified: !!enrollment.verified,
          };
        }
        throw new BadRequestException(serverText('msgSignInExpiredAgain'));
      }
    }
    const user = await this.getSessionUser(realm, req);
    return user
      ? { user, enrollmentToken: undefined, enrollmentVerified: false }
      : null;
  }

  @Get()
  async showAccount(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const user = await this.getSessionUser(realm, req);
    if (!user) {
      return res.redirect(`/realms/${realm.name}/login`);
    }

    // An organization invitation link was opened before signing in (or
    // registering): back to it, now that the user is signed in.
    if ((req.cookies as Record<string, unknown>)?.[ORG_INVITATION_COOKIE]) {
      return res.redirect(
        `/realms/${realm.name}/account/organization-invitation`,
      );
    }

    const query = req.query as Record<string, string>;
    // The account page's two-factor card is about the authenticator app.
    const mfaEnabled = await this.mfaService.isTotpEnabled(user.id);
    const webAuthnEnabled = realm.webAuthnEnabled ?? false;

    let webAuthnCredentials: Array<{
      id: string;
      friendlyName: string | null;
      deviceType: string;
      backedUp: boolean;
      transports: string[];
      createdAt: string;
      lastUsedAt: string | null;
    }> = [];
    if (webAuthnEnabled) {
      const rawCredentials = await this.webAuthnService.getUserCredentials(
        user.id,
      );
      webAuthnCredentials = rawCredentials.map((c) => ({
        id: c.id,
        friendlyName: c.friendlyName,
        deviceType: c.deviceType,
        backedUp: c.backedUp,
        transports: c.transports,
        createdAt: c.createdAt.toLocaleDateString(),
        lastUsedAt: c.lastUsedAt ? c.lastUsedAt.toLocaleDateString() : null,
      }));
    }

    // Text-message factor: shown when it can be added, or when the user has
    // one (it keeps working after an admin turns new enrolments off).
    const smsPhone = await this.smsOtp.getEnrolledPhone(user.id);
    const smsAvailable = SmsOtpService.canEnroll(realm);

    // Email codes: shown while the realm offers them, or while the user has
    // them on (they keep working after an admin turns new enrolments off).
    const emailMfaOn = await this.mfaService.isEmailEnabled(user.id);
    const emailMfaAvailable =
      realm.emailMfaEnabled &&
      !!this.emailOtp &&
      (await this.emailOtp.canDeliver(realm, user));

    // Owners and admins of an organization manage it from here too.
    const orgAdminPortal =
      realm.orgAdminPortalEnabled === true &&
      (await this.prisma.organizationMember.count({
        where: {
          userId: user.id,
          role: { in: ['owner', 'admin'] },
          organization: { realmId: realm.id, enabled: true },
        },
      })) > 0;

    const csrfToken = this.csrfService.formToken(realm.name, req, res);
    this.themeRender.render(
      res,
      realm,
      'account',
      'account',
      {
        orgAdminPortal,
        smsSection: smsAvailable || !!smsPhone,
        smsAvailable,
        smsEnabled: !!smsPhone,
        smsPhone: smsPhone ? SmsOtpService.maskPhone(smsPhone) : '',
        emailMfaSection: realm.emailMfaEnabled || emailMfaOn,
        emailMfaAvailable,
        emailMfaEnabled: emailMfaOn,
        emailMfaAddress: user.email
          ? EmailOtpService.maskEmail(user.email)
          : '',
        passkeysSecondFactor: webAuthnCountsAsSecondFactor(realm),
        pageTitle: serverText('pageTitleMyAccount'),
        passwordMinLength: passwordInputMinLength(realm),
        username: user.username,
        email: user.email ?? '',
        emailVerified: user.emailVerified,
        firstName: user.firstName ?? '',
        lastName: user.lastName ?? '',
        mfaEnabled,
        webAuthnEnabled,
        webAuthnCredentials:
          webAuthnCredentials.length > 0 ? webAuthnCredentials : null,
        success: query['success'] ?? '',
        error: query['error'] ?? '',
        csrfToken,
      },
      req,
    );
  }

  /**
   * Account self-service sign-out — clears the IDENPLANE_SESSION cookie and
   * deletes the matching loginSession row, then redirects to /login.
   *
   * This is a separate path from the OIDC RP-initiated logout endpoint
   * (`/realms/:r/protocol/openid-connect/logout`) because that one requires
   * `id_token_hint`/`post_logout_redirect_uri` plumbing and returns 204 on a
   * bare GET — useless to a browser. Convention across other IdPs (Google,
   * GitHub) is GET for the in-app "Sign out" link.
   */
  @Get('logout')
  async logout(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const sessionToken = req.cookies?.[SESSION_COOKIE] as string | undefined;
    let upstream: UpstreamSamlSession | null | undefined;
    if (sessionToken) {
      const tokenHash = this.crypto.sha256(sessionToken);
      // A session that signed in to SAML service providers with Single
      // Logout is ended by SAML Single Logout, which logs them out too and
      // lands on the same signed-out page.
      const samlParticipants = await this.prisma.samlSessionParticipant.count({
        where: {
          loginSession: { tokenHash, realmId: realm.id },
          sp: {
            enabled: true,
            frontchannelLogout: true,
            sloUrl: { not: null },
          },
        },
      });
      if (samlParticipants > 0) {
        return res.redirect(`/realms/${realm.name}/protocol/saml/logout`);
      }
      // A session that came from a SAML identity provider with Single
      // Logout: the IdP is told too, then the browser lands on the same page.
      upstream = await this.samlBrokerLogout?.upstreamOf(realm, sessionToken);
      await this.prisma.loginSession
        .delete({ where: { tokenHash } })
        .catch(() => undefined);
    }
    res.clearCookie(SESSION_COOKIE, {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: `/realms/${realm.name}`,
    });
    const signedOut = `/realms/${realm.name}/login?signedOut=1`;
    if (
      upstream &&
      (await this.samlBrokerLogout?.startLogout(
        realm,
        upstream,
        signedOut,
        res,
      ))
    ) {
      return;
    }
    return res.redirect(signedOut);
  }

  @Post('profile')
  async updateProfile(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/account');
    const user = await this.getSessionUser(realm, req);
    if (!user) {
      return res.redirect(`/realms/${realm.name}/login`);
    }

    const firstName = (body['firstName'] ?? '').trim();
    const lastName = (body['lastName'] ?? '').trim();

    const htmlPattern = /[<>]/;
    if (htmlPattern.test(firstName) || htmlPattern.test(lastName)) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgNoHtmlInFields'))}`,
      );
    }

    // A user of a WRITABLE LDAP provider: the mapped names are written to
    // LDAP first; if LDAP refuses, nothing changes here.
    if (user.federationLink && this.ldapWrite) {
      const fields: Record<string, string | null> = {};
      if ((user.firstName ?? '') !== firstName)
        fields['firstName'] = firstName || null;
      if ((user.lastName ?? '') !== lastName)
        fields['lastName'] = lastName || null;
      try {
        await this.ldapWrite.writeProfile(user, { fields });
      } catch (err) {
        this.logger.warn(
          `Profile change of user ${user.id} not written to LDAP: ${(err as Error).message}`,
        );
        return res.redirect(
          `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgDirectoryUpdateFailed'))}`,
        );
      }
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        firstName: firstName || null,
        lastName: lastName || null,
      },
    });

    res.redirect(
      `/realms/${realm.name}/account?success=${encodeURIComponent(serverText('msgProfileUpdated'))}`,
    );
  }

  @Post('password')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async changePassword(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/account');
    const user = await this.getSessionUser(realm, req);
    if (!user) {
      return res.redirect(`/realms/${realm.name}/login`);
    }

    const currentPassword = body['currentPassword'];
    const newPassword = body['newPassword'];
    const confirmPassword = body['confirmPassword'];

    if (!currentPassword || !newPassword) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgAllPasswordFieldsRequired'))}`,
      );
    }

    if (newPassword !== confirmPassword) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgNewPasswordsMismatch'))}`,
      );
    }

    // Validate against password policy
    const validation = await this.passwordPolicyService.validate(
      realm,
      newPassword,
    );
    if (!validation.valid) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(validation.errors.join('. '))}`,
      );
    }

    // Verify current password
    const ldapManaged = await this.ldapManaged(user);
    if (!user.passwordHash && !ldapManaged) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgCannotChangePassword'))}`,
      );
    }

    const check = await this.checkCurrentPassword(
      realm,
      user,
      currentPassword,
      req,
    );
    if (check !== 'ok') {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(check === 'locked' ? ACCOUNT_LOCKED_MESSAGE : serverText('msgCurrentPasswordIncorrect'))}`,
      );
    }

    if (user.passwordChangeRequired && newPassword === currentPassword) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgPasswordUsedRecently'))}`,
      );
    }

    if (ldapManaged) {
      // Set in LDAP, never stored here; if LDAP refuses, nothing changes.
      try {
        await this.ldapWrite!.writePassword(user, newPassword);
      } catch (err) {
        this.logger.warn(
          `Password change of user ${user.id} not written to LDAP: ${(err as Error).message}`,
        );
        return res.redirect(
          `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgDirectoryUpdateFailed'))}`,
        );
      }
      if (user.passwordChangeRequired) {
        await this.prisma.user.update({
          where: { id: user.id },
          data: { passwordChangeRequired: null },
        });
      }
    } else {
      // Check password history
      if (realm.passwordHistoryCount > 0) {
        const inHistory = await this.passwordPolicyService.checkHistory(
          user.id,
          realm.id,
          newPassword,
          realm.passwordHistoryCount,
        );
        if (inHistory) {
          return res.redirect(
            `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgPasswordUsedRecently'))}`,
          );
        }
      }

      const passwordHash = await this.crypto.hashPassword(newPassword);
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          passwordChangedAt: new Date(),
          passwordChangeRequired: null,
        },
      });

      // Record password history, with the replaced hash if it was not in
      // it yet (an imported password, say).
      await this.passwordPolicyService.recordHistory(
        user.id,
        realm.id,
        passwordHash,
        realm.passwordHistoryCount,
        user,
      );
    }

    // Sign out everywhere else: whoever knew the old password may hold a
    // session opened with it. Every other SSO session, every OAuth session
    // (offline ones included) and every proxy session ends; this browser's
    // SSO session is kept, so the user stays signed in here and their apps
    // can sign them in again silently through it.
    const currentSession = req.cookies?.[SESSION_COOKIE] as string | undefined;
    await this.sessions.revokeAllUserSessions(realm, user.id, {
      keepLoginSessionTokenHash: currentSession
        ? this.crypto.sha256(currentSession)
        : undefined,
    });

    void this.sendPasswordChangedEmail(realm, user, req);

    res.redirect(
      `/realms/${realm.name}/account?success=${encodeURIComponent(serverText('msgPasswordChanged'))}`,
    );
  }

  /**
   * Best-effort security alert so the account holder can catch an
   * unauthorized password change — never blocks the change itself on
   * email delivery, matching sendBlockedLoginEmail's fire-and-forget shape.
   */
  private async sendPasswordChangedEmail(
    realm: Realm,
    user: { email: string | null; username: string; locale?: string | null },
    req: Request,
  ): Promise<void> {
    if (!user.email || !this.themeEmail) return;

    try {
      // In the user's language (the themed "password-changed" email).
      const locale = await this.themeEmail.localeFor(realm, {
        locale: user.locale ?? null,
      });
      const html = this.themeEmail.renderEmail(
        realm,
        'password-changed',
        {
          username: user.username,
          time: new Date().toUTCString(),
          ipAddress: resolveClientIp(req),
          device: req.headers?.['user-agent'] ?? '',
        },
        locale,
      );
      await this.emailService.sendEmail(
        realm.name,
        user.email,
        this.themeEmail.getSubject(realm, 'passwordChangedSubject', locale),
        html,
      );
    } catch (err) {
      this.logger.warn(
        `Failed to send password-changed email to ${user.email}: ${(err as Error).message}`,
      );
    }
  }

  // ─── TOTP SETUP ─────────────────────────────────────────

  @Get('totp-setup')
  @UseFilters(HostedMfaErrorFilter)
  async showTotpSetup(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const setupUser = await this.getTotpSetupUser(realm, req);
    if (!setupUser) {
      return res.redirect(`/realms/${realm.name}/login`);
    }
    const { user, enrollmentToken, enrollmentVerified } = setupUser;

    const query = req.query as Record<string, string>;
    const totpEnabled = await this.mfaService.isTotpEnabled(user.id);
    if (enrollmentToken && (totpEnabled || enrollmentVerified)) {
      if (!enrollmentVerified) {
        // Another enrolment cannot prove this sign-in's second factor.
        throw new ConflictException(serverText('msgTwoFactorAlreadyEnabled'));
      }
      // Activated here but the page was reloaded before "Continue".
      const csrfToken = this.csrfService.formToken(realm.name, req, res);
      return this.themeRender.render(
        res,
        realm,
        'account',
        'totp-setup',
        {
          pageTitle: serverText('pageTitleTwoFactorEnabled'),
          activated: true,
          error: query['error'] ?? '',
          continueAction: this.enrollmentContinueAction(realm),
          csrfToken,
        },
        req,
      );
    }
    if (totpEnabled) {
      return res.redirect(
        `/realms/${realm.name}/account?info=${encodeURIComponent(serverText('msgTwoFactorAlreadyEnabled'))}`,
      );
    }

    let setup;
    try {
      setup = await this.mfaService.setupTotp(
        user.id,
        realm.name,
        user.username,
      );
    } catch (err) {
      if (enrollmentToken || !(err instanceof ConflictException)) throw err;
      return res.redirect(`/realms/${realm.name}/account/totp-setup`);
    }

    const csrfToken = this.csrfService.formToken(realm.name, req, res);
    this.themeRender.render(
      res,
      realm,
      'account',
      'totp-setup',
      {
        pageTitle: serverText('pageTitleSetUpTwoFactor'),
        qrCodeDataUrl: setup.qrCodeDataUrl,
        secret: setup.secret,
        error: query['error'] ?? '',
        info: query['info'] ?? '',
        csrfToken,
        // During required enrolment there is no account to go back to.
        cancelUrl: enrollmentToken
          ? `/realms/${realm.name}/login`
          : `/realms/${realm.name}/account`,
        smsSetupUrl: SmsOtpService.canEnroll(realm)
          ? `/realms/${realm.name}/account/sms-setup`
          : '',
        emailSetupUrl: (await this.canEnrollEmail(realm, user))
          ? `/realms/${realm.name}/account/email-otp-setup`
          : '',
        // A passkey or security key satisfies required MFA too: offered
        // during required enrolment (signed-in users add passkeys in the
        // account console's Passkeys section).
        securityKeySetupUrl:
          enrollmentToken && webAuthnCountsAsSecondFactor(realm)
            ? `/realms/${realm.name}/account/security-key-setup`
            : '',
      },
      req,
    );
  }

  @Post('totp-setup')
  @UseFilters(HostedMfaErrorFilter)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async handleTotpSetup(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/account/totp-setup');
    const setupUser = await this.getTotpSetupUser(realm, req);
    if (!setupUser) {
      return res.redirect(`/realms/${realm.name}/login`);
    }
    const { user, enrollmentToken } = setupUser;

    if (body['newSecret'] === '1') {
      try {
        await this.mfaService.setupTotp(
          user.id,
          realm.name,
          user.username,
          true,
        );
      } catch (err) {
        if (!(err instanceof ConflictException)) throw err;
      }
      return res.redirect(303, `/realms/${realm.name}/account/totp-setup`);
    }

    const code = body['code'];
    if (!code) {
      return res.redirect(
        `/realms/${realm.name}/account/totp-setup?error=${encodeURIComponent(serverText('msgEnterVerificationCode'))}`,
      );
    }

    const recoveryCodes = await this.mfaService.verifyAndActivateTotp(
      user.id,
      code,
    );
    if (!recoveryCodes) {
      return res.redirect(
        `/realms/${realm.name}/account/totp-setup?error=${encodeURIComponent(serverText('msgInvalidCodeTryAgain'))}`,
      );
    }

    if (enrollmentToken) {
      await this.mfaService.markMfaEnrollmentVerified(enrollmentToken);
    }
    this.recordCredentialEvent(
      realm,
      user.id,
      'UPDATE_CREDENTIAL',
      'totp',
      req,
    );

    // After required enrolment the "Done" button finishes the paused sign-in
    // (a POST, so it carries a fresh CSRF token).
    const csrfToken = enrollmentToken
      ? this.csrfService.formToken(realm.name, req, res)
      : '';
    this.themeRender.render(
      res,
      realm,
      'account',
      'totp-setup',
      {
        pageTitle: serverText('pageTitleTwoFactorEnabled'),
        activated: true,
        recoveryCodes,
        continueAction: enrollmentToken
          ? this.enrollmentContinueAction(realm)
          : '',
        csrfToken,
      },
      req,
    );
  }

  // ─── SMS (text message) second factor ─────────────────────

  /** The phone enrolment in progress for `userId`, from its cookie. */
  private async getSmsEnrollment(
    realm: Realm,
    req: Request,
    userId: string,
  ): Promise<{ token: string; data: SmsEnrollmentData } | null> {
    const token = (req.cookies as Record<string, string | undefined>)?.[
      SMS_ENROLLMENT_COOKIE
    ];
    if (!token) return null;
    const data = await this.smsOtp.getEnrollment(token);
    if (!data || data.userId !== userId || data.realmId !== realm.id) {
      return null;
    }
    return { token, data };
  }

  private clearSmsEnrollmentCookie(realm: Realm, res: Response) {
    res.clearCookie(SMS_ENROLLMENT_COOKIE, { path: `/realms/${realm.name}` });
  }

  private smsSetupRedirect(
    realm: Realm,
    res: Response,
    kind: 'error' | 'info',
    message: string,
  ) {
    return res.redirect(
      `/realms/${realm.name}/account/sms-setup?${kind}=${encodeURIComponent(message)}`,
    );
  }

  @Get('sms-setup')
  @UseFilters(HostedMfaErrorFilter)
  async showSmsSetup(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const setupUser = await this.getTotpSetupUser(realm, req);
    if (!setupUser) {
      return res.redirect(`/realms/${realm.name}/login`);
    }
    const { user, enrollmentToken, enrollmentVerified } = setupUser;
    const query = req.query as Record<string, string>;
    const csrfToken = this.csrfService.formToken(realm.name, req, res);

    if (enrollmentToken && enrollmentVerified) {
      // Activated here but the page was reloaded before "Continue".
      return this.themeRender.render(
        res,
        realm,
        'account',
        'sms-setup',
        {
          pageTitle: serverText('pageTitleSmsEnabled'),
          activated: true,
          continueAction: this.enrollmentContinueAction(realm),
          csrfToken,
        },
        req,
      );
    }

    if (!SmsOtpService.canEnroll(realm)) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgSmsUnavailable'))}`,
      );
    }

    const pending = await this.getSmsEnrollment(realm, req, user.id);
    const currentPhone = await this.smsOtp.getEnrolledPhone(user.id);
    this.themeRender.render(
      res,
      realm,
      'account',
      'sms-setup',
      {
        pageTitle: serverText('pageTitleSms'),
        verifyStep: !!pending?.data.maskedPhone,
        maskedPhone: pending?.data.maskedPhone ?? '',
        currentPhone: currentPhone ? SmsOtpService.maskPhone(currentPhone) : '',
        // Signed-in users confirm their password before adding or changing
        // a phone, so a hijacked session can't plant its own second factor.
        requirePassword: !enrollmentToken && !!user.passwordHash,
        error: query['error'] ?? '',
        info: query['info'] ?? '',
        csrfToken,
        totpSetupUrl: `/realms/${realm.name}/account/totp-setup`,
        cancelUrl: enrollmentToken
          ? `/realms/${realm.name}/login`
          : `/realms/${realm.name}/account`,
      },
      req,
    );
  }

  /**
   * Text a code to the number being added. With `resend` set, texts the
   * number of the enrolment in progress again; otherwise starts a new one
   * (fresh token, so its own guess budget) for the submitted number.
   */
  @Post('sms-setup/send')
  @UseFilters(HostedMfaErrorFilter)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async sendSmsSetupCode(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/account/sms-setup');
    const setupUser = await this.getTotpSetupUser(realm, req);
    if (!setupUser) {
      return res.redirect(`/realms/${realm.name}/login`);
    }
    const { user, enrollmentToken } = setupUser;
    if (!SmsOtpService.canEnroll(realm)) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgSmsUnavailable'))}`,
      );
    }

    let token: string;
    let phone: string | null;
    const pending = await this.getSmsEnrollment(realm, req, user.id);
    if (body['resend'] && pending) {
      token = pending.token;
      phone = this.smsOtp.enrollmentPhone(pending.data);
      if (!phone) {
        return this.smsSetupRedirect(
          realm,
          res,
          'error',
          serverText('msgEnterPhoneAgain'),
        );
      }
    } else {
      phone = SmsOtpService.normalizePhone(body['phone']);
      if (!phone) {
        return this.smsSetupRedirect(
          realm,
          res,
          'error',
          serverText('msgPhoneFormat'),
        );
      }
      if (!enrollmentToken) {
        if (user.passwordHash) {
          const check = await this.checkCurrentPassword(
            realm,
            user,
            body['currentPassword'],
            req,
          );
          if (check !== 'ok') {
            return this.smsSetupRedirect(
              realm,
              res,
              'error',
              check === 'locked'
                ? ACCOUNT_LOCKED_MESSAGE
                : serverText('msgPasswordIncorrect'),
            );
          }
        } else if (
          (await this.mfaService.getEnrolledFactors(user.id)).length > 0
        ) {
          // No password to confirm with: a session alone must not be able to
          // swap or add a factor next to an existing one.
          return this.smsSetupRedirect(
            realm,
            res,
            'error',
            serverText('msgSecondFactorAdminOnly'),
          );
        }
      }
      if (pending) await this.smsOtp.endEnrollment(pending.token);
      token = await this.smsOtp.startEnrollment(user.id, realm.id);
      res.cookie(SMS_ENROLLMENT_COOKIE, token, {
        httpOnly: true,
        secure: true, // session/auth cookies must never traverse plain HTTP (localhost is a secure context)
        sameSite: 'strict',
        maxAge: SMS_ENROLLMENT_TTL_SECONDS * 1000,
        path: `/realms/${realm.name}`,
      });
    }

    try {
      const sent = await this.smsOtp.sendCode({
        realm,
        userId: user.id,
        purpose: 'enroll',
        binding: token,
        phone,
        ip: resolveClientIp(req),
      });
      await this.smsOtp.setEnrollmentPhone(token, phone);
      return this.smsSetupRedirect(
        realm,
        res,
        'info',
        serverText('msgCodeSentTo', sent.maskedPhone),
      );
    } catch (err) {
      if (err instanceof SmsOtpError) {
        return this.smsSetupRedirect(realm, res, 'error', err.message);
      }
      throw err;
    }
  }

  @Post('sms-setup/verify')
  @UseFilters(HostedMfaErrorFilter)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async verifySmsSetupCode(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/account/sms-setup');
    const setupUser = await this.getTotpSetupUser(realm, req);
    if (!setupUser) {
      return res.redirect(`/realms/${realm.name}/login`);
    }
    const { user, enrollmentToken } = setupUser;
    // New phones can't be enrolled once an admin turned SMS MFA off, even if
    // the code was sent before.
    if (!SmsOtpService.canEnroll(realm)) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgSmsUnavailable'))}`,
      );
    }
    const pending = await this.getSmsEnrollment(realm, req, user.id);
    if (!pending) {
      return this.smsSetupRedirect(
        realm,
        res,
        'error',
        serverText('msgCodeExpiredEnterPhone'),
      );
    }

    const result = await this.smsOtp.verifyCode({
      realmId: realm.id,
      userId: user.id,
      purpose: 'enroll',
      binding: pending.token,
      code: body['code'] ?? '',
    });
    if (!result.ok) {
      if (result.reason === 'invalid') {
        return this.smsSetupRedirect(
          realm,
          res,
          'error',
          serverText(
            'msgInvalidCodeAttempts',
            String(result.remainingAttempts),
          ),
        );
      }
      // Locked, expired or already used: this enrolment is over.
      await this.smsOtp.endEnrollment(pending.token);
      this.clearSmsEnrollmentCookie(realm, res);
      return this.smsSetupRedirect(
        realm,
        res,
        'error',
        result.reason === 'locked'
          ? serverText('msgTooManyIncorrectCodesRestart')
          : serverText('msgCodeExpiredEnterPhone'),
      );
    }

    await this.smsOtp.saveEnrolledPhone(user.id, result.phone);
    await this.smsOtp.endEnrollment(pending.token);
    this.clearSmsEnrollmentCookie(realm, res);
    // Recovery codes come with the first factor; adding SMS next to an
    // authenticator app keeps the codes the user already saved.
    const recoveryCodes =
      (await this.mfaService.ensureRecoveryCodes(user.id)) ?? [];
    if (enrollmentToken) {
      await this.mfaService.markMfaEnrollmentVerified(enrollmentToken, 'sms');
    }
    this.recordCredentialEvent(realm, user.id, 'UPDATE_CREDENTIAL', 'sms', req);
    this.logger.log(
      `User ${user.id} enrolled an SMS phone in realm ${realm.name}`,
    );

    const csrfToken = enrollmentToken
      ? this.csrfService.formToken(realm.name, req, res)
      : '';
    return this.themeRender.render(
      res,
      realm,
      'account',
      'sms-setup',
      {
        pageTitle: serverText('pageTitleSmsEnabled'),
        activated: true,
        recoveryCodes,
        continueAction: enrollmentToken
          ? this.enrollmentContinueAction(realm)
          : '',
        csrfToken,
      },
      req,
    );
  }

  @Post('sms-disable')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async handleSmsDisable(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/account');
    const user = await this.getSessionUser(realm, req);
    if (!user) {
      return res.redirect(`/realms/${realm.name}/login`);
    }
    const accountError = (message: string) =>
      res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(message)}`,
      );

    if (await this.mfaService.isMfaPolicyRequired(realm, user.id)) {
      const others = (await this.mfaService.getEnrolledFactors(user.id)).filter(
        (f) => f !== 'sms',
      );
      if (others.length === 0) {
        return accountError(MFA_REQUIRED_MESSAGE);
      }
    }

    // Same bar as turning off the authenticator app: a password is required.
    if (!user.passwordHash) {
      return accountError(serverText('msgSecondFactorAdminOnly'));
    }
    const check = await this.checkCurrentPassword(
      realm,
      user,
      body['currentPassword'],
      req,
    );
    if (check === 'locked') return accountError(ACCOUNT_LOCKED_MESSAGE);
    if (check !== 'ok') return accountError(serverText('msgPasswordIncorrect'));

    await this.mfaService.disableSms(user.id);
    this.recordCredentialEvent(realm, user.id, 'REMOVE_CREDENTIAL', 'sms', req);
    return res.redirect(
      `/realms/${realm.name}/account?success=${encodeURIComponent(serverText('msgSmsTurnedOff'))}`,
    );
  }

  // ─── Email codes as a second factor ─────────────────────

  /** Whether the user can turn email codes on now (realm, address, mail). */
  private async canEnrollEmail(realm: Realm, user: User): Promise<boolean> {
    return (
      realm.emailMfaEnabled &&
      !!this.emailOtp &&
      (await this.emailOtp.canDeliver(realm, user))
    );
  }

  private emailSetupRedirect(
    realm: Realm,
    res: Response,
    kind: 'error' | 'info',
    message: string,
  ) {
    return res.redirect(
      `/realms/${realm.name}/account/email-otp-setup?${kind}=${encodeURIComponent(message)}`,
    );
  }

  private pendingEmailSetup(req: Request): string | null {
    const token = (req.cookies as Record<string, string | undefined>)?.[
      EMAIL_MFA_SETUP_COOKIE
    ];
    return token && /^[A-Za-z0-9_-]{16,128}$/.test(token) ? token : null;
  }

  private clearEmailSetupCookie(realm: Realm, res: Response) {
    res.clearCookie(EMAIL_MFA_SETUP_COOKIE, { path: `/realms/${realm.name}` });
  }

  @Get('email-otp-setup')
  @UseFilters(HostedMfaErrorFilter)
  async showEmailOtpSetup(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const setupUser = await this.getTotpSetupUser(realm, req);
    if (!setupUser) {
      return res.redirect(`/realms/${realm.name}/login`);
    }
    const { user, enrollmentToken, enrollmentVerified } = setupUser;
    const query = req.query as Record<string, string>;
    const csrfToken = this.csrfService.formToken(realm.name, req, res);

    if (enrollmentToken && enrollmentVerified) {
      // Activated here but the page was reloaded before "Continue".
      return this.themeRender.render(
        res,
        realm,
        'account',
        'email-otp-setup',
        {
          pageTitle: serverText('pageTitleEmailMfaEnabled'),
          activated: true,
          continueAction: this.enrollmentContinueAction(realm),
          csrfToken,
        },
        req,
      );
    }
    if (!(await this.canEnrollEmail(realm, user))) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgEmailMfaUnavailable'))}`,
      );
    }

    this.themeRender.render(
      res,
      realm,
      'account',
      'email-otp-setup',
      {
        pageTitle: serverText('pageTitleEmailMfa'),
        verifyStep: !!this.pendingEmailSetup(req),
        maskedEmail: user.email ? EmailOtpService.maskEmail(user.email) : '',
        // Signed-in users confirm their password first, so a hijacked
        // session can't plant a second factor.
        requirePassword: !enrollmentToken && !!user.passwordHash,
        error: query['error'] ?? '',
        info: query['info'] ?? '',
        csrfToken,
        totpSetupUrl: `/realms/${realm.name}/account/totp-setup`,
        cancelUrl: enrollmentToken
          ? `/realms/${realm.name}/login`
          : `/realms/${realm.name}/account`,
      },
      req,
    );
  }

  /**
   * Email a code to the user's verified address. With `resend` set, sends
   * a new code for the enrolment in progress; otherwise starts a new one
   * (after the password, for a signed-in user).
   */
  @Post('email-otp-setup/send')
  @UseFilters(HostedMfaErrorFilter)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async sendEmailOtpSetupCode(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(
      realm.name,
      body,
      req,
      '/account/email-otp-setup',
    );
    const setupUser = await this.getTotpSetupUser(realm, req);
    if (!setupUser) {
      return res.redirect(`/realms/${realm.name}/login`);
    }
    const { user, enrollmentToken } = setupUser;
    if (!(await this.canEnrollEmail(realm, user)) || !this.emailOtp) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgEmailMfaUnavailable'))}`,
      );
    }

    let token = body['resend'] ? this.pendingEmailSetup(req) : null;
    if (!token) {
      if (!enrollmentToken) {
        if (user.passwordHash) {
          const check = await this.checkCurrentPassword(
            realm,
            user,
            body['currentPassword'],
            req,
          );
          if (check !== 'ok') {
            return this.emailSetupRedirect(
              realm,
              res,
              'error',
              check === 'locked'
                ? ACCOUNT_LOCKED_MESSAGE
                : serverText('msgPasswordIncorrect'),
            );
          }
        } else if (
          (await this.mfaService.getEnrolledFactors(user.id)).length > 0
        ) {
          // No password to confirm with: a session alone must not be able
          // to add a factor next to an existing one.
          return this.emailSetupRedirect(
            realm,
            res,
            'error',
            serverText('msgSecondFactorAdminOnly'),
          );
        }
      }
      // A random handle the emailed code is bound to (not a secret: the
      // code is what proves the mailbox).
      token = randomBytes(24).toString('base64url');
      res.cookie(EMAIL_MFA_SETUP_COOKIE, token, {
        httpOnly: true,
        secure: true, // session/auth cookies must never traverse plain HTTP (localhost is a secure context)
        sameSite: 'strict',
        maxAge: EMAIL_MFA_SETUP_TTL_SECONDS * 1000,
        path: `/realms/${realm.name}`,
      });
    }

    try {
      const sent = await this.emailOtp.send({
        realm,
        user,
        binding: emailOtpBinding('enroll', token),
      });
      return this.emailSetupRedirect(
        realm,
        res,
        'info',
        serverText('msgCodeSentTo', sent.maskedEmail),
      );
    } catch (err) {
      if (err instanceof EmailOtpError) {
        return this.emailSetupRedirect(realm, res, 'error', err.message);
      }
      throw err;
    }
  }

  @Post('email-otp-setup/verify')
  @UseFilters(HostedMfaErrorFilter)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async verifyEmailOtpSetupCode(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(
      realm.name,
      body,
      req,
      '/account/email-otp-setup',
    );
    const setupUser = await this.getTotpSetupUser(realm, req);
    if (!setupUser) {
      return res.redirect(`/realms/${realm.name}/login`);
    }
    const { user, enrollmentToken } = setupUser;
    // Not once an admin turned email codes off, even if the code was sent
    // before.
    if (!(await this.canEnrollEmail(realm, user)) || !this.emailOtp) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgEmailMfaUnavailable'))}`,
      );
    }
    const token = this.pendingEmailSetup(req);
    if (!token) {
      return this.emailSetupRedirect(
        realm,
        res,
        'error',
        serverText('msgEmailMfaCodeExpired'),
      );
    }

    const result = await this.emailOtp.verify({
      realmId: realm.id,
      userId: user.id,
      binding: emailOtpBinding('enroll', token),
      code: body['code'],
    });
    if (!result.ok) {
      if (result.reason === 'invalid') {
        return this.emailSetupRedirect(
          realm,
          res,
          'error',
          serverText('msgInvalidCodeTryAgain'),
        );
      }
      // Locked, expired or already used: this enrolment is over.
      this.clearEmailSetupCookie(realm, res);
      return this.emailSetupRedirect(
        realm,
        res,
        'error',
        result.reason === 'locked'
          ? serverText('msgTooManyIncorrectCodesRestart')
          : serverText('msgEmailMfaCodeExpired'),
      );
    }

    await this.mfaService.enableEmail(user.id);
    this.clearEmailSetupCookie(realm, res);
    // Recovery codes come with the first factor.
    const recoveryCodes =
      (await this.mfaService.ensureRecoveryCodes(user.id)) ?? [];
    if (enrollmentToken) {
      await this.mfaService.markMfaEnrollmentVerified(enrollmentToken, 'email');
    }
    this.recordCredentialEvent(
      realm,
      user.id,
      'UPDATE_CREDENTIAL',
      'email',
      req,
    );
    this.logger.log(
      `User ${user.id} turned on email codes in realm ${realm.name}`,
    );

    const csrfToken = enrollmentToken
      ? this.csrfService.formToken(realm.name, req, res)
      : '';
    return this.themeRender.render(
      res,
      realm,
      'account',
      'email-otp-setup',
      {
        pageTitle: serverText('pageTitleEmailMfaEnabled'),
        activated: true,
        recoveryCodes,
        continueAction: enrollmentToken
          ? this.enrollmentContinueAction(realm)
          : '',
        csrfToken,
      },
      req,
    );
  }

  @Post('email-otp-disable')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async handleEmailOtpDisable(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/account');
    const user = await this.getSessionUser(realm, req);
    if (!user) {
      return res.redirect(`/realms/${realm.name}/login`);
    }
    const accountError = (message: string) =>
      res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(message)}`,
      );

    if (await this.mfaService.isMfaPolicyRequired(realm, user.id)) {
      const others = (await this.mfaService.getEnrolledFactors(user.id)).filter(
        (f) => f !== 'email',
      );
      if (others.length === 0) {
        return accountError(MFA_REQUIRED_MESSAGE);
      }
    }

    // Same bar as the other second factors: a password is required.
    if (!user.passwordHash) {
      return accountError(serverText('msgSecondFactorAdminOnly'));
    }
    const check = await this.checkCurrentPassword(
      realm,
      user,
      body['currentPassword'],
      req,
    );
    if (check === 'locked') return accountError(ACCOUNT_LOCKED_MESSAGE);
    if (check !== 'ok') return accountError(serverText('msgPasswordIncorrect'));

    await this.mfaService.disableEmail(user.id);
    this.recordCredentialEvent(
      realm,
      user.id,
      'REMOVE_CREDENTIAL',
      'email',
      req,
    );
    return res.redirect(
      `/realms/${realm.name}/account?success=${encodeURIComponent(serverText('msgEmailMfaTurnedOff'))}`,
    );
  }

  // ─── Security key as the required second factor ─────────

  /**
   * The challenge handle of a security key registered during required-MFA
   * enrolment: a hash of the enrolment token, so the options only answer
   * this paused sign-in (as an enrolment's emailed code does) and the
   * token itself is never stored.
   */
  private securityKeyBinding(enrollmentToken: string): string {
    return `mfa-enroll:${this.crypto.sha256(enrollmentToken)}`;
  }

  private securityKeySetupRedirect(realm: Realm, res: Response) {
    return res.redirect(
      `/realms/${realm.name}/account/security-key-setup?error=${encodeURIComponent(serverText('msgSecurityKeySetupFailed'))}`,
    );
  }

  /**
   * Who registers a security key as the factor a realm or organization
   * requires: only a sign-in paused for required-MFA enrolment, in a realm
   * that counts passkeys as a second factor. A signed-in user adds passkeys
   * in the account console's Passkeys section instead.
   */
  private async securityKeyEnrollment(realm: Realm, req: Request) {
    const setupUser = await this.getTotpSetupUser(realm, req);
    if (!setupUser?.enrollmentToken) return null;
    return { ...setupUser, enrollmentToken: setupUser.enrollmentToken };
  }

  @Get('security-key-setup')
  @UseFilters(HostedMfaErrorFilter)
  async showSecurityKeySetup(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const setupUser = await this.securityKeyEnrollment(realm, req);
    if (!setupUser) {
      return res.redirect(`/realms/${realm.name}/account`);
    }
    const query = req.query as Record<string, string>;
    const csrfToken = this.csrfService.formToken(realm.name, req, res);

    if (setupUser.enrollmentVerified) {
      // Activated here but the page was reloaded before "Continue".
      return this.themeRender.render(
        res,
        realm,
        'account',
        'security-key-setup',
        {
          pageTitle: serverText('pageTitleSecurityKeyEnabled'),
          activated: true,
          continueAction: this.enrollmentContinueAction(realm),
          csrfToken,
        },
        req,
      );
    }
    if (!webAuthnCountsAsSecondFactor(realm)) {
      return res.redirect(
        `/realms/${realm.name}/account/totp-setup?error=${encodeURIComponent(serverText('msgSecurityKeySetupUnavailable'))}`,
      );
    }

    this.themeRender.render(
      res,
      realm,
      'account',
      'security-key-setup',
      {
        pageTitle: serverText('pageTitleSecurityKeySetup'),
        error: query['error'] ?? '',
        csrfToken,
        totpSetupUrl: `/realms/${realm.name}/account/totp-setup`,
        cancelUrl: `/realms/${realm.name}/login`,
      },
      req,
    );
  }

  /**
   * Registration options for the security key of a required-MFA
   * enrolment: the account console's passkey registration, with the
   * challenge bound to this enrolment. JSON for the page's script; a POST
   * with the CSRF token.
   */
  @Post('security-key-setup/options')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async securityKeySetupOptions(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
  ) {
    this.csrfService.assertValid(realm.name, body, req);
    const setupUser = await this.securityKeyEnrollment(realm, req);
    if (!setupUser || !webAuthnCountsAsSecondFactor(realm)) {
      throw new BadRequestException(
        serverText('msgSecurityKeySetupUnavailable'),
      );
    }
    return this.webAuthnService.generateRegistrationOptions(
      setupUser.user,
      realm,
      undefined,
      this.securityKeyBinding(setupUser.enrollmentToken),
    );
  }

  /**
   * The new security key's answer (posted by the page's script as
   * `webauthnResponse`). Once it verifies, the key is the user's second
   * factor: the enrolment is marked done, so "Continue" finishes the sign-in
   * at the MFA level with `amr` `hwk`.
   */
  @Post('security-key-setup')
  @UseFilters(HostedMfaErrorFilter)
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async handleSecurityKeySetup(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(
      realm.name,
      body,
      req,
      '/account/security-key-setup',
    );
    const setupUser = await this.securityKeyEnrollment(realm, req);
    if (!setupUser) {
      return res.redirect(`/realms/${realm.name}/login`);
    }
    if (!webAuthnCountsAsSecondFactor(realm)) {
      return res.redirect(
        `/realms/${realm.name}/account/totp-setup?error=${encodeURIComponent(serverText('msgSecurityKeySetupUnavailable'))}`,
      );
    }
    const { user, enrollmentToken } = setupUser;

    const response = parseRegistrationAnswer(body['webauthnResponse']);
    if (!response) return this.securityKeySetupRedirect(realm, res);
    try {
      await this.webAuthnService.verifyRegistration(
        user,
        realm,
        response,
        undefined,
        undefined,
        this.securityKeyBinding(enrollmentToken),
      );
    } catch (err) {
      this.logger.warn(
        `Security key enrolment failed for user ${user.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return this.securityKeySetupRedirect(realm, res);
    }

    // Recovery codes come with the first factor.
    const recoveryCodes =
      (await this.mfaService.ensureRecoveryCodes(user.id)) ?? [];
    await this.mfaService.markMfaEnrollmentVerified(
      enrollmentToken,
      'webauthn',
    );
    this.recordCredentialEvent(
      realm,
      user.id,
      'UPDATE_CREDENTIAL',
      'webauthn',
      req,
    );
    this.logger.log(
      `User ${user.id} set up a security key for required MFA in realm ${realm.name}`,
    );

    const csrfToken = this.csrfService.formToken(realm.name, req, res);
    return this.themeRender.render(
      res,
      realm,
      'account',
      'security-key-setup',
      {
        pageTitle: serverText('pageTitleSecurityKeyEnabled'),
        activated: true,
        recoveryCodes,
        continueAction: this.enrollmentContinueAction(realm),
        csrfToken,
      },
      req,
    );
  }

  private enrollmentContinueAction(realm: Realm): string {
    return `/realms/${realm.name}/mfa-enrollment/continue`;
  }

  @Post('totp-disable')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async handleTotpDisable(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/account');
    const user = await this.getSessionUser(realm, req);
    if (!user) {
      return res.redirect(`/realms/${realm.name}/login`);
    }

    // A user the realm or an organization requires MFA of may not be left
    // without a second factor; removing the app is fine while another
    // factor (SMS) remains.
    if (await this.mfaService.isMfaPolicyRequired(realm, user.id)) {
      const others = (await this.mfaService.getEnrolledFactors(user.id)).filter(
        (f) => f !== 'totp',
      );
      if (others.length === 0) {
        return res.redirect(
          `/realms/${realm.name}/account?error=${encodeURIComponent(MFA_REQUIRED_MESSAGE)}`,
        );
      }
    }

    const currentPassword = body['currentPassword'];
    if (!currentPassword || !user.passwordHash) {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgPasswordRequiredDisable2fa'))}`,
      );
    }

    const check = await this.checkCurrentPassword(
      realm,
      user,
      currentPassword,
      req,
    );
    if (check !== 'ok') {
      return res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(check === 'locked' ? ACCOUNT_LOCKED_MESSAGE : serverText('msgPasswordIncorrect'))}`,
      );
    }

    await this.mfaService.disableTotp(user.id);
    this.recordCredentialEvent(
      realm,
      user.id,
      'REMOVE_CREDENTIAL',
      'totp',
      req,
    );

    res.redirect(
      `/realms/${realm.name}/account?success=${encodeURIComponent(serverText('msgTwoFactorDisabled'))}`,
    );
  }

  // ─── DATA EXPORT ─────────────────────────────────────────

  @Get('data-export')
  async getDataExport(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const user = await this.getSessionUser(realm, req);
    if (!user) {
      return res.redirect(`/realms/${realm.name}/login`);
    }

    try {
      const exportData = await this.dataExportService.exportUserDataAsJson(
        user.id,
      );
      res.setHeader('Content-Type', 'application/json');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="user-data-export-${user.username}-${Date.now()}.json"`,
      );
      res.send(exportData);
    } catch {
      res.redirect(
        `/realms/${realm.name}/account?error=${encodeURIComponent(serverText('msgExportFailed'))}`,
      );
    }
  }

  // ─── ACCOUNT DELETION ──────────────────────────────────

  @Get('delete-account')
  async showDeleteAccount(
    @CurrentRealm() realm: Realm,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const user = await this.getSessionUser(realm, req);
    if (!user) {
      return res.redirect(`/realms/${realm.name}/login`);
    }

    const query = req.query as Record<string, string>;
    const deletionStatus = await this.accountDeletionService.getDeletionStatus(
      user.id,
    );

    const csrfToken = this.csrfService.formToken(realm.name, req, res);
    this.themeRender.render(
      res,
      realm,
      'account',
      'delete-account',
      {
        pageTitle: serverText('pageTitleDeleteAccount'),
        deletionStatus,
        error: query['error'] ?? '',
        success: query['success'] ?? '',
        csrfToken,
      },
      req,
    );
  }

  @Post('delete-account')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async requestDeleteAccount(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(
      realm.name,
      body,
      req,
      '/account/delete-account',
    );
    const user = await this.getSessionUser(realm, req);
    if (!user) {
      return res.redirect(`/realms/${realm.name}/login`);
    }

    const currentPassword = body['currentPassword'];
    if (!currentPassword || !user.passwordHash) {
      return res.redirect(
        `/realms/${realm.name}/account/delete-account?error=${encodeURIComponent(serverText('msgPasswordRequiredDelete'))}`,
      );
    }

    const check = await this.checkCurrentPassword(
      realm,
      user,
      currentPassword,
      req,
    );
    if (check !== 'ok') {
      return res.redirect(
        `/realms/${realm.name}/account/delete-account?error=${encodeURIComponent(check === 'locked' ? ACCOUNT_LOCKED_MESSAGE : serverText('msgPasswordIncorrect'))}`,
      );
    }

    try {
      const gracePeriodDays = realm.deletionGracePeriodDays ?? 14;
      await this.accountDeletionService.requestDeletion(
        user.id,
        gracePeriodDays,
      );
      res.redirect(
        `/realms/${realm.name}/account/delete-account?success=${encodeURIComponent(serverText('msgDeletionRequested', gracePeriodDays))}`,
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : serverText('msgDeletionRequestFailed');
      res.redirect(
        `/realms/${realm.name}/account/delete-account?error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Post('cancel-delete-account')
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  async cancelDeleteAccount(
    @CurrentRealm() realm: Realm,
    @Body() body: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.csrfService.assertValid(realm.name, body, req, '/account');
    const user = await this.getSessionUser(realm, req);
    if (!user) {
      return res.redirect(`/realms/${realm.name}/login`);
    }

    const currentPassword = body['currentPassword'];
    if (!currentPassword || !user.passwordHash) {
      return res.redirect(
        `/realms/${realm.name}/account/delete-account?error=${encodeURIComponent(serverText('msgPasswordRequiredCancelDeletion'))}`,
      );
    }

    const check = await this.checkCurrentPassword(
      realm,
      user,
      currentPassword,
      req,
    );
    if (check !== 'ok') {
      return res.redirect(
        `/realms/${realm.name}/account/delete-account?error=${encodeURIComponent(check === 'locked' ? ACCOUNT_LOCKED_MESSAGE : serverText('msgPasswordIncorrect'))}`,
      );
    }

    try {
      await this.accountDeletionService.cancelDeletion(user.id);
      res.redirect(
        `/realms/${realm.name}/account/delete-account?success=${encodeURIComponent(serverText('msgDeletionCancelled'))}`,
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : serverText('msgDeletionCancelFailed');
      res.redirect(
        `/realms/${realm.name}/account/delete-account?error=${encodeURIComponent(message)}`,
      );
    }
  }
}
