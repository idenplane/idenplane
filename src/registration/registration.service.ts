import { isDeepStrictEqual } from 'node:util';
import {
  registrationFields,
  registrationValues,
  validateDefinition,
} from './registration-fields.js';
import { emailEquals, writeWithUniqueEmail } from '../users/user-email.js';
import { findUserByEmail } from '../login/login-identifier.js';
import { emailDomain } from '../common/utils/email-domain.util.js';
import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { LoginEventType } from '../events/event-types.js';
import {
  EMAIL_VERIFICATION_TTL_SECONDS,
  VerificationService,
} from '../verification/verification.service.js';
import { EmailService } from '../email/email.service.js';
import { ThemeEmailService } from '../theme/theme-email.service.js';
import { PasswordPolicyService } from '../password-policy/password-policy.service.js';
import { WebhooksService } from '../webhooks/webhooks.service.js';
import { CaptchaService } from '../captcha/captcha.service.js';
import { OrganizationHomeRealmService } from '../organizations/organization-home-realm.service.js';
import {
  RegisterDto,
  ApproveRegistrationDto,
  RejectRegistrationDto,
} from './dto/register.dto.js';
import {
  CreateRegistrationFieldDto,
  UpdateRegistrationFieldDto,
} from './dto/registration-field.dto.js';
import type { Realm } from '@prisma/client';
import {
  LdapWriteService,
  ldapWriteFailed,
  type CreatedLdapEntry,
} from '../user-federation/ldap-write.service.js';

const PENDING_REGISTRATION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export interface PendingRegistration {
  id: string;
  username: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  enabled: boolean;
  createdAt: Date;
  attributes: Record<string, string>;
}

@Injectable()
export class RegistrationService {
  private readonly logger = new Logger(RegistrationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly verificationService: VerificationService,
    private readonly emailService: EmailService,
    private readonly themeEmail: ThemeEmailService,
    private readonly passwordPolicyService: PasswordPolicyService,
    private readonly webhooksService: WebhooksService,
    private readonly captchaService: CaptchaService,
    private readonly config: ConfigService,
    @Optional()
    private readonly organizations?: OrganizationHomeRealmService,
    @Optional() private readonly ldapWrite?: LdapWriteService,
  ) {}

  /**
   * Register a new user. The realm's CAPTCHA, when enabled, is verified
   * before anything is looked up or created; the provider is the realm's,
   * never the caller's.
   */
  async register(
    realm: Realm,
    dto: RegisterDto,
    options: { remoteIp?: string } = {},
  ): Promise<{
    userId: string;
    requiresApproval: boolean;
    emailSent: boolean;
  }> {
    // Check if registration is allowed
    if (!realm.registrationAllowed) {
      throw new ForbiddenException(
        'Self-registration is disabled for this realm',
      );
    }

    await this.captchaService.verifyForRealm(realm, dto.captchaToken, {
      action: 'register',
      remoteIp: options.remoteIp,
    });

    // Validate email domain if restrictions are configured
    if (realm.allowedEmailDomains && realm.allowedEmailDomains.length > 0) {
      const domain = emailDomain(dto.email);
      if (
        !domain ||
        !realm.allowedEmailDomains.map((d) => d.toLowerCase()).includes(domain)
      ) {
        throw new BadRequestException(
          `Email domain '${domain}' is not allowed for self-registration`,
        );
      }
    }

    // Check if username already exists
    const existingUsername = await this.prisma.user.findUnique({
      where: {
        realmId_username: { realmId: realm.id, username: dto.username },
      },
    });
    if (existingUsername) {
      throw new ConflictException(
        `Username '${dto.username}' is already taken`,
      );
    }

    // Check if email already exists
    if (dto.email) {
      const existingEmail = await this.prisma.user.findFirst({
        where: {
          realmId: realm.id,
          email: emailEquals(dto.email),
        },
      });
      if (existingEmail) {
        throw new ConflictException(`Email '${dto.email}' is already in use`);
      }
    }

    // Validate password against realm policy
    const validation = await this.passwordPolicyService.validate(
      realm,
      dto.password,
    );
    if (!validation.valid) {
      throw new BadRequestException(validation.errors.join('. '));
    }

    const values = registrationValues(
      await this.getEnabledRegistrationFields(realm),
      dto.attributes ?? {},
    );

    // Check password history
    const requiresApproval = realm.registrationApprovalRequired;
    const userEnabled = !requiresApproval;

    // A realm whose WRITABLE LDAP provider syncs registrations: the entry
    // is created first, with the password (kept only there).
    let entry: CreatedLdapEntry | null;
    try {
      entry =
        (await this.ldapWrite?.createEntry(
          realm.id,
          {
            username: dto.username,
            email: dto.email,
            firstName: dto.firstName,
            lastName: dto.lastName,
            custom: values.custom,
          },
          dto.password,
        )) ?? null;
    } catch (err) {
      throw ldapWriteFailed(err);
    }
    const passwordHash = entry
      ? null
      : await this.crypto.hashPassword(dto.password);

    let user;
    try {
      user = await writeWithUniqueEmail(
        this.prisma,
        realm.id,
        dto.email,
        () => new ConflictException(`Email '${dto.email}' is already in use`),
        async (db) =>
          db.user.create({
            data: {
              realmId: realm.id,
              ...(await values.userData(db)),
              username: dto.username,
              email: dto.email,
              firstName: dto.firstName,
              lastName: dto.lastName,
              enabled: userEnabled,
              passwordHash,
              passwordChangedAt: passwordHash ? new Date() : null,
              emailVerified: !realm.requireEmailVerification, // Skip verification if disabled in realm
              ...(entry
                ? {
                    federationLink: entry.federationId,
                    federationExternalId: entry.externalId,
                  }
                : {}),
            },
          }),
      );
    } catch (err) {
      await entry?.undo();
      throw err;
    }

    // Record password history
    if (passwordHash && realm.passwordHistoryCount > 0) {
      await this.passwordPolicyService.recordHistory(
        user.id,
        realm.id,
        passwordHash,
        realm.passwordHistoryCount,
      );
    }

    let emailSent = false;

    // Send email verification if required
    if (realm.requireEmailVerification && user.email) {
      emailSent = await this.sendVerificationEmail(realm, user.id, user.email);
    }

    // If approval required, notify admins and dispatch webhook
    if (requiresApproval) {
      // Dispatch webhook for pending registration
      await this.webhooksService.dispatchEvent({
        realmId: realm.id,
        eventType: 'user.approval_pending',
        payload: {
          userId: user.id,
          username: user.username,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          createdAt: user.createdAt.toISOString(),
        },
      });

      this.logger.log(
        `Registration pending approval: ${user.username} (realm: ${realm.name})`,
      );
    } else {
      // Normal registration - dispatch webhook
      await this.webhooksService.dispatchEvent({
        realmId: realm.id,
        eventType: 'user.registered',
        payload: {
          userId: user.id,
          username: user.username,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          createdAt: user.createdAt.toISOString(),
        },
      });

      // Send welcome email if SMTP configured
      if (user.email) {
        this.sendWelcomeEmail(realm, user.email, user.username).catch(
          (err: unknown) => {
            this.logger.warn(
              `Failed to send welcome email: ${(err as Error).message}`,
            );
          },
        );
      }
    }

    return { userId: user.id, requiresApproval, emailSent };
  }

  /**
   * Send email verification to a user
   */
  /**
   * Emails a verification link. `{ resend: true }` (a user asking again)
   * sends nothing if a link went out less than a minute ago; the result
   * says whether one was sent.
   */
  async sendVerificationEmail(
    realm: Realm,
    userId: string,
    email: string,
    opts: { resend?: boolean; linkSuffix?: string } = {},
  ): Promise<boolean> {
    const configured = await this.emailService.isConfigured(realm.name);
    if (!configured) {
      this.logger.warn(
        `SMTP not configured for realm "${realm.name}", skipping verification email`,
      );
      return false;
    }

    const rawToken = await this.verificationService.createEmailToken(
      userId,
      email,
      'email_verification',
      EMAIL_VERIFICATION_TTL_SECONDS,
      opts.resend ? 60 : 0,
    );
    if (!rawToken) return false;
    const baseUrl = this.config.get<string>(
      'BASE_URL',
      'http://localhost:3000',
    );
    const verifyUrl = `${baseUrl}/realms/${realm.name}/verify-email?token=${rawToken}${opts.linkSuffix ?? ''}`;

    const locale = await this.themeEmail.localeFor(realm, { userId });
    const subject = this.themeEmail.getSubject(
      realm,
      'verifyEmailSubject',
      locale,
    );
    const html = this.themeEmail.renderEmail(
      realm,
      'verify-email',
      { verifyUrl },
      locale,
    );

    await this.emailService.sendEmail(realm.name, email, subject, html);
    this.logger.log(
      `Verification email sent to ${email} (realm: ${realm.name})`,
    );
    return true;
  }

  /**
   * Send welcome email after successful registration
   */
  async sendWelcomeEmail(
    realm: Realm,
    email: string,
    username: string,
  ): Promise<void> {
    const configured = await this.emailService.isConfigured(realm.name);
    if (!configured) return;

    const locale = await this.themeEmail.localeFor(realm, { email });
    const subject = this.themeEmail.getSubject(realm, 'welcomeSubject', locale);
    const html = this.themeEmail.renderEmail(
      realm,
      'welcome',
      { username },
      locale,
    );

    await this.emailService.sendEmail(realm.name, email, subject, html);
  }

  /**
   * Verify email with token
   */
  async verifyEmail(
    realm: Realm,
    token: string,
  ): Promise<{ success: boolean; userId?: string }> {
    const verified = await this.verificationService.confirmEmail(
      token,
      realm.id,
    );
    if (!verified) return { success: false };

    // A proven address in an organization's verified domain makes the user
    // a member, where the organization auto-assigns members.
    await this.organizations?.autoAssignUserByEmailDomain(realm.id, verified);

    return { success: true, userId: verified.id };
  }

  /**
   * Resend verification email
   */
  async resendVerificationEmail(
    realm: Realm,
    email: string,
    linkSuffix?: string,
  ): Promise<{ sent: boolean }> {
    const user = await findUserByEmail(this.prisma, realm.id, email);
    if (!user?.email || user.emailVerified) return { sent: false };

    try {
      const sent = await this.sendVerificationEmail(
        realm,
        user.id,
        user.email,
        {
          resend: true,
          linkSuffix,
        },
      );
      return { sent };
    } catch (err) {
      this.logger.warn(
        `Could not resend verification email in realm "${realm.name}": ${(err as Error).message}`,
      );
      return { sent: false };
    }
  }

  /**
   * Get pending registrations for admin
   */
  async getPendingRegistrations(
    realm: Realm,
    skip = 0,
    take = 20,
  ): Promise<{ users: PendingRegistration[]; total: number }> {
    const since = new Date(Date.now() - PENDING_REGISTRATION_WINDOW_MS);
    // Disabling an existing user deletes their sessions. Check for a prior
    // sign-in too. Login events have no Prisma relation to User, so look up
    // only recent disabled accounts with a matching event in this realm.
    const formerUsers = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT u.id FROM users u
      WHERE u.realm_id = ${realm.id} AND NOT u.enabled AND u.created_at >= ${since}
        AND EXISTS (
          SELECT 1 FROM login_events e
          WHERE e.realm_id = u.realm_id AND e.user_id = u.id
            AND e.type = ${LoginEventType.LOGIN}
        )`;
    const where = {
      realmId: realm.id,
      enabled: false,
      createdAt: { gte: since },
      sessions: { none: {} },
      loginSessions: { none: {} },
      proxySessions: { none: {} },
      id: { notIn: formerUsers.map((user) => user.id) },
    };
    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: {
          id: true,
          username: true,
          email: true,
          firstName: true,
          lastName: true,
          enabled: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.user.count({ where }),
    ]);

    // Get custom attributes for each user
    const usersWithAttributes = await Promise.all(
      users.map(async (user) => {
        const attributes = await this.prisma.userAttribute.findMany({
          where: { userId: user.id },
          include: { attribute: { select: { name: true } } },
        });
        return {
          ...user,
          attributes: attributes.reduce(
            (acc, attr) => {
              acc[attr.attribute.name] = attr.value;
              return acc;
            },
            {} as Record<string, string>,
          ),
        };
      }),
    );

    return { users: usersWithAttributes, total };
  }

  /**
   * Approve a pending registration
   */
  async approveRegistration(
    realm: Realm,
    userId: string,
    dto: ApproveRegistrationDto,
  ): Promise<{ success: boolean; note?: string }> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId: realm.id, enabled: false },
    });

    if (!user) {
      throw new NotFoundException('Pending registration not found');
    }

    // Enable the user
    await this.prisma.user.update({
      where: { id: userId },
      data: { enabled: true },
    });

    // If email verification is required but not done, send verification email
    if (realm.requireEmailVerification && !user.emailVerified && user.email) {
      await this.sendVerificationEmail(realm, user.id, user.email);
    } else if (!realm.requireEmailVerification || user.emailVerified) {
      // Send welcome email if email is already verified or verification is disabled
      if (user.email) {
        await this.sendWelcomeEmail(realm, user.email, user.username);
      }
    }

    // Dispatch webhook
    await this.webhooksService.dispatchEvent({
      realmId: realm.id,
      eventType: 'user.approved',
      payload: {
        userId: user.id,
        username: user.username,
        email: user.email,
        approvedBy: 'admin',
        approvedAt: new Date().toISOString(),
        note: dto.note,
      },
    });

    this.logger.log(
      `Registration approved for ${user.username} (realm: ${realm.name})`,
    );

    return { success: true, note: dto.note };
  }

  /**
   * Reject a pending registration
   */
  async rejectRegistration(
    realm: Realm,
    userId: string,
    dto: RejectRegistrationDto,
  ): Promise<{ success: boolean }> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId: realm.id, enabled: false },
    });

    if (!user) {
      throw new NotFoundException('Pending registration not found');
    }

    // A user of a provider that syncs registrations: their entry goes
    // first; if LDAP refuses, the registration is kept.
    if (user.federationLink && this.ldapWrite) {
      try {
        await this.ldapWrite.deleteEntry(user);
      } catch (err) {
        throw ldapWriteFailed(err);
      }
    }

    // Delete the user
    await this.prisma.user.delete({
      where: { id: userId },
    });

    // Dispatch webhook
    await this.webhooksService.dispatchEvent({
      realmId: realm.id,
      eventType: 'user.rejected',
      payload: {
        userId,
        username: user.username,
        email: user.email,
        rejectedAt: new Date().toISOString(),
        reason: dto.reason,
      },
    });

    this.logger.log(
      `Registration rejected for ${user.username} (realm: ${realm.name})`,
    );

    return { success: true };
  }

  // ─── Registration Fields CRUD ──────────────────────────────────

  async createRegistrationField(realm: Realm, dto: CreateRegistrationFieldDto) {
    validateDefinition(dto);
    return this.prisma.registrationField.create({
      data: {
        realmId: realm.id,
        name: dto.name,
        displayName: dto.displayName,
        type: dto.type ?? 'text',
        required: dto.required ?? false,
        placeholder: dto.placeholder,
        helpText: dto.helpText,
        options: dto.options ?? [],
        validationPattern: dto.validationPattern,
        defaultValue: dto.defaultValue,
        sortOrder: dto.sortOrder ?? 0,
        enabled: dto.enabled ?? true,
      },
    });
  }

  async getRegistrationFields(realm: Realm) {
    return this.prisma.registrationField.findMany({
      where: { realmId: realm.id },
      orderBy: { sortOrder: 'asc' },
    });
  }

  async getEnabledRegistrationFields(realm: Realm) {
    return registrationFields(this.prisma, realm.id);
  }

  async updateRegistrationField(
    realm: Realm,
    fieldId: string,
    dto: UpdateRegistrationFieldDto,
  ) {
    const existing = await this.prisma.registrationField.findFirst({
      where: { id: fieldId, realmId: realm.id },
    });

    if (!existing) {
      throw new NotFoundException('Registration field not found');
    }

    // A full console PUT can repeat every legacy value when only disabling.
    // Omitted DTO properties must not mask stored constraints on other edits.
    const changes = Object.entries(dto).filter(
      ([, value]) => value !== undefined,
    );
    const onlyDisabling =
      dto.enabled === false &&
      changes.every(([key, value]) => {
        const current = existing[key as keyof UpdateRegistrationFieldDto];
        return (
          key === 'enabled' ||
          isDeepStrictEqual(value, current) ||
          (current === null && value === '')
        );
      });
    if (!onlyDisabling)
      validateDefinition({ ...existing, ...Object.fromEntries(changes) });
    return this.prisma.registrationField.update({
      where: { id: fieldId },
      data: {
        displayName: dto.displayName,
        type: dto.type,
        required: dto.required,
        placeholder: dto.placeholder,
        helpText: dto.helpText,
        options: dto.options,
        validationPattern: dto.validationPattern,
        defaultValue: dto.defaultValue,
        sortOrder: dto.sortOrder,
        enabled: dto.enabled,
      },
    });
  }

  async deleteRegistrationField(realm: Realm, fieldId: string): Promise<void> {
    const existing = await this.prisma.registrationField.findFirst({
      where: { id: fieldId, realmId: realm.id },
    });

    if (!existing) {
      throw new NotFoundException('Registration field not found');
    }

    await this.prisma.$transaction(async (db) => {
      // Do not let a deleted field reappear through its backing definition.
      await db.customAttribute.updateMany({
        where: {
          realmId: realm.id,
          name: existing.name,
          showOnRegistration: true,
        },
        data: { showOnRegistration: false },
      });
      await db.registrationField.delete({ where: { id: fieldId } });
    });
  }
}
