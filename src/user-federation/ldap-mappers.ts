import type { LdapEntry } from './ldap.client.js';

/**
 * LDAP mappers (Keycloak's "LDAP mappers"), stored in UserFederationMapper.
 *
 * - `user-attribute-ldap-mapper`: copies an LDAP attribute to a user field
 *   (`email`, `firstName`, `lastName`) or to a realm custom attribute (any
 *   other `userAttribute`, which must name a custom attribute of the realm).
 * - `group-ldap-mapper`: syncs the LDAP groups under `config.groupsDn` into
 *   realm groups of the same name, and the provider's users' memberships.
 */
export const USER_ATTRIBUTE_MAPPER = 'user-attribute-ldap-mapper';
export const GROUP_MAPPER = 'group-ldap-mapper';
export const MAPPER_TYPES = [USER_ATTRIBUTE_MAPPER, GROUP_MAPPER] as const;
export type MapperType = (typeof MAPPER_TYPES)[number];

/** The user fields an attribute mapper can write besides custom attributes. */
export const BUILTIN_USER_FIELDS = ['email', 'firstName', 'lastName'] as const;
export type BuiltinUserField = (typeof BUILTIN_USER_FIELDS)[number];

/** The mappers a new provider gets: what used to be hard-coded. */
export const DEFAULT_MAPPERS = [
  {
    name: 'email',
    mapperType: USER_ATTRIBUTE_MAPPER,
    ldapAttribute: 'mail',
    userAttribute: 'email',
    config: {},
  },
  {
    name: 'first name',
    mapperType: USER_ATTRIBUTE_MAPPER,
    ldapAttribute: 'givenName',
    userAttribute: 'firstName',
    config: {},
  },
  {
    name: 'last name',
    mapperType: USER_ATTRIBUTE_MAPPER,
    ldapAttribute: 'sn',
    userAttribute: 'lastName',
    config: {},
  },
];

/**
 * How group memberships are read:
 * - `member`: from the groups' membership attribute (`member` of
 *   groupOfNames, `uniqueMember`, or `memberUid` of posixGroup with
 *   membershipAttrType UID);
 * - `memberOf`: from the users' `memberOf` attribute (Active Directory, or
 *   OpenLDAP's memberof overlay).
 *
 * With `nestedGroups`, a user is also a member of every group that
 * contains (directly or through further groups) a group they are in, like
 * Keycloak's recursive strategy: on Active Directory through
 * LDAP_MATCHING_RULE_IN_CHAIN, elsewhere by following the nesting among the
 * groups the mapper reads (at most MAX_GROUP_NESTING levels; cycles are
 * ignored).
 */
export interface GroupMapperConfig {
  groupsDn: string;
  groupObjectClass: string;
  groupNameLdapAttr: string;
  groupsFilter?: string;
  retrieveStrategy: 'member' | 'memberOf';
  membershipLdapAttr: string;
  membershipAttrType: 'DN' | 'UID';
  /** Resolve nested group membership (default false). */
  nestedGroups: boolean;
}

/** How deep nested groups are followed, so a cycle or a deep tree ends. */
export const MAX_GROUP_NESTING = 20;

export interface MapperRow {
  name: string;
  mapperType: string;
  ldapAttribute: string;
  userAttribute: string;
  config: unknown;
}

/** Parses and checks a group mapper's config; returns problems, if any. */
export function parseGroupMapperConfig(
  mapper: Pick<MapperRow, 'ldapAttribute' | 'config'>,
): { config?: GroupMapperConfig; problems: string[] } {
  const raw =
    mapper.config && typeof mapper.config === 'object'
      ? (mapper.config as Record<string, unknown>)
      : {};
  const problems: string[] = [];
  const str = (key: string, fallback?: string): string => {
    const v = raw[key];
    if (v === undefined || v === null || v === '') {
      if (fallback === undefined) problems.push(`config.${key} is required`);
      return fallback ?? '';
    }
    if (typeof v !== 'string') {
      problems.push(`config.${key} must be a string`);
      return fallback ?? '';
    }
    return v;
  };
  const groupsDn = str('groupsDn');
  const groupObjectClass = str('groupObjectClass', 'groupOfNames');
  const groupNameLdapAttr = str('groupNameLdapAttr', 'cn');
  const groupsFilter = str('groupsFilter', '') || undefined;
  const retrieveStrategy = str('retrieveStrategy', 'member');
  const membershipAttrType = str('membershipAttrType', 'DN');
  if (retrieveStrategy !== 'member' && retrieveStrategy !== 'memberOf') {
    problems.push('config.retrieveStrategy must be "member" or "memberOf"');
  }
  if (membershipAttrType !== 'DN' && membershipAttrType !== 'UID') {
    problems.push('config.membershipAttrType must be "DN" or "UID"');
  }
  const nested = raw['nestedGroups'];
  if (nested !== undefined && nested !== null && typeof nested !== 'boolean') {
    problems.push('config.nestedGroups must be true or false');
  }
  const nestedGroups = nested === true;
  if (
    nestedGroups &&
    retrieveStrategy === 'member' &&
    membershipAttrType === 'UID'
  ) {
    problems.push(
      'config.nestedGroups needs DN membership: a UID member cannot name a group',
    );
  }
  if (groupsFilter && !/^\(.*\)$/.test(groupsFilter)) {
    problems.push('config.groupsFilter must be an LDAP filter in parentheses');
  }
  const membershipLdapAttr =
    mapper.ldapAttribute ||
    (retrieveStrategy === 'memberOf' ? 'memberOf' : 'member');
  if (problems.length) return { problems };
  return {
    problems,
    config: {
      groupsDn,
      groupObjectClass,
      groupNameLdapAttr,
      groupsFilter,
      retrieveStrategy:
        retrieveStrategy as GroupMapperConfig['retrieveStrategy'],
      membershipLdapAttr,
      membershipAttrType:
        membershipAttrType as GroupMapperConfig['membershipAttrType'],
      nestedGroups,
    },
  };
}

export interface MappedUser {
  /** Built-in fields, only those some mapper maps. */
  fields: Partial<Record<BuiltinUserField, string | null>>;
  /** Custom attribute values by attribute name; null clears the value. */
  custom: Record<string, string | null>;
}

/**
 * The user values an entry maps to. An attribute the entry lacks maps to
 * null, so a value removed in LDAP is removed locally too; so does a value
 * of spaces only (Keycloak's, and Idenplane's, filler for a required sn).
 */
export function mapUserAttributes(
  entry: LdapEntry,
  mappers: MapperRow[],
): MappedUser {
  const out: MappedUser = { fields: {}, custom: {} };
  for (const m of mappers) {
    if (m.mapperType !== USER_ATTRIBUTE_MAPPER) continue;
    const raw = entry.attributes[m.ldapAttribute.toLowerCase()]?.[0];
    const value = raw?.trim() ? raw : null;
    if ((BUILTIN_USER_FIELDS as readonly string[]).includes(m.userAttribute)) {
      out.fields[m.userAttribute as BuiltinUserField] = value;
    } else {
      out.custom[m.userAttribute] = value;
    }
  }
  return out;
}
