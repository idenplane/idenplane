import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { Prisma, type Realm, type User } from '@prisma/client';
import { isEmail } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { notIdleWhere } from '../sessions/session-lifetime.js';
import {
  enabledCategories,
  consentChoices,
  portalChoices,
} from '../consent/consent-preferences.js';
import { ConsentService } from '../consent/consent.service.js';
import { EventsService } from '../events/events.service.js';
import { LoginEventType } from '../events/event-types.js';
import { EmailService } from '../email/email.service.js';
import { ThemeEmailService } from '../theme/theme-email.service.js';
import { serverText } from '../theme/server-messages.js';
import { emailDomain } from '../common/utils/email-domain.util.js';
import { isPrivateIp } from '../common/utils/private-ip.util.js';
import { geoLookup } from '../common/geoip/geo-lookup.js';
import { geoIpProvider } from '../common/geoip/ip-api.js';
import { describeUserAgent } from './user-agent.util.js';
import { OrganizationHomeRealmService } from '../organizations/organization-home-realm.service.js';
import { LdapWriteService } from '../user-federation/ldap-write.service.js';

/** The `PendingAction` type of an email change waiting for its link. */
export const EMAIL_CHANGE_ACTION = 'email_change';
/** How long the link in the confirmation email works. */
export const EMAIL_CHANGE_TTL_MINUTES = 30;
/** One confirmation email per user per minute, as for other emailed links. */
const EMAIL_CHANGE_COOLDOWN_SECONDS = 60;
/** At most this many sessions of each kind are listed. */
const MAX_LISTED_SESSIONS = 100;
const MAX_CACHED_LOCATIONS = 1_000;

interface EmailChangeData {
  userId: string;
  realmId: string;
  email: string;
  previousEmail: string | null;
}

/** Who asked, for the event and the consent history. */
export interface RequestContext {
  ipAddress?: string;
  userAgent?: string;
}

export interface AccountSessionView {
  id: string;
  type: 'sso' | 'oauth';
  current: boolean;
  browser: string | null;
  os: string | null;
  ipAddress: string | null;
  location: string | null;
  /** The application of an OAuth session (its name, else its client_id). */
  clientName: string | null;
  offline: boolean;
  createdAt: Date;
  lastActiveAt: Date;
}

export interface AccountApplicationView {
  /** The client's id (uuid), as the revoke form posts it. */
  id: string;
  name: string;
  description: string | null;
  scopes: string[];
  grantedAt: Date;
  categories: ReturnType<typeof portalChoices>;
}

export interface LinkedAccountView {
  id: string;
  provider: string;
  externalUsername: string | null;
  linkedAt: Date;
  canUnlink: boolean;
}

/** An identity provider the user can link an account of. */
export interface LinkableProviderView {
  alias: string;
  name: string;
}

export type EmailChangeResult = { ok: true } | { ok: false; error: string };

export type EmailConfirmResult =
  { ok: true; userId: string; email: string } | { ok: false; error: string };

/**
 * What the account console lets a signed-in user do about their own
 * sessions, applications, email address and linked accounts. Every method
 * takes the user from the caller's session and only ever reads or changes
 * rows of that user in that realm.
 */
@Injectable()
export class AccountPortalService {
  private readonly logger = new Logger(AccountPortalService.name);
  private readonly locations = new Map<string, string | null>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly sessions: SessionsService,
    private readonly consents: ConsentService,
    private readonly events: EventsService,
    private readonly emailService: EmailService,
    private readonly config: ConfigService,
    @Optional() private readonly themeEmail?: ThemeEmailService,
    @Optional() private readonly homeRealm?: OrganizationHomeRealmService,
    @Optional() private readonly ldapWrite?: LdapWriteService,
  ) {}

  // ─── Sessions ─────────────────────────────────────────────

  /**
   * The user's SSO (browser) and OAuth (application) sessions that are
   * still running, the caller's own (`currentTokenHash`) first.
   */
  async listSessions(
    realm: Realm,
    userId: string,
    currentTokenHash?: string,
  ): Promise<AccountSessionView[]> {
    const now = new Date();
    const [sso, oauth] = await Promise.all([
      this.prisma.loginSession.findMany({
        where: {
          userId,
          realmId: realm.id,
          expiresAt: { gt: now },
          ...notIdleWhere(realm, now),
        },
        select: {
          id: true,
          tokenHash: true,
          ipAddress: true,
          userAgent: true,
          createdAt: true,
          lastActivityAt: true,
        },
        orderBy: { lastActivityAt: 'desc' },
        take: MAX_LISTED_SESSIONS,
      }),
      this.prisma.session.findMany({
        where: { userId, user: { realmId: realm.id }, expiresAt: { gt: now } },
        select: {
          id: true,
          clientId: true,
          ipAddress: true,
          userAgent: true,
          createdAt: true,
          refreshTokens: {
            select: { createdAt: true, isOffline: true },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
        orderBy: { createdAt: 'desc' },
        take: MAX_LISTED_SESSIONS,
      }),
    ]);

    const clientIds = [
      ...new Set(oauth.map((s) => s.clientId).filter((c) => c !== null)),
    ];
    const clients =
      clientIds.length > 0
        ? await this.prisma.client.findMany({
            where: { realmId: realm.id, clientId: { in: clientIds } },
            select: { clientId: true, name: true },
          })
        : [];
    const clientName = new Map(
      clients.map((c) => [c.clientId, c.name || c.clientId]),
    );

    const ips = [
      ...new Set(
        [...sso, ...oauth].map((s) => s.ipAddress).filter((ip) => ip !== null),
      ),
    ];
    const located = new Map(
      await Promise.all(
        ips.map(async (ip) => [ip, await this.locate(ip)] as const),
      ),
    );

    const views: AccountSessionView[] = [
      ...sso.map((s) => ({
        id: s.id,
        type: 'sso' as const,
        current: !!currentTokenHash && s.tokenHash === currentTokenHash,
        ...describeUserAgent(s.userAgent),
        ipAddress: s.ipAddress,
        location: s.ipAddress ? (located.get(s.ipAddress) ?? null) : null,
        clientName: null,
        offline: false,
        createdAt: s.createdAt,
        lastActiveAt: s.lastActivityAt,
      })),
      ...oauth.map((s) => {
        const latest = s.refreshTokens[0];
        return {
          id: s.id,
          type: 'oauth' as const,
          current: false,
          ...describeUserAgent(s.userAgent),
          ipAddress: s.ipAddress,
          location: s.ipAddress ? (located.get(s.ipAddress) ?? null) : null,
          clientName: s.clientId
            ? (clientName.get(s.clientId) ?? s.clientId)
            : null,
          offline: latest?.isOffline ?? false,
          createdAt: s.createdAt,
          // A refresh issues a new refresh token: the newest says when the
          // application last used the session.
          lastActiveAt: latest?.createdAt ?? s.createdAt,
        };
      }),
    ];
    return views.sort(
      (a, b) =>
        Number(b.current) - Number(a.current) ||
        b.lastActiveAt.getTime() - a.lastActiveAt.getTime(),
    );
  }

  /**
   * Ends one of the user's sessions. `current` when it was the caller's own
   * SSO session (the caller then signs the browser out), `not_found` when the
   * user has no such session: another user's session is never touched.
   */
  async signOutSession(
    realm: Realm,
    userId: string,
    sessionId: string,
    type: string,
    currentTokenHash: string | undefined,
    context: RequestContext,
  ): Promise<'signed_out' | 'current' | 'not_found'> {
    let current = false;
    if (type === 'sso') {
      const session = await this.prisma.loginSession.findFirst({
        where: { id: sessionId, userId, realmId: realm.id },
        select: { tokenHash: true },
      });
      if (!session) return 'not_found';
      await this.prisma.loginSession.deleteMany({
        where: { id: sessionId, userId, realmId: realm.id },
      });
      current = !!currentTokenHash && session.tokenHash === currentTokenHash;
    } else if (type === 'oauth') {
      const session = await this.prisma.session.findFirst({
        where: { id: sessionId, userId, user: { realmId: realm.id } },
        select: { id: true },
      });
      if (!session) return 'not_found';
      try {
        // Revokes its refresh tokens and tells its clients (back-channel).
        await this.sessions.revokeSession(realm, sessionId, 'oauth');
      } catch (err) {
        if (err instanceof NotFoundException) return 'not_found';
        throw err;
      }
    } else {
      return 'not_found';
    }
    void this.events.recordLoginEvent({
      realmId: realm.id,
      userId,
      sessionId,
      type: LoginEventType.LOGOUT,
      ipAddress: context.ipAddress,
      details: { via: 'account_console', sessionType: type },
    });
    return current ? 'current' : 'signed_out';
  }

  /**
   * Signs the user out everywhere but this browser: every other SSO session
   * and every OAuth session, offline ones included (their refresh tokens are
   * revoked and their clients told), as a password change does.
   */
  async signOutOtherSessions(
    realm: Realm,
    userId: string,
    currentTokenHash: string | undefined,
    context: RequestContext,
  ): Promise<void> {
    await this.sessions.revokeAllUserSessions(realm, userId, {
      keepLoginSessionTokenHash: currentTokenHash,
    });
    void this.events.recordLoginEvent({
      realmId: realm.id,
      userId,
      type: LoginEventType.LOGOUT,
      ipAddress: context.ipAddress,
      details: { via: 'account_console', otherSessions: true },
    });
  }

  /**
   * "City, Country" of an address, when the operator turned geo-IP on
   * (`GEOIP_PROVIDER`). Never for a private address, never throws, and an
   * address is looked up once per process.
   */
  private async locate(ip: string): Promise<string | null> {
    if (geoIpProvider() === 'none' || isPrivateIp(ip)) return null;
    if (this.locations.has(ip)) return this.locations.get(ip) ?? null;
    let location: string | null = null;
    try {
      const answer = await geoLookup(ip, 'status,city,country');
      if (answer?.status === 'success') {
        location =
          [answer.city, answer.country].filter(Boolean).join(', ') || null;
      }
    } catch (err) {
      this.logger.debug(`Geo-IP lookup failed: ${(err as Error).message}`);
    }
    if (this.locations.size >= MAX_CACHED_LOCATIONS) this.locations.clear();
    this.locations.set(ip, location);
    return location;
  }

  // ─── Applications ─────────────────────────────────────────

  /** The clients of this realm the user has granted consent to. */
  async listApplications(
    realm: Realm,
    userId: string,
  ): Promise<AccountApplicationView[]> {
    const consents = await this.prisma.userConsent.findMany({
      where: { userId, client: { realmId: realm.id } },
      select: {
        scopes: true,
        updatedAt: true,
        client: {
          select: { id: true, clientId: true, name: true, description: true },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
    const categories = consents.length
      ? await enabledCategories(this.prisma, realm.id)
      : [];
    return consents.map((c) => ({
      categories: portalChoices(consentChoices(categories, c.scopes)),
      id: c.client.id,
      name: c.client.name || c.client.clientId,
      description: c.client.description,
      scopes: c.scopes,
      grantedAt: c.updatedAt,
    }));
  }

  /**
   * Revokes the user's consent to a client (recorded in the consent
   * history) and signs them out of it: its refresh tokens, offline ones
   * included, and its sessions end. Null when the user has not granted the
   * client anything; otherwise the client's display name.
   */
  async revokeApplication(
    realm: Realm,
    userId: string,
    clientUuid: string,
    context: RequestContext,
    categoryId?: string,
  ): Promise<string | null> {
    const consent = await this.prisma.userConsent.findFirst({
      where: { userId, clientId: clientUuid, client: { realmId: realm.id } },
      select: { client: { select: { clientId: true, name: true } } },
    });
    if (!consent) return null;
    const application = consent.client.name || consent.client.clientId;
    let label = application;
    if (categoryId !== undefined) {
      const category = await this.consents.withdrawCategory(
        realm.id,
        userId,
        clientUuid,
        categoryId,
        context,
      );
      if (category === false) return null;
      label = application + ' / ' + category;
    } else
      await this.consents.revokeConsent(realm.id, userId, clientUuid, {
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        metadata: { source: 'account_console' },
      });
    const ended = await this.sessions.revokeUserClientSessions(
      realm,
      userId,
      consent.client.clientId,
    );
    void this.events.recordLoginEvent({
      realmId: realm.id,
      userId,
      type: LoginEventType.REVOKE_GRANT,
      clientId: consent.client.clientId,
      ipAddress: context.ipAddress,
      details: {
        via: 'account_console',
        sessionsEnded: ended,
        ...(categoryId && { categoryId }),
      },
    });
    return label;
  }

  // ─── Email address ────────────────────────────────────────

  /**
   * Why the user cannot change their email address here, or null. A user
   * federated from a READ_ONLY LDAP provider gets their address from the
   * directory (it would be overwritten); one of a WRITABLE provider may,
   * confirming with their directory password, and the confirmed address
   * is written to LDAP. A user without a password has nothing to confirm
   * the change with, and a session alone must not be enough to move the
   * account's recovery address.
   */
  async emailChangeBlocked(user: User): Promise<string | null> {
    if (user.federationLink) {
      return (await this.directoryManaged(user))
        ? null
        : serverText('msgEmailChangeFederated');
    }
    if (!user.passwordHash) return serverText('msgEmailChangeAdminOnly');
    return null;
  }

  /** Whether the user's profile and password live in a WRITABLE provider. */
  async directoryManaged(user: User): Promise<boolean> {
    return (
      !!user.federationLink &&
      !!this.ldapWrite &&
      !!(await this.ldapWrite.writableProvider(user))
    );
  }

  /**
   * Checks the password of a user of a WRITABLE provider with a bind as
   * them (they have no local one); false for anyone else.
   */
  async verifyDirectoryPassword(
    user: User,
    password: string,
  ): Promise<boolean> {
    if (!(await this.directoryManaged(user))) return false;
    return this.ldapWrite!.verifyPassword(user, password);
  }

  /**
   * Checks an address the user typed: well-formed, not their current one,
   * in the realm's `allowedEmailDomains`. Returns the address (trimmed) or
   * the error to show.
   */
  checkNewEmail(
    realm: Realm,
    user: User,
    input: string | undefined,
  ): { email: string } | { error: string } {
    const email = (input ?? '').trim();
    if (!email || email.length > 254 || !isEmail(email)) {
      return { error: serverText('msgEmailChangeInvalid') };
    }
    if (user.email && user.email.toLowerCase() === email.toLowerCase()) {
      return { error: serverText('msgEmailChangeSame') };
    }
    if (!this.domainAllowed(realm, email)) {
      return {
        error: serverText(
          'msgEmailChangeDomain',
          realm.allowedEmailDomains.join(', '),
        ),
      };
    }
    return { email };
  }

  private domainAllowed(realm: Realm, email: string): boolean {
    const allowed = realm.allowedEmailDomains ?? [];
    if (allowed.length === 0) return true;
    const domain = emailDomain(email);
    return !!domain && allowed.some((d) => d.toLowerCase() === domain);
  }

  /**
   * Whether another account of the realm already has this address, or has
   * it as its username (it signs in with it): compared without case, as
   * sign-in by email address does.
   */
  private async addressTaken(
    realmId: string,
    userId: string,
    email: string,
  ): Promise<boolean> {
    const other = await this.prisma.user.findFirst({
      where: {
        realmId,
        id: { not: userId },
        OR: [
          { email: { equals: email, mode: 'insensitive' } },
          { username: { equals: email, mode: 'insensitive' } },
        ],
      },
      select: { id: true },
    });
    return !!other;
  }

  /** The change waiting for its link, if any. */
  async pendingEmailChange(
    userId: string,
  ): Promise<{ email: string; expiresAt: Date } | null> {
    const action = await this.prisma.pendingAction.findFirst({
      where: {
        type: EMAIL_CHANGE_ACTION,
        data: { path: ['userId'], equals: userId },
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!action) return null;
    const data = action.data as unknown as EmailChangeData;
    return { email: data.email, expiresAt: action.expiresAt };
  }

  /**
   * Sends a single-use link to the new address (`checkNewEmail` first, and
   * the caller has checked the user's password). The address changes only
   * when the link is opened (`confirmEmailChange`). A new request replaces
   * the previous one.
   *
   * An address another account already has is not told apart: the answer
   * is the same and nothing is sent, so the form cannot be used to find out
   * who has an account.
   */
  async requestEmailChange(
    realm: Realm,
    user: User,
    email: string,
    context: RequestContext,
  ): Promise<EmailChangeResult> {
    const recent = await this.prisma.pendingAction.findFirst({
      where: {
        type: EMAIL_CHANGE_ACTION,
        data: { path: ['userId'], equals: user.id },
        createdAt: {
          gt: new Date(Date.now() - EMAIL_CHANGE_COOLDOWN_SECONDS * 1000),
        },
      },
      select: { createdAt: true },
    });
    if (recent) {
      const wait = Math.max(
        1,
        Math.ceil(
          (recent.createdAt.getTime() +
            EMAIL_CHANGE_COOLDOWN_SECONDS * 1000 -
            Date.now()) /
            1000,
        ),
      );
      return { ok: false, error: serverText('msgWaitBeforeLink', wait) };
    }
    if (
      !this.themeEmail ||
      !(await this.emailService.isConfigured(realm.name))
    ) {
      return { ok: false, error: serverText('msgEmailChangeUnavailable') };
    }

    if (await this.addressTaken(realm.id, user.id, email)) {
      this.logger.log(
        `Email change for user ${user.id} not sent: the address belongs to another account`,
      );
      return { ok: true };
    }

    await this.deletePendingEmailChanges(user.id);
    const rawToken = this.crypto.generateSecret(32);
    const data: EmailChangeData = {
      userId: user.id,
      realmId: realm.id,
      email,
      previousEmail: user.email,
    };
    const action = await this.prisma.pendingAction.create({
      data: {
        tokenHash: this.crypto.sha256(rawToken),
        type: EMAIL_CHANGE_ACTION,
        data: data as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + EMAIL_CHANGE_TTL_MINUTES * 60 * 1000),
      },
    });

    try {
      const baseUrl = this.config.get<string>(
        'BASE_URL',
        'http://localhost:3000',
      );
      const confirmUrl = `${baseUrl}/realms/${realm.name}/account/email/confirm?token=${rawToken}`;
      const locale = await this.themeEmail.localeFor(realm, {
        locale: user.locale ?? null,
      });
      const html = this.themeEmail.renderEmail(
        realm,
        'email-change',
        {
          username: user.username,
          confirmUrl,
          minutes: EMAIL_CHANGE_TTL_MINUTES,
        },
        locale,
      );
      await this.emailService.sendEmail(
        realm.name,
        email,
        this.themeEmail.getSubject(realm, 'emailChangeSubject', locale),
        html,
      );
    } catch (err) {
      this.logger.warn(
        `Failed to send the email change link for user ${user.id}: ${(err as Error).message}`,
      );
      await this.prisma.pendingAction
        .deleteMany({ where: { id: action.id } })
        .catch(() => undefined);
      return { ok: false, error: serverText('msgEmailChangeUnavailable') };
    }

    void this.events.recordLoginEvent({
      realmId: realm.id,
      userId: user.id,
      type: LoginEventType.SEND_UPDATE_EMAIL,
      ipAddress: context.ipAddress,
      details: { email },
    });
    return { ok: true };
  }

  /**
   * Opens the link: the token is used up whatever happens next, and must be
   * this realm's, unexpired, for an enabled user whose address is still the
   * one it was requested from. The realm's rules are checked again (they or
   * other accounts may have changed since). The address is then the user's,
   * verified; a user whose username was their address gets the new one as
   * username too, so they keep signing in with their address. The old
   * address is told.
   */
  async confirmEmailChange(
    realm: Realm,
    rawToken: string | undefined,
    context: RequestContext,
  ): Promise<EmailConfirmResult> {
    const invalid = {
      ok: false as const,
      error: serverText('msgEmailChangeLinkInvalid'),
    };
    if (!rawToken) return invalid;
    const action = await this.prisma.pendingAction.findUnique({
      where: { tokenHash: this.crypto.sha256(rawToken) },
    });
    if (!action || action.type !== EMAIL_CHANGE_ACTION) return invalid;
    const data = action.data as unknown as EmailChangeData;
    if (data.realmId !== realm.id) return invalid;
    // Single use: only the request that deletes it may go on.
    const { count } = await this.prisma.pendingAction.deleteMany({
      where: { id: action.id },
    });
    if (count === 0 || action.expiresAt < new Date()) return invalid;

    const user = await this.prisma.user.findFirst({
      where: { id: data.userId, realmId: realm.id },
    });
    if (!user || !user.enabled) return invalid;
    if ((user.email ?? null) !== (data.previousEmail ?? null)) return invalid;
    if (user.federationLink && !(await this.directoryManaged(user))) {
      return { ok: false, error: serverText('msgEmailChangeFederated') };
    }
    if (!this.domainAllowed(realm, data.email)) {
      return {
        ok: false,
        error: serverText(
          'msgEmailChangeDomain',
          realm.allowedEmailDomains.join(', '),
        ),
      };
    }
    const taken = {
      ok: false as const,
      error: serverText('msgEmailChangeTaken'),
    };
    if (await this.addressTaken(realm.id, user.id, data.email)) return taken;

    // A federated user keeps the directory's username.
    const usernameFollows =
      !user.federationLink &&
      !!user.email &&
      user.username.toLowerCase() === user.email.toLowerCase();
    // A user of a WRITABLE provider: the address goes to LDAP first (when
    // a mapper maps it); if LDAP refuses, it does not change here.
    if (user.federationLink) {
      try {
        await this.ldapWrite!.writeProfile(user, {
          fields: { email: data.email },
        });
      } catch (err) {
        this.logger.warn(
          `Email change of user ${user.id} not written to LDAP: ${(err as Error).message}`,
        );
        return { ok: false, error: serverText('msgDirectoryUpdateFailed') };
      }
    }
    try {
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          email: data.email,
          emailVerified: true,
          ...(usernameFollows ? { username: data.email } : {}),
        },
      });
    } catch (err) {
      // Another account took the address (or username) meanwhile.
      if ((err as { code?: string }).code === 'P2002') return taken;
      throw err;
    }
    await this.deletePendingEmailChanges(user.id);

    void this.events.recordLoginEvent({
      realmId: realm.id,
      userId: user.id,
      type: LoginEventType.UPDATE_EMAIL,
      ipAddress: context.ipAddress,
      details: {
        previousEmail: user.email,
        email: data.email,
        usernameChanged: usernameFollows,
      },
    });
    if (user.email) {
      void this.sendEmailChangedNotice(realm, user, user.email, data.email);
    }
    return { ok: true, userId: user.id, email: data.email };
  }

  /** Links nobody opened: their rows go once they have expired. */
  @Interval(600_000)
  async cleanupExpiredEmailChanges(): Promise<void> {
    try {
      await this.prisma.pendingAction.deleteMany({
        where: { type: EMAIL_CHANGE_ACTION, expiresAt: { lt: new Date() } },
      });
    } catch (err) {
      this.logger.warn(
        `Failed to clean up expired email changes: ${(err as Error).message}`,
      );
    }
  }

  private async deletePendingEmailChanges(userId: string): Promise<void> {
    await this.prisma.pendingAction.deleteMany({
      where: {
        type: EMAIL_CHANGE_ACTION,
        data: { path: ['userId'], equals: userId },
      },
    });
  }

  /** Best effort: tells the old address its account moved to another one. */
  private async sendEmailChangedNotice(
    realm: Realm,
    user: User,
    oldEmail: string,
    newEmail: string,
  ): Promise<void> {
    if (!this.themeEmail) return;
    try {
      const locale = await this.themeEmail.localeFor(realm, {
        locale: user.locale ?? null,
      });
      const html = this.themeEmail.renderEmail(
        realm,
        'email-changed',
        { username: user.username, newEmail },
        locale,
      );
      await this.emailService.sendEmail(
        realm.name,
        oldEmail,
        this.themeEmail.getSubject(realm, 'emailChangedSubject', locale),
        html,
      );
    } catch (err) {
      this.logger.warn(
        `Failed to send the email-changed notice for user ${user.id}: ${(err as Error).message}`,
      );
    }
  }

  // ─── Linked accounts ──────────────────────────────────────

  /**
   * Whether the user can still sign in without the link `exceptLinkId`: a
   * password (their own, or the LDAP directory's), a passkey where the
   * realm has passkeys on, or a link to another enabled identity provider.
   */
  private async otherSignInMethod(
    realm: Realm,
    user: User,
    exceptLinkId: string,
  ): Promise<boolean> {
    if (user.passwordHash || user.federationLink) return true;
    const [passkeys, links] = await Promise.all([
      realm.webAuthnEnabled
        ? this.prisma.webAuthnCredential.count({ where: { userId: user.id } })
        : Promise.resolve(0),
      this.prisma.federatedIdentity.count({
        where: {
          userId: user.id,
          id: { not: exceptLinkId },
          identityProvider: { realmId: realm.id, enabled: true },
        },
      }),
    ]);
    return passkeys > 0 || links > 0;
  }

  async listLinkedAccounts(
    realm: Realm,
    user: User,
  ): Promise<LinkedAccountView[]> {
    const links = await this.prisma.federatedIdentity.findMany({
      where: { userId: user.id, identityProvider: { realmId: realm.id } },
      select: {
        id: true,
        externalUsername: true,
        externalEmail: true,
        createdAt: true,
        identityProvider: { select: { alias: true, displayName: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return Promise.all(
      links.map(async (link) => ({
        id: link.id,
        provider:
          link.identityProvider.displayName || link.identityProvider.alias,
        externalUsername: link.externalUsername ?? link.externalEmail,
        linkedAt: link.createdAt,
        canUnlink: await this.otherSignInMethod(realm, user, link.id),
      })),
    );
  }

  /**
   * The identity providers the user can link an account of: the realm's
   * enabled ones the user has no link to yet. An organization's own
   * provider (organization admin portal) is left out, as on the sign-in
   * page: it is reached by home-realm discovery, not offered to everyone.
   */
  async listLinkableProviders(
    realm: Realm,
    user: User,
  ): Promise<LinkableProviderView[]> {
    const organizationIdps =
      (await this.homeRealm?.managedIdentityProviderAliases(realm.id)) ?? [];
    const providers = await this.prisma.identityProvider.findMany({
      where: {
        realmId: realm.id,
        enabled: true,
        federatedIdentities: { none: { userId: user.id } },
        ...(organizationIdps.length
          ? { alias: { notIn: organizationIdps } }
          : {}),
      },
      select: { alias: true, displayName: true },
      orderBy: { alias: 'asc' },
    });
    return providers.map((p) => ({
      alias: p.alias,
      name: p.displayName || p.alias,
    }));
  }

  /**
   * Removes one of the user's identity provider links (the caller has
   * checked their password, where they have one). Refused when it is their
   * last way to sign in.
   */
  async unlinkAccount(
    realm: Realm,
    user: User,
    linkId: string,
    context: RequestContext,
  ): Promise<
    { ok: true; provider: string } | { ok: false; reason: 'not_found' | 'last' }
  > {
    const link = await this.prisma.federatedIdentity.findFirst({
      where: {
        id: linkId,
        userId: user.id,
        identityProvider: { realmId: realm.id },
      },
      select: {
        identityProvider: { select: { alias: true, displayName: true } },
      },
    });
    if (!link) return { ok: false, reason: 'not_found' };
    if (!(await this.otherSignInMethod(realm, user, linkId))) {
      return { ok: false, reason: 'last' };
    }
    await this.prisma.federatedIdentity.deleteMany({
      where: { id: linkId, userId: user.id },
    });
    void this.events.recordLoginEvent({
      realmId: realm.id,
      userId: user.id,
      type: LoginEventType.REMOVE_FEDERATED_IDENTITY,
      ipAddress: context.ipAddress,
      details: {
        via: 'account_console',
        identityProvider: link.identityProvider.alias,
      },
    });
    return {
      ok: true,
      provider:
        link.identityProvider.displayName || link.identityProvider.alias,
    };
  }
}
