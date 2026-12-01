import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CachedLookupsService } from '../cache/cached-lookups.service.js';
import { CustomAttributesService } from '../custom-attributes/custom-attributes.service.js';
import { loadUserGrants } from '../auth/user-grants.js';
import type { PolicySubject } from './policy-engine.js';

/**
 * The subject of an authorization decision, built by the server from what it
 * knows about the user. A caller of the decision API never supplies any of
 * it: it names the user with their access token, and the token's own claims
 * are added under `claims`.
 *
 * Policies address it as `subject.<field>`, e.g. `subject.roles`,
 * `subject.attributes.department`, `subject.claims.acr`.
 */
export interface DecisionSubject extends PolicySubject {
  userId: string;
  username: string;
  email: string | null;
  emailVerified: boolean;
  firstName: string | null;
  lastName: string | null;
  /** Realm roles, direct and through groups. */
  roles: string[];
  /** Client roles by client_id, direct and through groups. */
  clientRoles: Record<string, string[]>;
  /** The names of the groups the user is a member of (directly). */
  groups: string[];
  /** The same groups as paths from the top: `/engineering/backend`. */
  groupPaths: string[];
  /** The slugs of the enabled organizations the user is a member of. */
  organizations: string[];
  /** The user's role in each of those organizations, by slug. */
  organizationRoles: Record<string, string>;
  /** The user's custom attributes, by attribute name. */
  attributes: Record<string, string>;
  /** The claims of the access token the decision was asked with. */
  claims?: Record<string, unknown>;
  /** The scopes of that access token. */
  scopes?: string[];
}

/** What {@link buildSubject} is built from: rows the service loaded. */
export interface SubjectSource {
  user: {
    id: string;
    username: string;
    email: string | null;
    emailVerified: boolean;
    firstName: string | null;
    lastName: string | null;
  };
  realmRoles: string[];
  resourceAccess: Record<string, { roles: string[] }>;
  groups: Array<{ name: string; path: string }>;
  organizations: Array<{ slug: string; role: string }>;
  attributes: Array<{ name: string; value: string }>;
  /** The access token's claims, when the decision is asked with one. */
  claims?: Record<string, unknown>;
}

const unique = (values: string[]): string[] => [...new Set(values)];

/**
 * Builds the subject from loaded rows. Maps are built with
 * `Object.fromEntries`, so a name such as `__proto__` is an ordinary key
 * and never a prototype.
 */
export function buildSubject(src: SubjectSource): DecisionSubject {
  const subject: DecisionSubject = {
    userId: src.user.id,
    username: src.user.username,
    email: src.user.email,
    emailVerified: src.user.emailVerified,
    firstName: src.user.firstName,
    lastName: src.user.lastName,
    roles: unique(src.realmRoles),
    clientRoles: Object.fromEntries(
      Object.entries(src.resourceAccess).map(([client, { roles }]) => [
        client,
        unique(roles),
      ]),
    ),
    groups: unique(src.groups.map((g) => g.name)),
    groupPaths: unique(src.groups.map((g) => g.path)),
    organizations: unique(src.organizations.map((o) => o.slug)),
    organizationRoles: Object.fromEntries(
      src.organizations.map((o) => [o.slug, o.role]),
    ),
    attributes: Object.fromEntries(
      src.attributes.map((a) => [a.name, a.value]),
    ),
  };
  if (src.claims) {
    subject.claims = { ...src.claims };
    const scope = src.claims['scope'];
    subject.scopes =
      typeof scope === 'string' ? scope.split(' ').filter(Boolean) : [];
  }
  return subject;
}

/** How deep a group path is followed, against a cycle written to the database. */
const MAX_GROUP_DEPTH = 32;

/** Loads a user's subject attributes for a decision. */
@Injectable()
export class SubjectAttributesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookups: CachedLookupsService,
    private readonly customAttributes: CustomAttributesService,
  ) {}

  /**
   * The subject for user `userId` of realm `realmId`, or null when the realm
   * has no such user or the user is disabled. A user of another realm is
   * "no such user": nothing of theirs is read.
   */
  async forUser(
    realmId: string,
    userId: string,
    claims?: Record<string, unknown>,
  ): Promise<DecisionSubject | null> {
    const user = await this.lookups.userProfile(userId);
    if (!user || user.realmId !== realmId || !user.enabled) return null;

    const [grants, memberships, organizations, attributes] = await Promise.all([
      this.lookups.userGrants(userId, () =>
        loadUserGrants(this.prisma, this.customAttributes, userId),
      ),
      this.prisma.userGroup.findMany({
        where: { userId, group: { realmId } },
        select: { group: { select: { name: true, parentId: true } } },
      }),
      this.prisma.organizationMember.findMany({
        where: { userId, organization: { realmId, enabled: true } },
        select: { role: true, organization: { select: { slug: true } } },
      }),
      this.prisma.userAttribute.findMany({
        where: { userId, attribute: { realmId } },
        select: { value: true, attribute: { select: { name: true } } },
      }),
    ]);

    const groups = await Promise.all(
      memberships.map(async ({ group }) => ({
        name: group.name,
        path: await this.groupPath(group.name, group.parentId),
      })),
    );

    return buildSubject({
      user,
      realmRoles: grants.realmRoles,
      resourceAccess: grants.resourceAccess,
      groups,
      organizations: organizations.map((o) => ({
        slug: o.organization.slug,
        role: o.role,
      })),
      attributes: attributes.map((a) => ({
        name: a.attribute.name,
        value: a.value,
      })),
      claims,
    });
  }

  /** `/top/.../name`, following the parents of a group. */
  private async groupPath(
    name: string,
    parentId: string | null,
  ): Promise<string> {
    const names = [name];
    let next = parentId;
    for (let depth = 0; next && depth < MAX_GROUP_DEPTH; depth++) {
      const parent = await this.prisma.group.findUnique({
        where: { id: next },
        select: { name: true, parentId: true },
      });
      if (!parent) break;
      names.unshift(parent.name);
      next = parent.parentId;
    }
    return `/${names.join('/')}`;
  }
}
