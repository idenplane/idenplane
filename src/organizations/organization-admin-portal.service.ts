import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isEmail, isFQDN } from 'class-validator';
import type { Organization, Prisma, Realm, User } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { EventsService } from '../events/events.service.js';
import {
  OperationType,
  ResourceType,
  type OperationTypeValue,
} from '../events/event-types.js';
import { serverText, type ServerMessageKey } from '../theme/server-messages.js';
import { OrganizationsService } from './organizations.service.js';

export const ORG_ROLES = ['owner', 'admin', 'member'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];
/** The roles that may use the organization admin portal. */
export type OrgAdminRole = 'owner' | 'admin';

export function isOrgRole(value: unknown): value is OrgRole {
  return (
    typeof value === 'string' &&
    (ORG_ROLES as readonly string[]).includes(value)
  );
}

/** Unaccepted, unexpired invitations an organization may have at once. */
export const MAX_PENDING_INVITATIONS = 50;
/** Verified domains an organization may have. */
export const MAX_VERIFIED_DOMAINS = 20;
/** Members listed on the portal page. */
export const MAX_LISTED_MEMBERS = 500;

const MAX_DISPLAY_NAME = 128;
const MAX_DESCRIPTION = 1000;
const MAX_URL = 2048;
const MAX_EMAIL = 254;
const COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * Whether a member with `actorRole` may give the member with `targetRole`
 * the role `newRole`: an owner may change any role; an admin may move
 * members and admins between those two roles, never make an owner and
 * never change an owner. (That one owner remains is checked separately.)
 */
export function mayChangeRole(
  actorRole: string,
  targetRole: string,
  newRole: OrgRole,
): boolean {
  if (actorRole === 'owner') return true;
  if (actorRole !== 'admin') return false;
  return targetRole !== 'owner' && newRole !== 'owner';
}

/** Whether `actorRole` may remove a member with `targetRole`. */
export function mayRemove(actorRole: string, targetRole: string): boolean {
  if (actorRole === 'owner') return true;
  return actorRole === 'admin' && targetRole !== 'owner';
}

/** The roles `actorRole` may invite someone as. */
export function invitableRoles(actorRole: string): OrgRole[] {
  if (actorRole === 'owner') return ['owner', 'admin', 'member'];
  if (actorRole === 'admin') return ['admin', 'member'];
  return [];
}

/** A domain name as stored (lowercase, no trailing dot), or null. */
export function normalizeDomain(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const domain = value.trim().toLowerCase().replace(/\.$/, '');
  if (!domain || domain.length > 253) return null;
  return isFQDN(domain, { require_tld: true, allow_underscores: false })
    ? domain
    : null;
}

export type PortalResult =
  { ok: true; message: string } | { ok: false; error: string };

const done = (key: ServerMessageKey, ...args: string[]): PortalResult => ({
  ok: true,
  message: serverText(key, ...args),
});
const refused = (key: ServerMessageKey, ...args: string[]): PortalResult => ({
  ok: false,
  error: serverText(key, ...args),
});

/** Who is acting, on which organization, from where. */
export interface OrgAdminContext {
  realm: Realm;
  organization: Organization;
  /** The actor's role in the organization when the request came in. */
  role: OrgAdminRole;
  actor: Pick<User, 'id' | 'username'>;
  ipAddress?: string;
}

export interface OrgMemberView {
  userId: string;
  username: string;
  email: string;
  name: string;
  role: OrgRole;
  joinedAt: Date;
  self: boolean;
}

export interface OrgInvitationView {
  id: string;
  email: string;
  role: string;
  expiresAt: Date;
  expired: boolean;
}

/**
 * The organization admin portal: what an organization's owners and admins
 * may do to their own organization, signed in to the account console as
 * themselves (no admin API key).
 *
 * Every method takes an {@link OrgAdminContext} that {@link access} built
 * from the caller's session, and reads or changes rows of that
 * organization only. Every change is recorded as an admin event of the
 * realm with the acting user, whether or not the realm records admin
 * events otherwise (a change made by someone who is not a realm admin
 * must always leave a trace).
 */
@Injectable()
export class OrganizationAdminPortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly organizations: OrganizationsService,
  ) {}

  // ─── Who may manage what ─────────────────────────────────

  /**
   * The organization `slug` and the user's role in it, when the realm has
   * the portal on, the organization is enabled and the user is one of its
   * owners or admins; otherwise null (the caller answers "not found", so
   * the portal does not tell which organizations exist).
   */
  async access(
    realm: Realm,
    userId: string,
    slug: unknown,
  ): Promise<{ organization: Organization; role: OrgAdminRole } | null> {
    if (!realm.orgAdminPortalEnabled) return null;
    if (typeof slug !== 'string' || !slug || slug.length > 64) return null;
    const member = await this.prisma.organizationMember.findFirst({
      where: {
        userId,
        role: { in: ['owner', 'admin'] },
        organization: { realmId: realm.id, slug, enabled: true },
      },
      include: { organization: true },
    });
    if (!member) return null;
    return {
      organization: member.organization,
      role: member.role as OrgAdminRole,
    };
  }

  /** The enabled organizations of the realm the user is an owner or admin of. */
  async administered(
    realm: Realm,
    userId: string,
  ): Promise<Array<{ organization: Organization; role: OrgAdminRole }>> {
    if (!realm.orgAdminPortalEnabled) return [];
    const rows = await this.prisma.organizationMember.findMany({
      where: {
        userId,
        role: { in: ['owner', 'admin'] },
        organization: { realmId: realm.id, enabled: true },
      },
      include: { organization: true },
      orderBy: { organization: { name: 'asc' } },
    });
    return rows.map((r) => ({
      organization: r.organization,
      role: r.role as OrgAdminRole,
    }));
  }

  /** Whether the account page links to the portal for this user. */
  async administersAny(realm: Realm, userId: string): Promise<boolean> {
    if (!realm.orgAdminPortalEnabled) return false;
    const count = await this.prisma.organizationMember.count({
      where: {
        userId,
        role: { in: ['owner', 'admin'] },
        organization: { realmId: realm.id, enabled: true },
      },
    });
    return count > 0;
  }

  /** A change, in the realm's admin events, with the acting user. */
  private audit(
    ctx: OrgAdminContext,
    operationType: OperationTypeValue,
    path: string,
    representation: Record<string, unknown> = {},
  ): Promise<void> {
    return this.events.recordAdminEvent({
      realmId: ctx.realm.id,
      adminUserId: ctx.actor.id,
      operationType,
      resourceType: ResourceType.ORGANIZATION,
      resourcePath: `organizations/${ctx.organization.slug}${path}`,
      representation: {
        ...representation,
        via: 'organization_admin_portal',
        actingUser: { id: ctx.actor.id, username: ctx.actor.username },
        organizationRole: ctx.role,
      },
      ipAddress: ctx.ipAddress,
      always: true,
    });
  }

  // ─── Overview ────────────────────────────────────────────

  async members(ctx: OrgAdminContext): Promise<OrgMemberView[]> {
    const rows = await this.prisma.organizationMember.findMany({
      where: { organizationId: ctx.organization.id },
      orderBy: { joinedAt: 'asc' },
      take: MAX_LISTED_MEMBERS,
    });
    const users = await this.prisma.user.findMany({
      where: {
        realmId: ctx.realm.id,
        id: { in: rows.map((r) => r.userId) },
      },
      select: {
        id: true,
        username: true,
        email: true,
        firstName: true,
        lastName: true,
      },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    return rows
      .filter((r) => byId.has(r.userId))
      .map((r) => {
        const u = byId.get(r.userId)!;
        return {
          userId: r.userId,
          username: u.username,
          email: u.email ?? '',
          name: [u.firstName, u.lastName].filter(Boolean).join(' '),
          role: isOrgRole(r.role) ? r.role : 'member',
          joinedAt: r.joinedAt,
          self: r.userId === ctx.actor.id,
        };
      });
  }

  async pendingInvitations(ctx: OrgAdminContext): Promise<OrgInvitationView[]> {
    const rows = await this.prisma.organizationInvitation.findMany({
      where: { organizationId: ctx.organization.id, acceptedAt: null },
      select: { id: true, email: true, role: true, expiresAt: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const now = new Date();
    return rows.map((r) => ({ ...r, expired: r.expiresAt < now }));
  }

  // ─── Settings and security ───────────────────────────────

  async updateSettings(
    ctx: OrgAdminContext,
    input: {
      displayName?: unknown;
      description?: unknown;
      logoUrl?: unknown;
      primaryColor?: unknown;
    },
  ): Promise<PortalResult> {
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const displayName = text(input.displayName);
    const description = text(input.description);
    const logoUrl = text(input.logoUrl);
    const primaryColor = text(input.primaryColor);
    if (
      displayName.length > MAX_DISPLAY_NAME ||
      description.length > MAX_DESCRIPTION
    ) {
      return refused('msgOrgFieldTooLong');
    }
    if (/[<>]/.test(displayName) || /[<>]/.test(description)) {
      return refused('msgNoHtmlInFields');
    }
    if (logoUrl && !isHttpsUrl(logoUrl)) {
      return refused('msgOrgInvalidLogoUrl');
    }
    if (primaryColor && !COLOR.test(primaryColor)) {
      return refused('msgOrgInvalidColor');
    }
    const data = {
      displayName: displayName || null,
      description: description || null,
      logoUrl: logoUrl || null,
      primaryColor: primaryColor || null,
    };
    await this.prisma.organization.update({
      where: { id: ctx.organization.id },
      data,
    });
    await this.audit(ctx, OperationType.UPDATE, '', data);
    return done('msgOrgSettingsSaved');
  }

  async setRequireMfa(
    ctx: OrgAdminContext,
    on: boolean,
  ): Promise<PortalResult> {
    await this.prisma.organization.update({
      where: { id: ctx.organization.id },
      data: { requireMfa: on },
    });
    await this.audit(ctx, OperationType.UPDATE, '', { requireMfa: on });
    return done(on ? 'msgOrgMfaRequired' : 'msgOrgMfaNotRequired');
  }

  // ─── Members ─────────────────────────────────────────────

  /**
   * Runs `fn` with the organization's row locked, so two changes to its
   * members cannot both pass the "one owner remains" check, and with the
   * actor's role as it is now (it may have changed since the page loaded).
   */
  private withMembersLocked(
    ctx: OrgAdminContext,
    fn: (
      tx: Prisma.TransactionClient,
      actorRole: string | null,
    ) => Promise<PortalResult>,
  ): Promise<PortalResult> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${ctx.organization.id} FOR UPDATE`;
      const actor = await tx.organizationMember.findUnique({
        where: {
          organizationId_userId: {
            organizationId: ctx.organization.id,
            userId: ctx.actor.id,
          },
        },
        select: { role: true },
      });
      return fn(tx, actor?.role ?? null);
    });
  }

  async changeRole(
    ctx: OrgAdminContext,
    userId: unknown,
    role: unknown,
  ): Promise<PortalResult> {
    if (typeof userId !== 'string' || !userId || userId.length > 64) {
      return refused('msgOrgMemberNotFound');
    }
    if (!isOrgRole(role)) return refused('msgOrgRoleForbidden');
    let username = '';
    let previousRole = '';
    const result = await this.withMembersLocked(ctx, async (tx, actorRole) => {
      if (actorRole !== 'owner' && actorRole !== 'admin') {
        return refused('msgOrgAdminNotFound');
      }
      const target = await tx.organizationMember.findUnique({
        where: {
          organizationId_userId: {
            organizationId: ctx.organization.id,
            userId,
          },
        },
      });
      if (!target) return refused('msgOrgMemberNotFound');
      if (!mayChangeRole(actorRole, target.role, role)) {
        return refused('msgOrgRoleForbidden');
      }
      const user = await tx.user.findFirst({
        where: { id: userId, realmId: ctx.realm.id },
        select: { username: true },
      });
      username = user?.username ?? userId;
      previousRole = target.role;
      if (target.role === role) return done('msgOrgRoleChanged', username);
      if (target.role === 'owner') {
        const owners = await tx.organizationMember.count({
          where: { organizationId: ctx.organization.id, role: 'owner' },
        });
        if (owners <= 1) return refused('msgOrgLastOwner');
      }
      await tx.organizationMember.update({
        where: { id: target.id },
        data: { role },
      });
      return done('msgOrgRoleChanged', username);
    });
    if (result.ok && previousRole !== role) {
      await this.audit(ctx, OperationType.UPDATE, `/members/${userId}`, {
        userId,
        username,
        role,
        previousRole,
      });
    }
    return result;
  }

  async removeMember(
    ctx: OrgAdminContext,
    userId: unknown,
  ): Promise<PortalResult> {
    if (typeof userId !== 'string' || !userId || userId.length > 64) {
      return refused('msgOrgMemberNotFound');
    }
    let username = '';
    let removedRole = '';
    const result = await this.withMembersLocked(ctx, async (tx, actorRole) => {
      if (actorRole !== 'owner' && actorRole !== 'admin') {
        return refused('msgOrgAdminNotFound');
      }
      const target = await tx.organizationMember.findUnique({
        where: {
          organizationId_userId: {
            organizationId: ctx.organization.id,
            userId,
          },
        },
      });
      if (!target) return refused('msgOrgMemberNotFound');
      if (!mayRemove(actorRole, target.role)) {
        return refused('msgOrgRoleForbidden');
      }
      if (target.role === 'owner') {
        const owners = await tx.organizationMember.count({
          where: { organizationId: ctx.organization.id, role: 'owner' },
        });
        if (owners <= 1) return refused('msgOrgLastOwner');
      }
      const user = await tx.user.findFirst({
        where: { id: userId, realmId: ctx.realm.id },
        select: { username: true },
      });
      username = user?.username ?? userId;
      removedRole = target.role;
      await tx.organizationMember.delete({ where: { id: target.id } });
      return done('msgOrgMemberRemoved', username);
    });
    if (result.ok) {
      await this.audit(ctx, OperationType.DELETE, `/members/${userId}`, {
        userId,
        username,
        role: removedRole,
      });
    }
    return result;
  }

  // ─── Invitations ─────────────────────────────────────────

  async invite(
    ctx: OrgAdminContext,
    emailInput: unknown,
    roleInput: unknown,
  ): Promise<PortalResult> {
    const email =
      typeof emailInput === 'string' ? emailInput.trim().toLowerCase() : '';
    if (!email || email.length > MAX_EMAIL || !isEmail(email)) {
      return refused('msgEmailChangeInvalid');
    }
    const role =
      roleInput === undefined || roleInput === '' ? 'member' : roleInput;
    if (!isOrgRole(role) || !invitableRoles(ctx.role).includes(role)) {
      return refused('msgOrgRoleForbidden');
    }
    const sameAddress = await this.prisma.user.findMany({
      where: {
        realmId: ctx.realm.id,
        email: { equals: email, mode: 'insensitive' },
      },
      select: { id: true },
    });
    if (sameAddress.length) {
      const member = await this.prisma.organizationMember.findFirst({
        where: {
          organizationId: ctx.organization.id,
          userId: { in: sameAddress.map((u) => u.id) },
        },
        select: { id: true },
      });
      if (member) return refused('msgOrgAlreadyMember', email);
    }
    const pending = await this.prisma.organizationInvitation.count({
      where: {
        organizationId: ctx.organization.id,
        acceptedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (pending >= MAX_PENDING_INVITATIONS) {
      return refused('msgOrgTooManyInvitations');
    }

    const created = await this.organizations.createInvitation(
      ctx.realm,
      ctx.organization.slug,
      { email, role },
    );
    if (!created.emailSent) {
      // The portal never shows the link itself: an invitation that could
      // not be emailed is of no use, and is taken back.
      await this.organizations
        .revokeInvitation(ctx.realm, ctx.organization.slug, created.id)
        .catch(() => undefined);
      return refused('msgOrgInvitationEmailFailed');
    }
    await this.audit(ctx, OperationType.CREATE, `/invitations/${created.id}`, {
      email,
      role,
    });
    return done('msgOrgInvitationSent', email);
  }

  async revokeInvitation(
    ctx: OrgAdminContext,
    invitationId: unknown,
  ): Promise<PortalResult> {
    if (
      typeof invitationId !== 'string' ||
      !invitationId ||
      invitationId.length > 64
    ) {
      return refused('msgOrgInvitationNotFound');
    }
    try {
      await this.organizations.revokeInvitation(
        ctx.realm,
        ctx.organization.slug,
        invitationId,
      );
    } catch (err) {
      if (
        err instanceof NotFoundException ||
        err instanceof ConflictException
      ) {
        return refused('msgOrgInvitationNotFound');
      }
      throw err;
    }
    await this.audit(ctx, OperationType.DELETE, `/invitations/${invitationId}`);
    return done('msgOrgInvitationRevoked');
  }

  // ─── Domains ─────────────────────────────────────────────

  /** The DNS TXT record that proves the organization controls `domain`. */
  domainChallenge(
    organization: Pick<Organization, 'id'>,
    domain: string,
  ): { domain: string; host: string; value: string } {
    return {
      domain,
      host: `_idenplane-challenge.${domain}`,
      value: this.organizations.generateDomainVerificationToken(
        organization.id,
        domain,
      ),
    };
  }

  async verifyDomain(
    ctx: OrgAdminContext,
    input: unknown,
  ): Promise<PortalResult> {
    const domain = normalizeDomain(input);
    if (!domain) return refused('msgOrgInvalidDomain');
    if (ctx.organization.verifiedDomains.includes(domain)) {
      return done('msgOrgDomainVerified', domain);
    }
    if (ctx.organization.verifiedDomains.length >= MAX_VERIFIED_DOMAINS) {
      return refused('msgOrgTooManyDomains');
    }
    // Home-realm discovery sends a domain to one organization: a domain
    // another organization of the realm verified stays theirs.
    const other = await this.prisma.organization.findFirst({
      where: {
        realmId: ctx.realm.id,
        id: { not: ctx.organization.id },
        verifiedDomains: { has: domain },
      },
      select: { id: true },
    });
    if (other) return refused('msgOrgDomainTaken');
    try {
      await this.organizations.verifyDomain(ctx.realm, ctx.organization.slug, {
        domain,
      });
    } catch (err) {
      if (err instanceof BadRequestException) {
        return refused('msgOrgDomainNotVerified');
      }
      throw err;
    }
    await this.audit(ctx, OperationType.UPDATE, `/domains/${domain}`, {
      domain,
      verified: true,
    });
    return done('msgOrgDomainVerified', domain);
  }

  async removeDomain(
    ctx: OrgAdminContext,
    input: unknown,
  ): Promise<PortalResult> {
    const domain = normalizeDomain(input);
    if (!domain || !ctx.organization.verifiedDomains.includes(domain)) {
      return refused('msgOrgInvalidDomain');
    }
    await this.prisma.organization.update({
      where: { id: ctx.organization.id },
      data: {
        verifiedDomains: ctx.organization.verifiedDomains.filter(
          (d) => d !== domain,
        ),
      },
    });
    await this.audit(ctx, OperationType.DELETE, `/domains/${domain}`, {
      domain,
    });
    return done('msgOrgDomainRemoved', domain);
  }
}

function isHttpsUrl(value: string): boolean {
  if (value.length > MAX_URL) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}
