import { emailEquals, writeWithUniqueEmail } from './user-email.js';
import {
  Injectable,
  ConflictException,
  NotFoundException,
  BadRequestException,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import {
  EMAIL_VERIFICATION_TTL_SECONDS,
  VerificationService,
} from '../verification/verification.service.js';
import { EmailService } from '../email/email.service.js';
import { PasswordPolicyService } from '../password-policy/password-policy.service.js';
import { ThemeEmailService } from '../theme/theme-email.service.js';
import { userLocaleProblem } from '../theme/i18n.service.js';
import { BruteForceService } from '../brute-force/brute-force.service.js';
import { ConsentService } from '../consent/consent.service.js';
import { CreateUserDto } from './dto/create-user.dto.js';
import { UpdateUserDto } from './dto/update-user.dto.js';
import type { Realm } from '@prisma/client';
import { SessionsService } from '../sessions/sessions.service.js';
import { revokeRefreshToken } from '../sessions/revoke-refresh-token.js';
import { OrganizationHomeRealmService } from '../organizations/organization-home-realm.service.js';
import { compositeAncestorIds } from '../roles/effective-roles.js';
import { parseAttributeQuery } from './user-search.js';
import {
  LdapWriteService,
  ldapWriteFailed,
  type CreatedLdapEntry,
} from '../user-federation/ldap-write.service.js';

/** The admin users list's filters; every one given must match. */
export interface UserListFilters {
  /** Any of username, email, first or last name. */
  search?: string;
  username?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  /** Custom attributes, `key:value` pairs (see parseAttributeQuery). */
  q?: string;
  /** Holders of this role: a realm role, or a role of `roleClient`. */
  role?: string;
  /** The client (client_id or id) whose role `role` names. */
  roleClient?: string;
  /** Direct members of this group, by id or name. */
  group?: string;
  /**
   * Text filters match the whole value (ignoring case) instead of a part of
   * it. Applies to search, username, email, firstName, lastName and q.
   */
  exact?: boolean;
}

const USER_SELECT = {
  id: true,
  realmId: true,
  username: true,
  email: true,
  emailVerified: true,
  firstName: true,
  lastName: true,
  enabled: true,
  locale: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly verificationService: VerificationService,
    private readonly emailService: EmailService,
    private readonly config: ConfigService,
    private readonly passwordPolicyService: PasswordPolicyService,
    private readonly themeEmail: ThemeEmailService,
    private readonly bruteForceService: BruteForceService,
    private readonly consentService: ConsentService,
    private readonly sessions: SessionsService,
    @Optional()
    private readonly organizations?: OrganizationHomeRealmService,
    @Optional()
    private readonly ldapWrite?: LdapWriteService,
  ) {}

  /**
   * The user's link to an LDAP provider, for the write-back (WRITABLE
   * providers); null for a local user.
   */
  private async federationRef(userId: string) {
    const ref = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        federationLink: true,
        federationExternalId: true,
      },
    });
    return ref?.federationLink ? ref : null;
  }

  async create(realm: Realm, dto: CreateUserDto) {
    if (dto.locale) assertRealmLocale(realm, dto.locale);
    const existing = await this.prisma.user.findUnique({
      where: {
        realmId_username: { realmId: realm.id, username: dto.username },
      },
    });
    if (existing) {
      throw new ConflictException(
        `User '${dto.username}' already exists in realm '${realm.name}'`,
      );
    }

    if (dto.email) {
      const emailTaken = await this.prisma.user.findFirst({
        where: {
          realmId: realm.id,
          email: emailEquals(dto.email),
        },
      });
      if (emailTaken) {
        throw new ConflictException(`Email '${dto.email}' is already in use`);
      }
    }

    let passwordHash: string | undefined;
    if (dto.password) {
      // Validate password against realm policy
      const validation = await this.passwordPolicyService.validate(
        realm,
        dto.password,
      );
      if (!validation.valid) {
        throw new BadRequestException(validation.errors.join('. '));
      }

      passwordHash = await this.crypto.hashPassword(dto.password);
    }

    // A realm whose WRITABLE LDAP provider syncs registrations: the entry
    // is created first (with the password, kept only there) and the user
    // linked to it; if LDAP refuses, no user is created.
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
          },
          dto.password,
          dto.temporary,
        )) ?? null;
    } catch (err) {
      throw ldapWriteFailed(err);
    }
    if (entry) passwordHash = undefined;

    let user;
    try {
      user = await writeWithUniqueEmail(
        this.prisma,
        realm.id,
        dto.email,
        () => new ConflictException(`Email '${dto.email}' is already in use`),
        (db) =>
          db.user.create({
            data: {
              realmId: realm.id,
              username: dto.username,
              email: dto.email,
              firstName: dto.firstName,
              lastName: dto.lastName,
              enabled: dto.enabled,
              emailVerified: dto.email === null ? false : dto.emailVerified,
              locale: dto.locale || undefined,
              passwordHash,
              passwordChangedAt: passwordHash ? new Date() : undefined,
              passwordChangeRequired:
                dto.password && dto.temporary ? true : undefined,
              ...(entry
                ? {
                    federationLink: entry.federationId,
                    federationExternalId: entry.externalId,
                  }
                : {}),
            },
            select: USER_SELECT,
          }),
      );
    } catch (error) {
      await entry?.undo();
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const target = (error.meta?.target as string[]) ?? [];
        if (target.includes('email')) {
          throw new ConflictException(`Email '${dto.email}' is already in use`);
        }
        throw new ConflictException(
          `User '${dto.username}' already exists in realm '${realm.name}'`,
        );
      }
      throw error;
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

    // An address the admin marks verified, in an organization's verified
    // domain, makes the user a member where the organization auto-assigns.
    await this.organizations?.autoAssignUserByEmailDomain(realm.id, user);

    // Send verification email if user has email and SMTP is configured
    if (user.email) {
      this.sendVerificationEmail(realm, user.id, user.email).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Failed to send verification email: ${message}`);
      });
    }

    return user;
  }

  async sendVerificationEmail(realm: Realm, userId: string, email: string) {
    const configured = await this.emailService.isConfigured(realm.name);
    if (!configured) return;

    const rawToken = await this.verificationService.createEmailToken(
      userId,
      email,
      'email_verification',
      EMAIL_VERIFICATION_TTL_SECONDS,
    );
    if (!rawToken) return;
    const baseUrl = this.config.get<string>(
      'BASE_URL',
      'http://localhost:3000',
    );
    const verifyUrl = `${baseUrl}/realms/${realm.name}/verify-email?token=${rawToken}`;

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
  }

  async findAll(
    realm: Realm,
    skip: number,
    take: number,
    filters?: UserListFilters,
  ) {
    const { search, username, email, firstName, lastName, exact } =
      filters ?? {};
    // Case-insensitive, a part of the value or (exact) all of it.
    const text = (value: string) =>
      exact
        ? { equals: value, mode: 'insensitive' as const }
        : { contains: value, mode: 'insensitive' as const };

    // Build field-level filter conditions. Each provided param narrows the
    // result set.
    const fieldFilters: Prisma.UserWhereInput[] = [];
    if (username) fieldFilters.push({ username: text(username) });
    if (email) fieldFilters.push({ email: text(email) });
    if (firstName) fieldFilters.push({ firstName: text(firstName) });
    if (lastName) fieldFilters.push({ lastName: text(lastName) });

    // Custom attributes: every pair must match one of the user's values.
    for (const { key, value } of parseAttributeQuery(filters?.q)) {
      fieldFilters.push({
        attributes: {
          some: {
            attribute: { realmId: realm.id, name: key },
            value: text(value),
          },
        },
      });
    }

    if (filters?.role) {
      const holders = await this.roleHolderFilter(
        realm,
        filters.role,
        filters.roleClient,
      );
      if (!holders) return { users: [], total: 0 };
      fieldFilters.push(holders);
    }

    if (filters?.group) {
      const group = await this.prisma.group.findFirst({
        where: {
          realmId: realm.id,
          OR: [{ id: filters.group }, { name: filters.group }],
        },
        select: { id: true },
      });
      if (!group) return { users: [], total: 0 };
      fieldFilters.push({ userGroups: { some: { groupId: group.id } } });
    }

    // `search` performs an OR across all text fields so a caller can supply a
    // single term and match any of them.
    const searchFilter: Prisma.UserWhereInput | undefined = search
      ? {
          OR: [
            { username: text(search) },
            { email: text(search) },
            { firstName: text(search) },
            { lastName: text(search) },
          ],
        }
      : undefined;

    const where: Prisma.UserWhereInput = {
      realmId: realm.id,
      ...(fieldFilters.length > 0 ? { AND: fieldFilters } : {}),
      ...(searchFilter ?? {}),
    };

    return this.listUsers(where, skip, take);
  }

  async findRoleUsers(
    realm: Realm,
    roleName: string,
    skip: number,
    take: number,
    effective: boolean,
  ) {
    const holders = await this.roleHolderFilter(
      realm,
      roleName,
      undefined,
      effective,
    );
    if (!holders)
      throw new NotFoundException(`Realm role '${roleName}' not found`);
    return this.listUsers({ realmId: realm.id, ...holders }, skip, take);
  }

  private async listUsers(
    where: Prisma.UserWhereInput,
    skip: number,
    take: number,
  ) {
    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: USER_SELECT,
        skip,
        take,
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.user.count({ where }),
    ]);
    return { users, total };
  }

  /**
   * The users who hold role `roleName` (a realm role, or a role of client
   * `roleClient`) as tokens see it: assigned directly or through a role that
   * contains it, to them or to a group they are in or below. Null when there
   * is no such role.
   */
  private async roleHolderFilter(
    realm: Realm,
    roleName: string,
    roleClient: string | undefined,
    effective = true,
  ): Promise<Prisma.UserWhereInput | null> {
    let clientDbId: string | null = null;
    if (roleClient) {
      const client =
        (await this.prisma.client.findFirst({
          where: { realmId: realm.id, clientId: roleClient },
          select: { id: true },
        })) ??
        (await this.prisma.client.findFirst({
          where: { realmId: realm.id, id: roleClient },
          select: { id: true },
        }));
      if (!client) return null;
      clientDbId = client.id;
    }
    const role = await this.prisma.role.findFirst({
      where: { realmId: realm.id, clientId: clientDbId, name: roleName },
      select: { id: true },
    });
    if (!role) return null;
    if (!effective) return { userRoles: { some: { roleId: role.id } } };

    // Every role that grants it, then every group that has one of those
    // roles, and those groups' descendants (members inherit them).
    const roleIds = [...(await compositeAncestorIds(this.prisma, [role.id]))];
    const groupIds = new Set(
      (
        await this.prisma.groupRole.findMany({
          where: { roleId: { in: roleIds }, group: { realmId: realm.id } },
          select: { groupId: true },
        })
      ).map((gr) => gr.groupId),
    );
    let frontier = [...groupIds];
    while (frontier.length > 0) {
      const children = await this.prisma.group.findMany({
        where: { realmId: realm.id, parentId: { in: frontier } },
        select: { id: true },
      });
      frontier = children.map((c) => c.id).filter((id) => !groupIds.has(id));
      for (const id of frontier) groupIds.add(id);
    }

    return {
      OR: [
        { userRoles: { some: { roleId: { in: roleIds } } } },
        ...(groupIds.size > 0
          ? [{ userGroups: { some: { groupId: { in: [...groupIds] } } } }]
          : []),
      ],
    };
  }

  async findById(realm: Realm, userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, realmId: realm.id },
      select: { ...USER_SELECT, passwordChangeRequired: true },
    });
    if (!user) {
      throw new NotFoundException(`User not found`);
    }
    return {
      ...user,
      passwordChangeRequired: user.passwordChangeRequired === true,
    };
  }

  async update(realm: Realm, userId: string, dto: UpdateUserDto) {
    const user = await this.findById(realm, userId);
    // A saved language the realm no longer offers stays as it is when the
    // form sends it back unchanged; a new value must be one it offers.
    if (dto.locale && dto.locale !== user.locale) {
      assertRealmLocale(realm, dto.locale);
    }

    if (dto.email && dto.email !== user.email) {
      const emailTaken = await this.prisma.user.findFirst({
        where: {
          realmId: realm.id,
          id: { not: user.id },
          email: emailEquals(dto.email),
        },
      });
      if (emailTaken) {
        throw new ConflictException(`Email '${dto.email}' is already in use`);
      }
    }

    // A user of a WRITABLE LDAP provider: the mapped attributes are written
    // to LDAP first; if LDAP refuses, nothing changes here.
    const ref = this.ldapWrite ? await this.federationRef(userId) : null;
    if (ref) {
      const fields: Record<string, string | null> = {};
      for (const key of ['email', 'firstName', 'lastName'] as const) {
        if (dto[key] !== undefined && dto[key] !== user[key]) {
          fields[key] = dto[key] || null;
        }
      }
      if (Object.keys(fields).length) {
        try {
          await this.ldapWrite!.writeProfile(ref, { fields });
        } catch (err) {
          throw ldapWriteFailed(err);
        }
      }
    }

    const updated = await writeWithUniqueEmail(
      this.prisma,
      realm.id,
      dto.email !== user.email ? dto.email : undefined,
      () => new ConflictException(`Email '${dto.email}' is already in use`),
      (db) =>
        db.user.update({
          where: { id: userId },
          data: {
            email: dto.email,
            firstName: dto.firstName,
            lastName: dto.lastName,
            enabled: dto.enabled,
            ...(dto.enabled === undefined ? {} : { federationDisabled: null }),
            emailVerified: dto.email === null ? false : dto.emailVerified,
            // '' clears the saved language.
            locale: dto.locale === '' ? null : dto.locale,
          },
          select: USER_SELECT,
        }),
      userId,
    );

    // Disabling a user signs them out everywhere, as SCIM deactivation does:
    // every session ends and its refresh tokens (offline ones included) are
    // revoked. Refusing them only while the user is disabled would let an
    // offline token work again, for up to offlineTokenLifespan, the moment
    // the user is re-enabled.
    if (dto.enabled === false && user.enabled) {
      await this.sessions.revokeAllUserSessions(realm, userId);
    }

    // An address that is verified now and was not (or is new): auto-assign.
    if (
      updated.emailVerified &&
      (!user.emailVerified || updated.email !== user.email)
    ) {
      await this.organizations?.autoAssignUserByEmailDomain(realm.id, updated);
    }

    return updated;
  }

  async remove(realm: Realm, userId: string) {
    await this.findById(realm, userId);
    // A user of a provider that syncs registrations: their entry is
    // deleted first; if LDAP refuses, the user is kept.
    const ref = this.ldapWrite ? await this.federationRef(userId) : null;
    if (ref) {
      try {
        await this.ldapWrite!.deleteEntry(ref);
      } catch (err) {
        throw ldapWriteFailed(err);
      }
    }
    // End the user's sessions first, rather than leaving them to the delete's
    // cascade: that also tells the apps they were used with (back-channel
    // logout) and ends a master realm user's admin console tokens.
    await this.sessions.revokeAllUserSessions(realm, userId);
    await this.prisma.user.delete({ where: { id: userId } });
  }

  async setPassword(
    realm: Realm,
    userId: string,
    password: string,
    temporary = false,
  ) {
    const user = await this.findById(realm, userId);
    // The hash being replaced, for the password history.
    const previous = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true, passwordAlgorithm: true },
    });

    // Validate against realm password policy
    const validation = await this.passwordPolicyService.validate(
      realm,
      password,
    );
    if (!validation.valid) {
      throw new BadRequestException(validation.errors.join('. '));
    }

    // A user of a WRITABLE LDAP provider: the password is set in LDAP (the
    // only place it is checked), never stored here. If LDAP refuses it,
    // nothing changes.
    const ref = this.ldapWrite ? await this.federationRef(userId) : null;
    if (ref && temporary) {
      throw new BadRequestException(
        'Temporary passwords are available only for local accounts',
      );
    }
    if (ref && (await this.ldapWrite!.writableProvider(ref))) {
      try {
        await this.ldapWrite!.writePassword(ref, password);
      } catch (err) {
        throw ldapWriteFailed(err);
      }
      if (user.passwordChangeRequired) {
        await this.prisma.user.update({
          where: { id: userId },
          data: { passwordChangeRequired: null },
        });
      }
      await this.sessions.revokeAllUserSessions(realm, userId);
      await this.bruteForceService.resetFailures(realm.id, userId);
      return;
    }

    // Check password history
    if (realm.passwordHistoryCount > 0) {
      const inHistory = await this.passwordPolicyService.checkHistory(
        userId,
        realm.id,
        password,
        realm.passwordHistoryCount,
      );
      if (inHistory) {
        throw new BadRequestException(
          'Password was used recently. Choose a different password.',
        );
      }
    }

    const passwordHash = await this.crypto.hashPassword(password);
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash,
        passwordChangedAt: new Date(),
        passwordChangeRequired: temporary || null,
      },
    });

    // An admin setting the password is a credential reset: whoever signed in
    // with the old one is signed out everywhere, offline sessions included
    // (as for the user's own reset by email, ASVS 5.0 V7.4.3).
    await this.sessions.revokeAllUserSessions(realm, userId);

    // Unlock brute-force locked account and clear failure records
    await this.bruteForceService.resetFailures(realm.id, userId);

    // Record password history, with the replaced hash if it was not in it
    // yet (an imported password, say).
    await this.passwordPolicyService.recordHistory(
      userId,
      realm.id,
      passwordHash,
      realm.passwordHistoryCount,
      previous,
    );
  }

  async getOfflineSessions(realm: Realm, userId: string) {
    await this.findById(realm, userId);
    const tokens = await this.prisma.refreshToken.findMany({
      where: { session: { userId }, isOffline: true, revoked: false },
      include: {
        session: { select: { id: true, userId: true, createdAt: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return tokens
      .filter((t) => t.session !== null)
      .map((t) => ({
        id: t.id,
        sessionId: t.session.id,
        sessionStarted: t.session.createdAt,
        expiresAt: t.expiresAt,
        createdAt: t.createdAt,
      }));
  }

  async revokeOfflineSession(realm: Realm, userId: string, tokenId: string) {
    await this.findById(realm, userId);
    const token = await this.prisma.refreshToken.findFirst({
      where: { id: tokenId, session: { userId }, isOffline: true },
    });
    if (!token) {
      throw new NotFoundException('Offline session not found');
    }
    await revokeRefreshToken(this.prisma, token);
  }

  /**
   * Get all consents for a user in the realm.
   */
  async getUserConsents(realm: Realm, userId: string) {
    await this.findById(realm, userId);
    const consents = await this.prisma.userConsent.findMany({
      where: { userId },
      include: {
        client: {
          select: {
            id: true,
            clientId: true,
            name: true,
            description: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return consents.map((consent) => ({
      id: consent.id,
      clientId: consent.clientId,
      clientName: consent.client?.name ?? consent.client?.clientId ?? 'Unknown',
      scopes: consent.scopes,
      createdAt: consent.createdAt,
      updatedAt: consent.updatedAt,
    }));
  }

  /**
   * Revoke a user's stored consents. With no `clientIdOrUuid`, revokes every
   * client the user has granted to (after-compromise lockout). With a
   * `clientIdOrUuid`, revokes only that pairing. Each revocation is logged
   * to `UserConsentHistory` by `ConsentService.revokeConsent`.
   */
  async revokeUserConsents(
    realm: Realm,
    userId: string,
    clientIdOrUuid?: string,
  ): Promise<{ revoked: number }> {
    await this.findById(realm, userId);

    if (clientIdOrUuid) {
      const client = await this.prisma.client.findFirst({
        where: {
          realmId: realm.id,
          OR: [{ id: clientIdOrUuid }, { clientId: clientIdOrUuid }],
        },
        select: { id: true },
      });
      if (!client) {
        throw new NotFoundException(`Client '${clientIdOrUuid}' not found`);
      }
      const existing = await this.prisma.userConsent.findUnique({
        where: { userId_clientId: { userId, clientId: client.id } },
        select: { id: true },
      });
      await this.consentService.revokeConsent(realm.id, userId, client.id);
      return { revoked: existing ? 1 : 0 };
    }

    const all = await this.prisma.userConsent.findMany({
      where: { userId },
      select: { clientId: true },
    });
    const refused = await this.prisma.userConsentHistory.groupBy({
      by: ['clientId'],
      where: { userId, action: 'updated', scopes: { isEmpty: true } },
    });
    const ids = new Set([...all, ...refused].map((c) => c.clientId));
    for (const id of ids) {
      await this.consentService.revokeConsent(realm.id, userId, id);
    }
    return { revoked: all.length };
  }

  /**
   * Get consent history for a user, newest first: skip `first` entries and
   * return at most `max` (the controller validates both). The response keeps
   * its `page` and `pageSize` fields: the 1-based page `first` falls on
   * and `max`.
   */
  async getUserConsentHistory(
    realm: Realm,
    userId: string,
    options?: { first?: number; max?: number },
  ) {
    await this.findById(realm, userId);

    const limit = Math.min(Math.max(options?.max ?? 20, 1), 100);
    const skip = Math.max(options?.first ?? 0, 0);
    const page = Math.floor(skip / limit) + 1;

    const [rows, total] = await Promise.all([
      this.prisma.userConsentHistory.findMany({
        where: { userId },
        include: {
          client: { select: { id: true, clientId: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.userConsentHistory.count({ where: { userId } }),
    ]);

    const history = rows.map((entry) => ({
      id: entry.id,
      clientId: entry.clientId,
      clientName: entry.client?.name ?? entry.client?.clientId ?? 'Unknown',
      action: entry.action,
      scopes: entry.scopes,
      policyVersion: entry.policyVersion,
      ipAddress: entry.ipAddress,
      userAgent: entry.userAgent,
      metadata: entry.metadata,
      createdAt: entry.createdAt,
    }));

    return { history, total, page, pageSize: limit };
  }
}

/** 400 when `locale` is not one of the realm's languages. */
function assertRealmLocale(realm: Realm, locale: string): void {
  const problem = userLocaleProblem(locale, realm);
  if (problem) throw new BadRequestException(problem);
}
