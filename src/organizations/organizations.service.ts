import {
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  GoneException,
} from '@nestjs/common';
import { promises as dns } from 'dns';
import { createHash } from 'crypto';
import type {
  Organization,
  OrganizationInvitation,
  Realm,
  User,
} from '@prisma/client';
import { Prisma } from '@prisma/client';
import type { PageRequest } from '../common/dto/pagination.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { EmailService } from '../email/email.service.js';
import { ThemeEmailService } from '../theme/theme-email.service.js';
import { ssoConnectionSecrets } from './sso-connection-secrets.js';
import { CreateOrganizationDto } from './dto/create-organization.dto.js';
import { UpdateOrganizationDto } from './dto/update-organization.dto.js';
import { AddMemberDto } from './dto/add-member.dto.js';
import { UpdateMemberRoleDto } from './dto/update-member-role.dto.js';
import { CreateInvitationDto } from './dto/create-invitation.dto.js';
import { CreateSsoConnectionDto } from './dto/create-sso-connection.dto.js';
import { UpdateSsoConnectionDto } from './dto/update-sso-connection.dto.js';
import { VerifyDomainDto } from './dto/verify-domain.dto.js';

/** TTL for invitation tokens in milliseconds (72 h). */
const INVITATION_TTL_MS = 72 * 60 * 60 * 1000;

/** Longer presented tokens are not hashed: real ones are 64 characters. */
const MAX_INVITATION_TOKEN_LENGTH = 256;

/** What the admin API shows of an invitation: never its token hash. */
const INVITATION_FIELDS = {
  id: true,
  organizationId: true,
  email: true,
  role: true,
  expiresAt: true,
  acceptedAt: true,
  createdAt: true,
} satisfies Prisma.OrganizationInvitationSelect;

/**
 * The page an invited user opens to accept: the account console's, which
 * signs the user in (or lets them register) first.
 */
export function invitationAcceptUrl(realmName: string, token: string): string {
  const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
  return (
    `${baseUrl}/realms/${encodeURIComponent(realmName)}` +
    `/account/organization-invitation?token=${encodeURIComponent(token)}`
  );
}

/**
 * Where an invitation stands for the signed-in user who opened its link:
 * `pending` (they may accept it), or why they may not.
 */
export type InvitationCheck =
  | {
      status: 'pending';
      invitation: OrganizationInvitation;
      organization: Organization;
    }
  | {
      status:
        'invalid' | 'accepted' | 'expired' | 'wrong-email' | 'unverified-email';
    };

/** Prefix embedded in every DNS TXT verification value. */
const DNS_TXT_PREFIX = 'idenplane-domain-verification=';

@Injectable()
export class OrganizationsService {
  private readonly logger = new Logger(OrganizationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly emailService: EmailService,
    private readonly themeEmail: ThemeEmailService,
  ) {}

  // ─── Organizations CRUD ──────────────────────────────────

  async create(realm: Realm, dto: CreateOrganizationDto) {
    const existing = await this.prisma.organization.findUnique({
      where: { realmId_slug: { realmId: realm.id, slug: dto.slug } },
    });
    if (existing) {
      throw new ConflictException(
        `Organization with slug '${dto.slug}' already exists in this realm`,
      );
    }

    return this.prisma.organization.create({
      data: {
        realmId: realm.id,
        slug: dto.slug,
        name: dto.name,
        displayName: dto.displayName,
        description: dto.description,
        enabled: dto.enabled ?? true,
        logoUrl: dto.logoUrl,
        primaryColor: dto.primaryColor,
        requireMfa: dto.requireMfa ?? false,
        ssoRedirectByEmailDomain: dto.ssoRedirectByEmailDomain ?? false,
        autoAssignMembers: dto.autoAssignMembers ?? false,
        verifiedDomains: [],
      },
    });
  }

  async findAll(realm: Realm, page?: PageRequest) {
    return this.prisma.organization.findMany({
      where: { realmId: realm.id },
      orderBy: page ? [{ name: 'asc' }, { id: 'asc' }] : { name: 'asc' },
      ...(page && { skip: page.first, take: page.max }),
    });
  }

  async findOne(realm: Realm, slug: string) {
    const org = await this.prisma.organization.findUnique({
      where: { realmId_slug: { realmId: realm.id, slug } },
    });
    if (!org) {
      throw new NotFoundException(`Organization '${slug}' not found`);
    }
    return org;
  }

  async update(realm: Realm, slug: string, dto: UpdateOrganizationDto) {
    await this.findOne(realm, slug);

    return this.prisma.organization.update({
      where: { realmId_slug: { realmId: realm.id, slug } },
      data: {
        name: dto.name,
        displayName: dto.displayName,
        description: dto.description,
        enabled: dto.enabled,
        logoUrl: dto.logoUrl,
        primaryColor: dto.primaryColor,
        requireMfa: dto.requireMfa,
        ssoRedirectByEmailDomain: dto.ssoRedirectByEmailDomain,
        autoAssignMembers: dto.autoAssignMembers,
      },
    });
  }

  async remove(realm: Realm, slug: string) {
    const org = await this.findOne(realm, slug);
    // The identity providers the organization made in its admin portal
    // belong to it, and go with it.
    const managed = await this.managedProviderAliases(org.id);
    return this.prisma.$transaction(async (tx) => {
      if (managed.length) {
        await tx.identityProvider.deleteMany({
          where: { realmId: realm.id, alias: { in: managed } },
        });
      }
      return tx.organization.delete({
        where: { realmId_slug: { realmId: realm.id, slug } },
      });
    });
  }

  /** Aliases of the providers made by the organization admin portal. */
  private async managedProviderAliases(
    organizationId: string,
  ): Promise<string[]> {
    const rows = await this.prisma.organizationSsoConnection.findMany({
      where: {
        organizationId,
        managedIdentityProvider: true,
        identityProviderAlias: { not: null },
      },
      select: { identityProviderAlias: true },
    });
    return rows.map((r) => r.identityProviderAlias!);
  }

  // ─── Member Management ───────────────────────────────────

  async addMember(realm: Realm, slug: string, dto: AddMemberDto) {
    const org = await this.findOne(realm, slug);

    const user = await this.prisma.user.findFirst({
      where: { id: dto.userId, realmId: realm.id },
    });
    if (!user) {
      throw new NotFoundException(`User '${dto.userId}' not found in realm`);
    }

    const existing = await this.prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId: org.id,
          userId: dto.userId,
        },
      },
    });
    if (existing) {
      throw new ConflictException(
        'User is already a member of this organization',
      );
    }

    return this.prisma.organizationMember.create({
      data: {
        organizationId: org.id,
        userId: dto.userId,
        role: dto.role ?? 'member',
      },
    });
  }

  async listMembers(realm: Realm, slug: string, page?: PageRequest) {
    const org = await this.findOne(realm, slug);
    const members = await this.prisma.organizationMember.findMany({
      where: { organizationId: org.id },
      orderBy: page
        ? [{ joinedAt: 'asc' }, { id: 'asc' }]
        : { joinedAt: 'asc' },
      ...(page && { skip: page.first, take: page.max }),
    });
    if (members.length === 0) return [];

    const users = await this.prisma.user.findMany({
      where: {
        id: { in: members.map((member) => member.userId) },
        realmId: realm.id,
      },
      select: {
        id: true,
        username: true,
        email: true,
        firstName: true,
        lastName: true,
      },
    });
    const byId = new Map(users.map((user) => [user.id, user]));
    return members.map((member) => ({
      ...member,
      user: byId.get(member.userId) ?? null,
    }));
  }

  async updateMemberRole(
    realm: Realm,
    slug: string,
    userId: string,
    dto: UpdateMemberRoleDto,
  ) {
    const org = await this.findOne(realm, slug);

    const member = await this.prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: { organizationId: org.id, userId },
      },
    });
    if (!member) {
      throw new NotFoundException('Member not found in organization');
    }

    return this.prisma.organizationMember.update({
      where: { id: member.id },
      data: { role: dto.role },
    });
  }

  async removeMember(realm: Realm, slug: string, userId: string) {
    const org = await this.findOne(realm, slug);

    const member = await this.prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: { organizationId: org.id, userId },
      },
    });
    if (!member) {
      throw new NotFoundException('Member not found in organization');
    }

    return this.prisma.organizationMember.delete({ where: { id: member.id } });
  }

  // ─── Invitations ─────────────────────────────────────────

  async createInvitation(realm: Realm, slug: string, dto: CreateInvitationDto) {
    const org = await this.findOne(realm, slug);

    // 256 random bits: a plain SHA-256 is enough to store it (nothing to
    // brute-force), and the lookup by hash needs no constant-time compare.
    const rawToken = this.crypto.generateSecret(32);
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

    const email = dto.email.toLowerCase();
    const role = dto.role ?? 'member';
    const invitation = await this.prisma.organizationInvitation.create({
      data: {
        organizationId: org.id,
        email,
        role,
        tokenHash: this.crypto.sha256(rawToken),
        expiresAt,
      },
    });

    const acceptUrl = invitationAcceptUrl(realm.name, rawToken);
    const emailSent = await this.sendInvitationEmail(
      realm,
      org,
      email,
      role,
      acceptUrl,
    );

    // The raw token, for the invitation link, is returned this once. Only
    // its hash is stored, and no other response carries either.
    return {
      id: invitation.id,
      token: rawToken,
      acceptUrl,
      expiresAt,
      emailSent,
    };
  }

  /**
   * Emails the invitation link with the realm's email theme. Whether it
   * was handed to the realm's email provider: false when the realm has no
   * email set up or the provider refused it (logged), and the admin then
   * passes the link on themselves. Creating the invitation never fails on it.
   */
  private async sendInvitationEmail(
    realm: Realm,
    org: Organization,
    email: string,
    role: string,
    acceptUrl: string,
  ): Promise<boolean> {
    try {
      if (!(await this.emailService.isConfigured(realm.name))) return false;
      // An existing user's language; someone new gets the realm's default.
      const locale = await this.themeEmail.localeFor(realm, { email });
      const html = this.themeEmail.renderEmail(
        realm,
        'organization-invitation',
        {
          acceptUrl,
          organizationName: org.displayName ?? org.name,
          role,
        },
        locale,
      );
      await this.emailService.sendEmail(
        realm.name,
        email,
        this.themeEmail.getSubject(realm, 'orgInvitationSubject', locale),
        html,
      );
      return true;
    } catch (err) {
      this.logger.warn(
        `The invitation email for organization '${org.slug}' in realm ` +
          `'${realm.name}' could not be sent ` +
          `(${err instanceof Error ? err.name : typeof err})`,
      );
      return false;
    }
  }

  /**
   * Revokes an invitation that has not been accepted: its link stops
   * working. An accepted one is a membership now; remove the member instead.
   */
  async revokeInvitation(realm: Realm, slug: string, invitationId: string) {
    const org = await this.findOne(realm, slug);
    const { count } = await this.prisma.organizationInvitation.deleteMany({
      where: { id: invitationId, organizationId: org.id, acceptedAt: null },
    });
    if (count > 0) return;
    const accepted = await this.prisma.organizationInvitation.findFirst({
      where: { id: invitationId, organizationId: org.id },
      select: { id: true },
    });
    if (accepted) {
      throw new ConflictException(
        'The invitation has been accepted; remove the member instead',
      );
    }
    throw new NotFoundException('Invitation not found');
  }

  /** The invitation a presented token belongs to, in this realm, or null. */
  private async findInvitationByToken(realm: Realm, token: string) {
    if (token.length === 0 || token.length > MAX_INVITATION_TOKEN_LENGTH) {
      return null;
    }
    const invitation = await this.prisma.organizationInvitation.findUnique({
      where: { tokenHash: this.crypto.sha256(token) },
      include: { organization: true },
    });
    return invitation && invitation.organization.realmId === realm.id
      ? invitation
      : null;
  }

  /**
   * Whether `user`, signed in, may accept the invitation behind `token`:
   * it exists in this realm for an enabled organization, is neither used
   * nor expired, and was sent to the user's own address, which the user
   * has verified (otherwise anyone could register with the invited
   * address and join).
   */
  async checkInvitation(
    realm: Realm,
    token: string,
    user: Pick<User, 'email' | 'emailVerified'>,
  ): Promise<InvitationCheck> {
    const found = await this.findInvitationByToken(realm, token);
    if (!found || !found.organization.enabled) return { status: 'invalid' };
    if (found.acceptedAt) return { status: 'accepted' };
    if (found.expiresAt < new Date()) return { status: 'expired' };
    if ((user.email ?? '').toLowerCase() !== found.email) {
      return { status: 'wrong-email' };
    }
    if (user.emailVerified !== true) return { status: 'unverified-email' };
    const { organization, ...invitation } = found;
    return { status: 'pending', invitation, organization };
  }

  /**
   * The signed-in user accepts the invitation behind `token` themselves
   * (the account console's invitation page): the same checks as
   * {@link checkInvitation}, then the membership, once.
   */
  async acceptInvitationAsUser(
    realm: Realm,
    token: string,
    user: Pick<User, 'id' | 'email' | 'emailVerified'>,
  ): Promise<InvitationCheck> {
    const check = await this.checkInvitation(realm, token, user);
    if (check.status !== 'pending') return check;
    try {
      await this.claimInvitation(
        check.invitation.id,
        check.organization.id,
        user.id,
        check.invitation.role,
      );
    } catch (err) {
      if (err instanceof GoneException) return { status: 'accepted' };
      throw err;
    }
    return check;
  }

  /**
   * Marks the invitation accepted and adds the member, in one transaction.
   * The invitation is claimed with a compare-and-set, so of two concurrent
   * accepts of the same token only one gets through (the other: 410).
   */
  private claimInvitation(
    invitationId: string,
    organizationId: string,
    userId: string,
    role: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.organizationInvitation.updateMany({
        where: {
          id: invitationId,
          acceptedAt: null,
          expiresAt: { gte: new Date() },
        },
        data: { acceptedAt: new Date() },
      });
      if (count === 0) {
        throw new GoneException('Invitation has already been accepted');
      }
      return tx.organizationMember.upsert({
        where: { organizationId_userId: { organizationId, userId } },
        create: { organizationId, userId, role },
        update: {},
      });
    });
  }

  async acceptInvitation(
    realm: Realm,
    slug: string,
    token: string,
    userId: string,
  ) {
    const org = await this.findOne(realm, slug);

    const invitation =
      token.length > 0 && token.length <= MAX_INVITATION_TOKEN_LENGTH
        ? await this.prisma.organizationInvitation.findUnique({
            where: { tokenHash: this.crypto.sha256(token) },
          })
        : null;

    if (!invitation || invitation.organizationId !== org.id) {
      throw new NotFoundException('Invitation not found');
    }
    if (invitation.acceptedAt) {
      throw new GoneException('Invitation has already been accepted');
    }
    if (invitation.expiresAt < new Date()) {
      throw new GoneException('Invitation has expired');
    }

    // Look up the user by the invitation's email address — this is the
    // authoritative check.  The email address embedded in the invitation is
    // the one the invite was issued to; only the user that owns that address
    // in this realm is permitted to accept it.
    const invitedUser = await this.prisma.user.findFirst({
      where: {
        realmId: realm.id,
        email: invitation.email,
      },
    });
    if (!invitedUser) {
      throw new ForbiddenException(
        'No user with the invited email address exists in this realm',
      );
    }

    // Require email verification before accepting invitations.  An unverified
    // address means the user hasn't proven they own the mailbox the invite was
    // sent to — allowing them in would let anyone register with an arbitrary
    // email and immediately gain access to the invited organisation.
    if (invitedUser.emailVerified !== true) {
      throw new ForbiddenException(
        'Your email address must be verified before you can accept an invitation',
      );
    }

    // If the caller supplied an explicit userId it must match the user we
    // resolved by email.  This prevents an admin from accepting an invitation
    // on behalf of an arbitrary user by swapping the userId in the request
    // body while the invitation email belongs to a different account.
    if (userId && invitedUser.id !== userId) {
      throw new ForbiddenException(
        'The supplied userId does not match the user this invitation was issued to',
      );
    }

    return this.claimInvitation(
      invitation.id,
      org.id,
      invitedUser.id,
      invitation.role,
    );
  }

  /** The invitations of an organization, without their token hashes. */
  async listInvitations(realm: Realm, slug: string) {
    const org = await this.findOne(realm, slug);
    return this.prisma.organizationInvitation.findMany({
      where: { organizationId: org.id },
      select: INVITATION_FIELDS,
      orderBy: { createdAt: 'desc' },
    });
  }

  // ─── Domain Verification ─────────────────────────────────

  /**
   * Returns the DNS TXT record value that the customer must publish under
   * `_idenplane-challenge.<domain>` to prove domain ownership.
   *
   * The value is deterministic per (organizationId, domain) so calling this
   * endpoint multiple times always returns the same token.
   */
  generateDomainVerificationToken(
    organizationId: string,
    domain: string,
  ): string {
    const hash = createHash('sha256')
      .update(`${organizationId}:${domain}`)
      .digest('hex')
      .slice(0, 32);
    return `${DNS_TXT_PREFIX}${hash}`;
  }

  async initiateDomainVerification(
    realm: Realm,
    slug: string,
    dto: VerifyDomainDto,
  ) {
    const org = await this.findOne(realm, slug);
    const domain = dto.domain.toLowerCase();
    const txtValue = this.generateDomainVerificationToken(org.id, domain);

    return {
      domain,
      txtRecord: `_idenplane-challenge.${domain}`,
      txtValue,
      message: `Add the following DNS TXT record to your domain, then call the verify endpoint.`,
    };
  }

  async verifyDomain(realm: Realm, slug: string, dto: VerifyDomainDto) {
    const org = await this.findOne(realm, slug);
    const domain = dto.domain.toLowerCase();

    if (org.verifiedDomains.includes(domain)) {
      return { domain, verified: true, alreadyVerified: true };
    }

    const expectedTxt = this.generateDomainVerificationToken(org.id, domain);
    const txtHost = `_idenplane-challenge.${domain}`;

    let records: string[][];
    try {
      records = await dns.resolveTxt(txtHost);
    } catch {
      throw new BadRequestException(
        `DNS TXT lookup for '${txtHost}' failed. ` +
          'Make sure the record has been published and DNS has propagated.',
      );
    }

    const flat = records.flat();
    const found = flat.some((v) => v === expectedTxt);
    if (!found) {
      throw new BadRequestException(
        `DNS TXT record not found or value mismatch for '${txtHost}'.`,
      );
    }

    await this.prisma.organization.update({
      where: { id: org.id },
      data: { verifiedDomains: { push: domain } },
    });

    return { domain, verified: true };
  }

  // Auto-assignment by email domain (and home-realm discovery) is in
  // OrganizationHomeRealmService, which the sign-in code imports.

  // ─── SSO Connections ─────────────────────────────────────

  /**
   * An SSO connection signs in through an identity provider of the same
   * realm (the broker, with its PKCE, nonce and id_token checks).
   */
  private async requireIdentityProvider(
    realm: Realm,
    alias: string,
  ): Promise<void> {
    const idp = await this.prisma.identityProvider.findUnique({
      where: { realmId_alias: { realmId: realm.id, alias } },
      select: { id: true },
    });
    if (!idp) {
      throw new BadRequestException(
        `Identity provider '${alias}' not found in this realm`,
      );
    }
  }

  async createSsoConnection(
    realm: Realm,
    slug: string,
    dto: CreateSsoConnectionDto,
  ) {
    const org = await this.findOne(realm, slug);
    if (dto.identityProviderAlias) {
      await this.requireIdentityProvider(realm, dto.identityProviderAlias);
    }

    return this.prisma.organizationSsoConnection.create({
      data: {
        organizationId: org.id,
        type: dto.type,
        name: dto.name,
        enabled: dto.enabled ?? true,
        identityProviderAlias: dto.identityProviderAlias ?? null,
        config: ssoConnectionSecrets.forWrite(
          this.crypto,
          dto.config,
        ) as Prisma.InputJsonValue,
      },
    });
  }

  async listSsoConnections(realm: Realm, slug: string) {
    const org = await this.findOne(realm, slug);
    return this.prisma.organizationSsoConnection.findMany({
      where: { organizationId: org.id },
      orderBy: { createdAt: 'asc' },
    });
  }

  async getSsoConnection(realm: Realm, slug: string, connectionId: string) {
    const org = await this.findOne(realm, slug);
    const conn = await this.prisma.organizationSsoConnection.findFirst({
      where: { id: connectionId, organizationId: org.id },
    });
    if (!conn) {
      throw new NotFoundException(`SSO connection '${connectionId}' not found`);
    }
    return conn;
  }

  async updateSsoConnection(
    realm: Realm,
    slug: string,
    connectionId: string,
    dto: UpdateSsoConnectionDto,
  ) {
    const conn = await this.getSsoConnection(realm, slug, connectionId);
    if (dto.identityProviderAlias) {
      await this.requireIdentityProvider(realm, dto.identityProviderAlias);
    }

    // Pointed at another provider, a portal-made connection is not the
    // organization's own provider any more (and that provider is not one).
    const relinked =
      conn.managedIdentityProvider &&
      dto.identityProviderAlias !== undefined &&
      dto.identityProviderAlias !== conn.identityProviderAlias;
    return this.prisma.organizationSsoConnection.update({
      where: { id: conn.id },
      data: {
        name: dto.name,
        enabled: dto.enabled,
        // null unlinks the connection from its identity provider.
        identityProviderAlias: dto.identityProviderAlias,
        ...(relinked ? { managedIdentityProvider: false } : {}),
        // The config sent replaces the stored one; a secret sent back as the
        // placeholder keeps the stored value at the same path.
        config:
          dto.config !== undefined
            ? (ssoConnectionSecrets.forWrite(
                this.crypto,
                dto.config,
                conn.config,
              ) as Prisma.InputJsonValue)
            : undefined,
      },
    });
  }

  async deleteSsoConnection(realm: Realm, slug: string, connectionId: string) {
    const conn = await this.getSsoConnection(realm, slug, connectionId);
    // A provider the organization made in its admin portal goes with its
    // connection.
    const managed =
      conn.managedIdentityProvider && conn.identityProviderAlias
        ? [conn.identityProviderAlias]
        : [];
    return this.prisma.$transaction(async (tx) => {
      if (managed.length) {
        await tx.identityProvider.deleteMany({
          where: { realmId: realm.id, alias: { in: managed } },
        });
      }
      return tx.organizationSsoConnection.delete({
        where: { id: conn.id },
      });
    });
  }
}
