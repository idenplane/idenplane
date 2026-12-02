import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { emailDomain } from '../common/utils/email-domain.util.js';

/** The longest identifier looked at for home-realm discovery. */
const MAX_IDENTIFIER_LENGTH = 320;

/** What auto-assignment needs to know of a user. */
export interface AutoAssignUser {
  id: string;
  email: string | null;
  emailVerified: boolean;
}

/**
 * The sign-in side of organizations:
 *
 * - home-realm discovery: the identity provider an email address is sent
 *   to, when its domain is a verified domain of an organization that has
 *   `ssoRedirectByEmailDomain` on and an enabled SSO connection linked to
 *   an enabled identity provider;
 * - automatic membership (`autoAssignMembers`) for users with a verified
 *   address in a verified domain, or who signed in through one of the
 *   organization's SSO connections.
 *
 * The answers depend only on the identifier's domain and the realm's
 * configuration, never on whether an account exists, so routing reveals
 * nothing about accounts.
 */
@Injectable()
export class OrganizationHomeRealmService {
  private readonly logger = new Logger(OrganizationHomeRealmService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Whether any organization of the realm routes sign-ins by email domain
   * (the login page then lets the password be left empty).
   */
  async isActive(realmId: string): Promise<boolean> {
    const org = await this.prisma.organization.findFirst({
      where: { realmId, enabled: true, ssoRedirectByEmailDomain: true },
      select: { id: true },
    });
    return org !== null;
  }

  /**
   * The alias of the identity provider a sign-in as `identifier` goes to,
   * or null for the normal sign-in. Only an identifier with an `@` whose
   * domain an organization has verified is routed.
   */
  async identityProviderFor(
    realmId: string,
    identifier: string | undefined | null,
  ): Promise<string | null> {
    if (
      typeof identifier !== 'string' ||
      identifier.length > MAX_IDENTIFIER_LENGTH ||
      !identifier.includes('@')
    ) {
      return null;
    }
    const domain = emailDomain(identifier);
    if (!domain) return null;

    const orgs = await this.prisma.organization.findMany({
      where: {
        realmId,
        enabled: true,
        ssoRedirectByEmailDomain: true,
        verifiedDomains: { has: domain },
      },
      orderBy: { slug: 'asc' },
      select: {
        ssoConnections: {
          where: { enabled: true, identityProviderAlias: { not: null } },
          orderBy: { createdAt: 'asc' },
          select: { identityProviderAlias: true },
        },
      },
    });
    for (const org of orgs) {
      for (const conn of org.ssoConnections) {
        const alias = await this.enabledIdentityProvider(
          realmId,
          conn.identityProviderAlias,
        );
        if (alias) return alias;
      }
    }
    return null;
  }

  /**
   * The alias of an enabled identity provider of the realm named by a
   * `kc_idp_hint`, or null (an unknown or disabled alias is ignored, as
   * Keycloak does, and the login page is shown).
   */
  identityProviderByHint(
    realmId: string,
    hint: string | undefined | null,
  ): Promise<string | null> {
    return this.enabledIdentityProvider(realmId, hint);
  }

  private async enabledIdentityProvider(
    realmId: string,
    alias: string | undefined | null,
  ): Promise<string | null> {
    if (typeof alias !== 'string' || !alias || alias.length > 255) return null;
    const idp = await this.prisma.identityProvider.findUnique({
      where: { realmId_alias: { realmId, alias } },
      select: { alias: true, enabled: true },
    });
    return idp?.enabled ? idp.alias : null;
  }

  /**
   * The aliases of the identity providers that organizations made in the
   * organization admin portal. The sign-in page does not offer them as
   * buttons: they are reached by home-realm discovery, for the
   * organization's own users.
   */
  async managedIdentityProviderAliases(realmId: string): Promise<string[]> {
    const rows = await this.prisma.organizationSsoConnection.findMany({
      where: {
        managedIdentityProvider: true,
        identityProviderAlias: { not: null },
        organization: { realmId },
      },
      select: { identityProviderAlias: true },
    });
    return rows.map((r) => r.identityProviderAlias!);
  }

  /**
   * Whether the identity provider `alias` is the one an enabled
   * organization made in its admin portal, and `email` is in one of that
   * organization's verified domains. Such a provider is not trusted for
   * email across the realm (its `trustEmail` stays off): the organization
   * controls it, and has proved only that it controls those domains.
   */
  async managedProviderVouchesFor(
    realmId: string,
    alias: string,
    email: string | null | undefined,
  ): Promise<boolean> {
    if (typeof email !== 'string' || email.length > MAX_IDENTIFIER_LENGTH) {
      return false;
    }
    const domain = emailDomain(email);
    if (!domain) return false;
    const org = await this.prisma.organization.findFirst({
      where: {
        realmId,
        enabled: true,
        verifiedDomains: { has: domain },
        ssoConnections: {
          some: { managedIdentityProvider: true, identityProviderAlias: alias },
        },
      },
      select: { id: true },
    });
    return org !== null;
  }

  /**
   * Adds `user` to the organizations of the realm that have
   * `autoAssignMembers` on and either verified the domain of the user's
   * address, or (with `viaIdentityProviderAlias`) have an enabled SSO
   * connection through that identity provider. Only a verified address
   * counts: an unverified one proves nothing about who the user is.
   * Existing memberships (and their roles) are left as they are.
   *
   * Returns the ids of the organizations the user is a member of now
   * through this call. Never throws: a sign-in does not fail over it.
   */
  async autoAssignUserByEmailDomain(
    realmId: string,
    user: AutoAssignUser,
    options: { viaIdentityProviderAlias?: string } = {},
  ): Promise<string[]> {
    if (!user.emailVerified || !user.email) return [];
    const domain = emailDomain(user.email);
    const match: Prisma.OrganizationWhereInput[] = [];
    if (domain) match.push({ verifiedDomains: { has: domain } });
    if (options.viaIdentityProviderAlias) {
      match.push({
        ssoConnections: {
          some: {
            enabled: true,
            identityProviderAlias: options.viaIdentityProviderAlias,
          },
        },
      });
    }
    if (match.length === 0) return [];

    try {
      const orgs = await this.prisma.organization.findMany({
        where: { realmId, enabled: true, autoAssignMembers: true, OR: match },
        select: { id: true },
      });
      const assigned: string[] = [];
      for (const org of orgs) {
        await this.prisma.organizationMember.upsert({
          where: {
            organizationId_userId: { organizationId: org.id, userId: user.id },
          },
          create: { organizationId: org.id, userId: user.id, role: 'member' },
          update: {},
        });
        assigned.push(org.id);
      }
      return assigned;
    } catch (err) {
      this.logger.warn(
        `Could not add user ${user.id} to organizations by email domain: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }
}
