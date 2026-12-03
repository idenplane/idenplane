import { writeTransportProblem } from '../user-federation/ldap.client.js';
import {
  BUILTIN_USER_FIELDS,
  DEFAULT_MAPPERS,
  GROUP_MAPPER,
  USER_ATTRIBUTE_MAPPER,
} from '../user-federation/ldap-mappers.js';
import type {
  KeycloakComponent,
  KeycloakRealmExport,
} from './keycloak-types.js';

/** Keycloak's provider type of user storage (LDAP, Kerberos) components. */
export const KEYCLOAK_USER_STORAGE = 'org.keycloak.storage.UserStorageProvider';
/** Provider type of an LDAP provider's mappers (its sub-components). */
export const KEYCLOAK_LDAP_MAPPER =
  'org.keycloak.storage.ldap.mappers.LDAPStorageMapper';

/** Keycloak's mask for a secret in an admin console export. */
const MASKED = '**********';

export interface KeycloakLdapMapper {
  name: string;
  mapperType: string;
  ldapAttribute: string;
  userAttribute: string;
  config: Record<string, unknown>;
}

export interface KeycloakLdapProvider {
  /** The component id: Keycloak users name it in `federationLink`. */
  componentId?: string;
  name: string;
  /** Null: not in the export (masked or a vault reference). */
  bindCredential: string | null;
  data: {
    enabled: boolean;
    priority: number;
    connectionUrl: string;
    bindDn: string;
    startTls: boolean;
    connectionTimeout: number;
    usersDn: string;
    userObjectClass: string;
    usernameLdapAttr: string;
    rdnLdapAttr: string;
    uuidLdapAttr: string;
    searchFilter: string | null;
    syncMode: string;
    syncPeriod: number;
    importEnabled: boolean;
    editMode: string;
    syncRegistrations: boolean;
    removeMissing: string;
    pageSize: number;
  };
  mappers: KeycloakLdapMapper[];
  warnings: string[];
}

/**
 * Keycloak's LDAP user storage providers (`components` of type
 * UserStorageProvider, provider `ldap`) as Idenplane LDAP providers:
 *
 * - connection, users DN, object classes (the first one is the class, the
 *   others join the search filter), username, RDN and UUID attributes
 *   (`uuidLDAPAttribute`: entryUUID, objectGUID, nsuniqueid...);
 * - `editMode`: READ_ONLY and WRITABLE are kept (WRITABLE only over
 *   ldaps:// or StartTLS); UNSYNCED becomes READ_ONLY;
 * - `syncRegistrations` is kept for a WRITABLE provider (Idenplane also
 *   deletes and renames entries with it, as Keycloak does in WRITABLE);
 * - periodic sync: a changed-users period wins over a full one;
 * - mappers: attribute mappers to email, firstName, lastName or a custom
 *   attribute of the realm; group mappers with their strategy, the
 *   recursive strategy (LDAP_MATCHING_RULE_IN_CHAIN) and "preserve group
 *   inheritance" becoming `nestedGroups`. Other mapper types are listed in
 *   the warnings.
 *
 * A bind credential Keycloak masked ("**********") or kept in a vault is
 * not in the export: the provider is imported disabled.
 */
export function keycloakLdapProviders(
  data: KeycloakRealmExport,
  customAttributes: ReadonlySet<string>,
): KeycloakLdapProvider[] {
  const out: KeycloakLdapProvider[] = [];
  for (const component of data.components?.[KEYCLOAK_USER_STORAGE] ?? []) {
    if (component.providerId !== 'ldap') continue;
    out.push(ldapProvider(component, customAttributes));
  }
  return out;
}

function ldapProvider(
  component: KeycloakComponent,
  customAttributes: ReadonlySet<string>,
): KeycloakLdapProvider {
  const config = component.config ?? {};
  const get = (key: string): string | undefined => {
    const v = config[key]?.[0];
    return v === undefined || v === '' ? undefined : v;
  };
  const bool = (key: string, fallback: boolean) =>
    get(key) === undefined ? fallback : get(key) === 'true';
  const int = (key: string): number | undefined => {
    const v = Number(get(key));
    return Number.isFinite(v) && get(key) !== undefined ? v : undefined;
  };
  const name = component.name || 'ldap';
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(`LDAP provider '${name}': ${m}`);

  const classes = (get('userObjectClasses') ?? 'inetOrgPerson')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  const filters = classes.slice(1).map((c) => `(objectClass=${c})`);
  const custom = get('customUserSearchFilter');
  if (custom) filters.push(custom.startsWith('(') ? custom : `(${custom})`);
  const searchFilter =
    filters.length === 0
      ? null
      : filters.length === 1
        ? filters[0]
        : `(&${filters.join('')})`;

  const connectionUrl = (get('connectionUrl') ?? '').split(' ')[0];
  const startTls = bool('startTls', false);

  let editMode = get('editMode') ?? 'READ_ONLY';
  if (editMode === 'WRITABLE') {
    const problem = writeTransportProblem({ connectionUrl, startTls });
    if (problem) {
      warn(`editMode WRITABLE refused (${problem}); imported READ_ONLY`);
      editMode = 'READ_ONLY';
    }
  } else if (editMode !== 'READ_ONLY') {
    warn(
      `editMode ${editMode} is not supported (changes are not kept locally); imported READ_ONLY`,
    );
    editMode = 'READ_ONLY';
  }

  const changedPeriod = int('changedSyncPeriod') ?? -1;
  const fullPeriod = int('fullSyncPeriod') ?? -1;
  let syncMode = 'on_demand';
  let syncPeriod = 3600;
  if (changedPeriod > 0) {
    syncMode = 'changed';
    syncPeriod = changedPeriod;
    if (fullPeriod > 0) {
      warn(
        'both periodic syncs were on; only the changed-users sync is kept (run a full sync from the console when needed)',
      );
    }
  } else if (fullPeriod > 0) {
    syncMode = 'full';
    syncPeriod = fullPeriod;
  }
  syncPeriod = Math.max(60, syncPeriod);

  const anonymous = get('authType') === 'none';
  const secret = get('bindCredential');
  const bindCredential = anonymous
    ? ''
    : !secret || secret === MASKED || /^\$\{vault\./.test(secret)
      ? null
      : secret;
  if (bindCredential === null) {
    warn(
      'the bind credential is not in the export (masked or in a vault); imported disabled: set it and enable the provider',
    );
  }
  if (connectionUrl !== (get('connectionUrl') ?? '')) {
    warn('several connection URLs; only the first is kept');
  }

  const mappers = ldapMappers(component, customAttributes, warn);

  return {
    componentId: component.id,
    name,
    bindCredential,
    data: {
      enabled: bool('enabled', true) && bindCredential !== null,
      priority: Math.max(0, int('priority') ?? 0),
      connectionUrl,
      bindDn: anonymous ? '' : (get('bindDn') ?? ''),
      startTls,
      connectionTimeout: Math.max(1000, int('connectionTimeout') ?? 5000),
      usersDn: get('usersDn') ?? '',
      userObjectClass: classes[0] ?? 'inetOrgPerson',
      usernameLdapAttr: get('usernameLDAPAttribute') ?? 'uid',
      rdnLdapAttr: get('rdnLDAPAttribute') ?? 'uid',
      uuidLdapAttr: get('uuidLDAPAttribute') ?? 'entryUUID',
      searchFilter,
      syncMode,
      syncPeriod,
      importEnabled: bool('importEnabled', true),
      editMode,
      syncRegistrations:
        editMode === 'WRITABLE' && bool('syncRegistrations', false),
      removeMissing: 'disable',
      pageSize: bool('pagination', true)
        ? Math.min(10000, Math.max(1, int('batchSizeForSync') ?? 500))
        : 500,
    },
    mappers,
    warnings,
  };
}

/** Keycloak's own mappers of the operational timestamps: nothing to map. */
const TIMESTAMP_ATTRIBUTES = new Set(['createTimestamp', 'modifyTimestamp']);

function ldapMappers(
  component: KeycloakComponent,
  customAttributes: ReadonlySet<string>,
  warn: (m: string) => void,
): KeycloakLdapMapper[] {
  const subs = component.subComponents?.[KEYCLOAK_LDAP_MAPPER];
  if (!subs) return DEFAULT_MAPPERS.map((m) => ({ ...m }));
  const out: KeycloakLdapMapper[] = [];
  const names = new Set<string>();
  for (const sub of subs) {
    const config = sub.config ?? {};
    const get = (key: string) => config[key]?.[0] || undefined;
    const name = sub.name || sub.providerId || 'mapper';
    if (names.has(name)) continue;
    if (sub.providerId === 'user-attribute-ldap-mapper') {
      const ldapAttribute = get('ldap.attribute');
      const userAttribute = get('user.model.attribute');
      if (!ldapAttribute || !userAttribute) continue;
      // The provider's username attribute already gives the username.
      if (userAttribute === 'username') continue;
      if (TIMESTAMP_ATTRIBUTES.has(userAttribute)) continue;
      if (
        !(BUILTIN_USER_FIELDS as readonly string[]).includes(userAttribute) &&
        !customAttributes.has(userAttribute)
      ) {
        warn(
          `mapper '${name}' left out: '${userAttribute}' is not a custom attribute of the realm (create it, then add the mapper)`,
        );
        continue;
      }
      out.push({
        name,
        mapperType: USER_ATTRIBUTE_MAPPER,
        ldapAttribute,
        userAttribute,
        config: {},
      });
      names.add(name);
    } else if (sub.providerId === 'group-ldap-mapper') {
      const groupsDn = get('groups.dn');
      if (!groupsDn) {
        warn(`group mapper '${name}' left out: it has no groups DN`);
        continue;
      }
      const strategy =
        get('user.roles.retrieve.strategy') ??
        'LOAD_GROUPS_BY_MEMBER_ATTRIBUTE';
      const memberOf = strategy === 'GET_GROUPS_FROM_USER_MEMBEROF_ATTRIBUTE';
      const nestedGroups =
        strategy === 'LOAD_GROUPS_BY_MEMBER_ATTRIBUTE_RECURSIVELY' ||
        get('preserve.group.inheritance') === 'true';
      const membershipAttrType = get('membership.attribute.type') ?? 'DN';
      if (get('preserve.group.inheritance') === 'true') {
        warn(
          `group mapper '${name}': the group hierarchy is not recreated; members of a nested group are made members of the groups containing it (nestedGroups)`,
        );
      }
      if (nestedGroups && !memberOf && membershipAttrType === 'UID') {
        warn(
          `group mapper '${name}': nested groups need DN membership; imported without nestedGroups`,
        );
      }
      const filter = get('groups.ldap.filter');
      out.push({
        name,
        mapperType: GROUP_MAPPER,
        ldapAttribute: memberOf
          ? 'memberOf'
          : (get('membership.ldap.attribute') ?? 'member'),
        userAttribute: '',
        config: {
          groupsDn,
          groupObjectClass:
            (get('group.object.classes') ?? 'groupOfNames')
              .split(',')[0]
              .trim() || 'groupOfNames',
          groupNameLdapAttr: get('group.name.ldap.attribute') ?? 'cn',
          ...(filter
            ? { groupsFilter: filter.startsWith('(') ? filter : `(${filter})` }
            : {}),
          retrieveStrategy: memberOf ? 'memberOf' : 'member',
          membershipAttrType: membershipAttrType === 'UID' ? 'UID' : 'DN',
          nestedGroups:
            nestedGroups && (memberOf || membershipAttrType !== 'UID'),
        },
      });
      names.add(name);
    } else {
      warn(
        `mapper '${name}' (${sub.providerId ?? 'unknown type'}) is not supported and was left out`,
      );
    }
  }
  return out;
}
