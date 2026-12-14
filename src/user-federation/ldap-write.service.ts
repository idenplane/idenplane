import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { UserFederation, UserFederationMapper } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import {
  EMPTY_MEMBERSHIP_PLACEHOLDER,
  LDAP_ATTRIBUTE_OR_VALUE_EXISTS,
  LDAP_ENTRY_ALREADY_EXISTS,
  LDAP_NO_SUCH_ATTRIBUTE,
  LdapOperationError,
  escapeDnValue,
  normalizeDn,
  rangedAttributeName,
  parentDn,
  type LdapAttributeChange,
  type LdapClientWrapper,
  type LdapUserEntry,
  type LdapValueChange,
} from './ldap.client.js';
import {
  BUILTIN_USER_FIELDS,
  GROUP_MAPPER,
  USER_ATTRIBUTE_MAPPER,
  parseGroupMapperConfig,
  type BuiltinUserField,
  type GroupMapperConfig,
} from './ldap-mappers.js';
import { createLdapClient } from './ldap-sync.service.js';

/**
 * An LDAP write-back failure, as the admin API answers it: 409 when the
 * directory already has the entry, else 502.
 */
export function ldapWriteFailed(err: unknown): unknown {
  if (!(err instanceof LdapOperationError)) return err;
  if (err.code === LDAP_ENTRY_ALREADY_EXISTS) {
    return new ConflictException(`${err.message}; the change was not made`);
  }
  return new BadGatewayException(`${err.message}; the change was not made`);
}

/** A change made in LDAP, and how to take it back if the local one fails. */
export interface LdapUndo {
  undo(): Promise<void>;
}

/** The directory entry made for a new user (sync registrations). */
export interface CreatedLdapEntry extends LdapUndo {
  federationId: string;
  /** The entry's UUID, to store as the user's federationExternalId. */
  externalId: string | null;
  dn: string;
}

/** A new user, as their directory entry is made. */
export interface NewLdapUser {
  username: string;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  /** Custom attribute values by attribute name. */
  custom?: Record<string, string | null | undefined>;
}

/** The object classes most directories expect above a user class. */
const USER_CLASS_CHAINS: Record<string, string[]> = {
  inetorgperson: ['top', 'person', 'organizationalPerson', 'inetOrgPerson'],
  organizationalperson: ['top', 'person', 'organizationalPerson'],
  person: ['top', 'person'],
  user: ['top', 'person', 'organizationalPerson', 'user'],
};

/**
 * Active Directory userAccountControl: NORMAL_ACCOUNT (512), and with
 * ACCOUNTDISABLE (2) and PASSWD_NOTREQD (32) while it has no password.
 */
const AD_ACCOUNT_ENABLED = '512';
const AD_ACCOUNT_PENDING = '546';

/**
 * Keycloak's value for an attribute the schema requires and the user has
 * none for (sn of a person without a last name). Read back as no value.
 */
export const EMPTY_ATTRIBUTE_VALUE = ' ';

export type WritableFederation = UserFederation & {
  mappers: UserFederationMapper[];
};

/** A user as the write-back needs it. */
export interface FederatedUserRef {
  id: string;
  username: string;
  federationLink: string | null;
  federationExternalId?: string | null;
}

/** Profile values being changed; null (or '') clears one. */
export interface ProfileChanges {
  fields?: Partial<Record<BuiltinUserField, string | null | undefined>>;
  /** Custom attribute values by attribute name. */
  custom?: Record<string, string | null | undefined>;
}

/**
 * Write-back to LDAP for users linked to a WRITABLE provider (Keycloak's
 * "WRITABLE" edit mode). Callers write to LDAP first and commit the local
 * change only when that succeeded: every method throws LdapOperationError
 * when the directory refuses or cannot be reached, so the change is not
 * made at all. Writes are made as the provider's bind DN, and only over
 * ldaps:// or StartTLS.
 *
 * Users of READ_ONLY providers, and local users, are not touched: the
 * methods return false (or null) and the caller goes on as before.
 *
 * Group memberships are written for the groups a group mapper of the
 * provider reads. Entries are created, deleted and renamed only for a
 * provider with `syncRegistrations` on; a method that changed LDAP returns
 * an undo, which the caller runs when its own change then fails.
 */
@Injectable()
export class LdapWriteService {
  private readonly logger = new Logger(LdapWriteService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  /** The WRITABLE provider the user is linked to, or null. */
  async writableProvider(user: {
    federationLink: string | null;
  }): Promise<WritableFederation | null> {
    if (!user.federationLink) return null;
    const federation = await this.prisma.userFederation.findUnique({
      where: { id: user.federationLink },
      include: { mappers: true },
    });
    return federation?.editMode === 'WRITABLE' ? federation : null;
  }

  /**
   * Writes the changed profile values that the provider's attribute mappers
   * map (unmapped ones stay local). Returns true if anything was written.
   */
  async writeProfile(
    user: FederatedUserRef,
    changes: ProfileChanges,
  ): Promise<boolean> {
    const federation = await this.writableProvider(user);
    if (!federation) return false;
    const ldapChanges = profileChanges(federation.mappers, changes);
    if (!ldapChanges.length) return false;
    const client = createLdapClient(this.crypto, federation);
    const entry = await this.entryOf(client, user);
    await client.modifyEntry(entry.dn, ldapChanges);
    return true;
  }

  /**
   * Sets the user's password in LDAP. Returns false when the user is not
   * linked to a WRITABLE provider.
   */
  async writePassword(
    user: FederatedUserRef,
    password: string,
  ): Promise<boolean> {
    const federation = await this.writableProvider(user);
    if (!federation) return false;
    const client = createLdapClient(this.crypto, federation);
    const entry = await this.entryOf(client, user);
    await client.setPassword(entry.dn, password);
    return true;
  }

  /**
   * Checks the user's current password with a bind as their entry (a
   * password change asks for it). False on a wrong password or when the
   * directory cannot be reached.
   */
  async verifyPassword(
    user: FederatedUserRef,
    password: string,
  ): Promise<boolean> {
    const federation = await this.writableProvider(user);
    if (!federation || !password) return false;
    const client = createLdapClient(this.crypto, federation);
    try {
      const entry = await this.entryOf(client, user);
      return await client.verifyPassword(entry.dn, password);
    } catch {
      return false;
    }
  }

  // ─── Entries (sync registrations) ─────────────────────────────────────

  /**
   * The provider new users of the realm get a directory entry in: the
   * first (by priority) enabled WRITABLE one with syncRegistrations on.
   */
  async registrationProvider(
    realmId: string,
  ): Promise<WritableFederation | null> {
    return this.prisma.userFederation.findFirst({
      where: {
        realmId,
        enabled: true,
        editMode: 'WRITABLE',
        syncRegistrations: true,
      },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
      include: { mappers: true },
    });
  }

  /**
   * Creates the directory entry of a new user under the users DN, with
   * the attributes the provider's mappers map and the password (set in
   * LDAP, never stored here), when the realm has a registration provider.
   * Returns null when it has none: the user is a local one. The caller
   * creates the local user linked to the entry, and calls `undo()` when
   * that fails. Throws LdapOperationError (code 68 when the username or
   * DN is taken in the directory); nothing is left in LDAP then.
   */
  async createEntry(
    realmId: string,
    user: NewLdapUser,
    password?: string,
    temporary = false,
  ): Promise<CreatedLdapEntry | null> {
    const federation = await this.registrationProvider(realmId);
    if (!federation) return null;
    if (password && temporary) {
      throw new BadRequestException(
        'Temporary passwords are available only for local accounts',
      );
    }
    const client = createLdapClient(this.crypto, federation);
    if (await client.findUser({ username: user.username })) {
      throw new LdapOperationError(
        'write',
        `an LDAP entry with username '${user.username}' already exists`,
        LDAP_ENTRY_ALREADY_EXISTS,
      );
    }
    const activeDirectory = (await client.serverInfo()).activeDirectory;
    const attributes = newEntryAttributes(federation, user);
    if (activeDirectory)
      attributes['userAccountControl'] = [AD_ACCOUNT_PENDING];
    const rdnValue =
      Object.entries(attributes).find(
        ([name]) => name.toLowerCase() === federation.rdnLdapAttr.toLowerCase(),
      )?.[1][0] ?? user.username;
    const dn = `${federation.rdnLdapAttr}=${escapeDnValue(rdnValue)},${federation.usersDn}`;
    await client.addEntry(dn, attributes);
    const undo = async () => {
      try {
        await client.deleteEntry(dn);
      } catch (err) {
        this.logger.error(
          `Provider '${federation.name}': the entry '${dn}' made for a user that was not created could not be deleted: ${(err as Error).message}`,
        );
      }
    };
    try {
      if (password) {
        await client.setPassword(dn, password);
        if (activeDirectory) {
          await client.modifyEntry(dn, [
            { attribute: 'userAccountControl', values: [AD_ACCOUNT_ENABLED] },
          ]);
        }
      }
      const entry = await client.findUser({ username: user.username });
      return {
        federationId: federation.id,
        externalId: entry?.uuid || null,
        dn,
        undo,
      };
    } catch (err) {
      await undo();
      throw err;
    }
  }

  /**
   * Deletes the entry of a user linked to a provider with
   * syncRegistrations, before the user is deleted here. Returns false when
   * there is nothing to delete (another provider, or the entry is gone).
   */
  async deleteEntry(user: FederatedUserRef): Promise<boolean> {
    const federation = await this.managingProvider(user);
    if (!federation) return false;
    const client = createLdapClient(this.crypto, federation);
    const entry = await this.findEntry(client, user);
    if (!entry) return false;
    await client.deleteEntry(entry.dn);
    return true;
  }

  /**
   * Renames the entry of a user linked to a provider with
   * syncRegistrations: a modify DN when the username is the RDN, otherwise
   * the username attribute. Returns null when there is nothing to rename.
   * Throws LdapOperationError (code 68 when the name is taken in LDAP).
   */
  async renameEntry(
    user: FederatedUserRef,
    newUsername: string,
  ): Promise<LdapUndo | null> {
    if (newUsername === user.username) return null;
    const federation = await this.managingProvider(user);
    if (!federation) return null;
    const client = createLdapClient(this.crypto, federation);
    const entry = await this.entryOf(client, user);
    const taken = await client.findUser({ username: newUsername });
    if (taken && taken.dn !== entry.dn) {
      throw new LdapOperationError(
        'write',
        `an LDAP entry with username '${newUsername}' already exists`,
        LDAP_ENTRY_ALREADY_EXISTS,
      );
    }
    const usernameAttr = federation.usernameLdapAttr;
    if (usernameAttr.toLowerCase() === federation.rdnLdapAttr.toLowerCase()) {
      const newDn = `${federation.rdnLdapAttr}=${escapeDnValue(newUsername)},${parentDn(entry.dn)}`;
      await client.renameEntry(entry.dn, newDn);
      return { undo: () => client.renameEntry(newDn, entry.dn) };
    }
    const previous = entry.attributes[usernameAttr.toLowerCase()] ?? [];
    await client.modifyEntry(entry.dn, [
      { attribute: usernameAttr, values: [newUsername] },
    ]);
    return {
      undo: () =>
        client.modifyEntry(entry.dn, [
          { attribute: usernameAttr, values: previous },
        ]),
    };
  }

  // ─── Group memberships ────────────────────────────────────────────────

  /**
   * Adds the user to (or removes them from) the LDAP groups that a group
   * mapper of their WRITABLE provider reads into the realm group named
   * `groupName`: the group's membership attribute gets (or loses) the
   * user's DN, or their username with membershipAttrType UID. With
   * retrieveStrategy memberOf, the group's `member` gets the DN (memberOf
   * itself is kept by the directory). A groupOfNames losing its last
   * member keeps a placeholder, as the schema needs one.
   *
   * Returns null when no mapper manages the group (a local group, or a
   * local user): the caller goes on as before.
   */
  async writeGroupMembership(
    user: FederatedUserRef,
    groupName: string,
    operation: 'add' | 'remove',
  ): Promise<LdapUndo | null> {
    const federation = await this.writableProvider(user);
    if (!federation) return null;
    const configs = groupMapperConfigs(federation);
    if (!configs.length) return null;
    const client = createLdapClient(this.crypto, federation);
    const done: Array<{ dn: string; change: LdapValueChange }> = [];
    let entry: LdapUserEntry | null = null;
    for (const config of configs) {
      const attribute =
        config.retrieveStrategy === 'memberOf'
          ? 'member'
          : config.membershipLdapAttr;
      const groups = await client.findGroups({
        groupsDn: config.groupsDn,
        groupObjectClass: config.groupObjectClass,
        groupsFilter: config.groupsFilter,
        nameAttr: config.groupNameLdapAttr,
        name: groupName,
        attributes: [config.groupNameLdapAttr, attribute, 'objectClass'],
      });
      if (!groups.length) continue;
      entry ??= await this.entryOf(client, user);
      const byUid =
        config.retrieveStrategy === 'member' &&
        config.membershipAttrType === 'UID';
      const value = byUid ? entry.uid : entry.dn;
      for (const group of groups) {
        const changes = membershipChanges(
          group.attributes,
          attribute,
          value,
          operation,
          byUid,
        );
        // The user's own change comes last (after a placeholder's).
        const own = changes[changes.length - 1];
        if (!own) continue;
        await client.changeValues(
          group.dn,
          changes,
          operation === 'add'
            ? [LDAP_ATTRIBUTE_OR_VALUE_EXISTS]
            : [LDAP_NO_SUCH_ATTRIBUTE],
        );
        done.push({ dn: group.dn, change: own });
      }
    }
    if (!done.length) return null;
    return {
      undo: async () => {
        for (const { dn, change } of done.reverse()) {
          await client
            .changeValues(
              dn,
              [
                {
                  ...change,
                  operation: change.operation === 'add' ? 'delete' : 'add',
                },
              ],
              [LDAP_ATTRIBUTE_OR_VALUE_EXISTS, LDAP_NO_SUCH_ATTRIBUTE],
            )
            .catch((err: Error) =>
              this.logger.error(
                `Provider '${federation.name}': group '${dn}' could not be put back: ${err.message}`,
              ),
            );
        }
      },
    };
  }

  /**
   * Several membership changes of the realm group `groupName` at once (a
   * SCIM group request), each written as `writeGroupMembership` writes it.
   * A provider none of whose group mappers reads the group is asked once,
   * not once per user. When one change fails, those already made are
   * undone and the error is thrown. Returns null when nothing was written.
   */
  async writeGroupMemberships(
    changes: Array<{ user: FederatedUserRef; operation: 'add' | 'remove' }>,
    groupName: string,
  ): Promise<LdapUndo | null> {
    const done: LdapUndo[] = [];
    const undo = async () => {
      for (const change of [...done].reverse()) await change.undo();
    };
    const managed = new Map<string, boolean>();
    try {
      for (const { user, operation } of changes) {
        const link = user.federationLink;
        if (!link) continue;
        if (!managed.has(link)) {
          managed.set(link, await this.managesGroup(user, groupName));
        }
        if (!managed.get(link)) continue;
        const written = await this.writeGroupMembership(
          user,
          groupName,
          operation,
        );
        if (written) done.push(written);
      }
    } catch (err) {
      await undo();
      throw err;
    }
    return done.length ? { undo } : null;
  }

  /**
   * Whether a group mapper of the user's WRITABLE provider reads an LDAP
   * group into the realm group `groupName`.
   */
  private async managesGroup(
    user: FederatedUserRef,
    groupName: string,
  ): Promise<boolean> {
    const federation = await this.writableProvider(user);
    if (!federation) return false;
    const configs = groupMapperConfigs(federation);
    if (!configs.length) return false;
    const client = createLdapClient(this.crypto, federation);
    for (const config of configs) {
      const groups = await client.findGroups({
        groupsDn: config.groupsDn,
        groupObjectClass: config.groupObjectClass,
        groupsFilter: config.groupsFilter,
        nameAttr: config.groupNameLdapAttr,
        name: groupName,
        attributes: [config.groupNameLdapAttr],
      });
      if (groups.length) return true;
    }
    return false;
  }

  /** The user's WRITABLE provider, when it has syncRegistrations on. */
  private async managingProvider(
    user: FederatedUserRef,
  ): Promise<WritableFederation | null> {
    const federation = await this.writableProvider(user);
    return federation?.syncRegistrations ? federation : null;
  }

  /** The user's entry, or null when the directory no longer has it. */
  private async findEntry(
    client: LdapClientWrapper,
    user: FederatedUserRef,
  ): Promise<LdapUserEntry | null> {
    return user.federationExternalId
      ? client.findUser({ uuid: user.federationExternalId })
      : client.findUser({ username: user.username });
  }

  /** The user's directory entry: by its stored UUID, else by username. */
  private async entryOf(
    client: LdapClientWrapper,
    user: FederatedUserRef,
  ): Promise<LdapUserEntry> {
    const entry = user.federationExternalId
      ? await client.findUser({ uuid: user.federationExternalId })
      : await client.findUser({ username: user.username });
    if (!entry) {
      throw new LdapOperationError(
        'write',
        `the LDAP entry of user '${user.username}' was not found`,
      );
    }
    return entry;
  }
}

/** The provider's group mappers that parse (a broken one is skipped). */
function groupMapperConfigs(
  federation: WritableFederation,
): GroupMapperConfig[] {
  return federation.mappers
    .filter((m) => m.mapperType === GROUP_MAPPER)
    .map((m) => parseGroupMapperConfig(m).config)
    .filter((c): c is GroupMapperConfig => !!c);
}

/**
 * The modify that adds `value` to (or removes it from) a group's
 * membership attribute, given the group's current attributes; empty when
 * there is nothing to do. The user's own change is the last one. A
 * groupOfNames or groupOfUniqueNames losing its last member gets the
 * placeholder, which a member being added replaces. When the directory
 * returned the members in ranges (Active Directory, large groups), the
 * current values are not all known: the change is sent as is.
 */
export function membershipChanges(
  group: Record<string, string[]>,
  attribute: string,
  value: string,
  operation: 'add' | 'remove',
  byUid: boolean,
): LdapValueChange[] {
  const key = attribute.toLowerCase();
  if (rangedAttributeName(group, key)) {
    return [
      {
        operation: operation === 'add' ? 'add' : 'delete',
        attribute,
        values: [value],
      },
    ];
  }
  const current = group[key] ?? [];
  const same = (v: string) =>
    byUid ? v === value : normalizeDn(v) === normalizeDn(value);
  const mine = current.filter(same);
  if (operation === 'add') {
    if (mine.length) return [];
    const placeholders = byUid
      ? []
      : current.filter((v) => normalizeDn(v) === EMPTY_MEMBERSHIP_PLACEHOLDER);
    return [
      ...(placeholders.length
        ? [{ operation: 'delete' as const, attribute, values: placeholders }]
        : []),
      { operation: 'add', attribute, values: [value] },
    ];
  }
  if (!mine.length) return [];
  const classes = (group['objectclass'] ?? []).map((c) => c.toLowerCase());
  const needsMember =
    !byUid &&
    current.length === mine.length &&
    (classes.includes('groupofnames') ||
      classes.includes('groupofuniquenames'));
  return [
    ...(needsMember
      ? [
          {
            operation: 'add' as const,
            attribute,
            values: [EMPTY_MEMBERSHIP_PLACEHOLDER],
          },
        ]
      : []),
    { operation: 'delete', attribute, values: mine },
  ];
}

/** The object classes of a new user entry. */
export function userObjectClasses(
  federation: Pick<UserFederation, 'userObjectClass' | 'searchFilter'>,
): string[] {
  const classes = [
    ...(USER_CLASS_CHAINS[federation.userObjectClass.toLowerCase()] ?? [
      'top',
      federation.userObjectClass,
    ]),
  ];
  // Further classes a Keycloak import put in the search filter.
  for (const m of (federation.searchFilter ?? '').matchAll(
    /\(objectClass=([A-Za-z0-9-]+)\)/gi,
  )) {
    classes.push(m[1]);
  }
  const seen = new Set<string>();
  return classes.filter((c) => {
    const k = c.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * The attributes of a new user's entry: object classes, username (and
 * RDN), the values the attribute mappers map, and what a person entry
 * requires: cn (the full name, else the username) and sn (the last name,
 * else Keycloak's empty value).
 */
export function newEntryAttributes(
  federation: Pick<
    UserFederation,
    'userObjectClass' | 'searchFilter' | 'usernameLdapAttr' | 'rdnLdapAttr'
  > & {
    mappers: Array<
      Pick<
        UserFederationMapper,
        'mapperType' | 'ldapAttribute' | 'userAttribute'
      >
    >;
  },
  user: NewLdapUser,
): Record<string, string[]> {
  const attributes = new Map<string, { name: string; values: string[] }>();
  const set = (name: string, values: string[], keep = false) => {
    if (!values.length) return;
    if (keep && attributes.has(name.toLowerCase())) return;
    attributes.set(name.toLowerCase(), { name, values });
  };
  const classes = userObjectClasses(federation);
  set('objectClass', classes);
  for (const change of profileChanges(federation.mappers, {
    fields: {
      email: user.email ?? undefined,
      firstName: user.firstName ?? undefined,
      lastName: user.lastName ?? undefined,
    },
    custom: user.custom,
  })) {
    set(change.attribute, change.values);
  }
  set(federation.usernameLdapAttr, [user.username]);
  const lower = classes.map((c) => c.toLowerCase());
  if (lower.includes('person')) {
    const fullName = [user.firstName, user.lastName]
      .filter((v) => !!v && v.trim())
      .join(' ');
    set('cn', [fullName || user.username], true);
    set(
      'sn',
      [user.lastName?.trim() ? user.lastName : EMPTY_ATTRIBUTE_VALUE],
      true,
    );
  }
  set(federation.rdnLdapAttr, [user.username], true);
  return Object.fromEntries(
    [...attributes.values()].map((a) => [a.name, a.values]),
  );
}

/** The LDAP attributes that the mapped profile changes become. */
export function profileChanges(
  mappers: Array<
    Pick<UserFederationMapper, 'mapperType' | 'ldapAttribute' | 'userAttribute'>
  >,
  changes: ProfileChanges,
): LdapAttributeChange[] {
  const out: LdapAttributeChange[] = [];
  for (const m of mappers) {
    if (m.mapperType !== USER_ATTRIBUTE_MAPPER || !m.ldapAttribute) continue;
    const builtin = (BUILTIN_USER_FIELDS as readonly string[]).includes(
      m.userAttribute,
    );
    const source: Record<string, string | null | undefined> | undefined =
      builtin ? changes.fields : changes.custom;
    if (!source || !(m.userAttribute in source)) continue;
    const value = source[m.userAttribute];
    if (value === undefined) continue;
    out.push({ attribute: m.ldapAttribute, values: value ? [value] : [] });
  }
  return out;
}
