import { Injectable, Logger } from '@nestjs/common';
import type {
  Prisma,
  UserFederation,
  UserFederationMapper,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { EventsService } from '../events/events.service.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { federationSecrets } from './federation-secrets.js';
import {
  LdapClientWrapper,
  LdapOperationError,
  normalizeDn,
  type LdapUserEntry,
} from './ldap.client.js';
import {
  GROUP_MAPPER,
  USER_ATTRIBUTE_MAPPER,
  mapUserAttributes,
  parseGroupMapperConfig,
  type GroupMapperConfig,
  type MappedUser,
} from './ldap-mappers.js';

export type SyncMode = 'full' | 'changed';
export type SyncTrigger = 'manual' | 'scheduled';

export type FederationForSync = UserFederation & {
  mappers: UserFederationMapper[];
  realm: { name: string };
};

export interface LdapSyncResult {
  /** The sync that ran: a changed sync with no earlier success runs full. */
  mode: SyncMode;
  /** Users LDAP returned. */
  total: number;
  added: number;
  updated: number;
  disabled: number;
  /** LDAP users whose username is taken by a local or another provider's user. */
  skipped: number;
  /** Users that could not be written (a duplicate email, for example). */
  failed: number;
  groups: {
    created: number;
    membershipsAdded: number;
    membershipsRemoved: number;
  } | null;
  message: string;
  /** The users added; kept for clients of the earlier response. */
  synced: number;
}

/** Thrown when a sync of the same provider is already running. */
export class SyncInProgressError extends Error {
  constructor() {
    super('A sync of this provider is already running');
    this.name = 'SyncInProgressError';
  }
}

/** A lock older than this belongs to a process that died mid-sync. */
const SYNC_LOCK_STALE_MS = 60 * 60 * 1000;
const CHUNK = 1000;

interface IndexedUser {
  username: string;
  memberOf: string[];
}

interface LocalUser {
  id: string;
  username: string;
  federationLink: string | null;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
}

export function createLdapClient(
  crypto: CryptoService,
  federation: UserFederation,
): LdapClientWrapper {
  return new LdapClientWrapper(
    {
      connectionUrl: federation.connectionUrl,
      bindDn: federation.bindDn,
      bindCredential: federationSecrets.bindCredential(crypto, federation),
      startTls: federation.startTls,
      connectionTimeout: federation.connectionTimeout,
    },
    {
      usersDn: federation.usersDn,
      userObjectClass: federation.userObjectClass,
      usernameLdapAttr: federation.usernameLdapAttr,
      uuidLdapAttr: federation.uuidLdapAttr,
      searchFilter: federation.searchFilter ?? undefined,
      pageSize: federation.pageSize,
    },
  );
}

function chunks<T>(items: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

/**
 * Synchronises a provider's users (and, with a group mapper, its groups)
 * from LDAP into the realm:
 *
 * - LDAP users with no local user are created, linked to the provider;
 * - linked users get their mapped attributes updated;
 * - a full sync disables linked users that LDAP no longer returns, when
 *   the provider's `removeMissing` is "disable" (never deletes them);
 * - a local user, or one linked to another provider, with the same
 *   username is left alone and counted as skipped.
 *
 * A connection, bind or search failure fails the sync with that error: it
 * is recorded on the provider, logged and audited, and nothing is disabled.
 */
@Injectable()
export class LdapSyncService {
  private readonly logger = new Logger(LdapSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly events: EventsService,
    private readonly sessions: SessionsService,
  ) {}

  async sync(
    federation: FederationForSync,
    requested: SyncMode,
    trigger: SyncTrigger,
    actor: { adminUserId?: string; ipAddress?: string } = {},
  ): Promise<LdapSyncResult> {
    const startedAt = new Date();
    const { count } = await this.prisma.userFederation.updateMany({
      where: {
        id: federation.id,
        OR: [
          { syncStartedAt: null },
          {
            syncStartedAt: {
              lt: new Date(startedAt.getTime() - SYNC_LOCK_STALE_MS),
            },
          },
        ],
      },
      data: { syncStartedAt: startedAt },
    });
    if (count === 0) throw new SyncInProgressError();

    const mode: SyncMode =
      requested === 'changed' && federation.lastSuccessfulSyncAt
        ? 'changed'
        : 'full';
    try {
      const result = await this.run(federation, mode);
      await this.prisma.userFederation.updateMany({
        where: { id: federation.id },
        data: {
          lastSyncAt: new Date(),
          lastSyncOk: true,
          lastSyncStatus: result.message,
          lastSuccessfulSyncAt: startedAt,
          syncStartedAt: null,
        },
      });
      this.logger.log(
        `Realm '${federation.realm.name}', provider '${federation.name}' (${trigger}): ${result.message}`,
      );
      if (trigger === 'scheduled') {
        await this.audit(federation, trigger, actor, { ok: true, result });
      }
      return result;
    } catch (err) {
      const message =
        err instanceof LdapOperationError
          ? err.message
          : `LDAP sync failed: ${(err as Error).message.split('\n').pop()}`;
      try {
        await this.prisma.userFederation.updateMany({
          where: { id: federation.id },
          data: {
            lastSyncAt: new Date(),
            lastSyncOk: false,
            lastSyncStatus: message,
            syncStartedAt: null,
          },
        });
      } catch {
        // The lock goes stale and is taken over; the failure is logged below.
      }
      this.logger.warn(
        `Realm '${federation.realm.name}', provider '${federation.name}' (${trigger} ${mode} sync): ${message}`,
      );
      await this.audit(federation, trigger, actor, {
        ok: false,
        mode,
        error: message,
      });
      throw err;
    }
  }

  /**
   * Creates a local user for an LDAP entry (first-login import and sync),
   * with the mapped attributes, linked to the provider.
   */
  async importUser(
    federation: UserFederation & { mappers: UserFederationMapper[] },
    entry: LdapUserEntry,
  ): Promise<{ id: string }> {
    const customIds = await this.customAttributeIds(federation);
    return this.createUser(
      federation,
      entry,
      mapUserAttributes(entry, federation.mappers),
      customIds,
    );
  }

  private async run(
    federation: FederationForSync,
    mode: SyncMode,
  ): Promise<LdapSyncResult> {
    const client = createLdapClient(this.crypto, federation);
    const customIds = await this.customAttributeIds(federation);
    const groupMappers = this.groupMappers(federation);
    const result: LdapSyncResult = {
      mode,
      total: 0,
      added: 0,
      updated: 0,
      disabled: 0,
      skipped: 0,
      failed: 0,
      groups: null,
      message: '',
      synced: 0,
    };
    const seen = new Set<string>();
    // Users by normalised DN, for the group mappers.
    const index = new Map<string, IndexedUser>();

    await client.searchUsers(
      {
        modifiedSince:
          mode === 'changed'
            ? (federation.lastSuccessfulSyncAt ?? undefined)
            : undefined,
      },
      async (entries) => {
        const users = entries.filter((e) => e.uid);
        result.total += entries.length;
        for (const e of users) {
          seen.add(e.uid);
          if (groupMappers.length && mode === 'full') {
            index.set(normalizeDn(e.dn), {
              username: e.uid,
              memberOf: e.attributes['memberof'] ?? [],
            });
          }
        }
        await this.syncPage(federation, users, customIds, result);
      },
    );

    if (mode === 'full' && federation.removeMissing === 'disable') {
      result.disabled = await this.disableMissing(federation, seen);
    }

    if (groupMappers.length) {
      if (mode === 'changed') {
        // Memberships live on the groups (or every user's memberOf): read
        // the whole directory's DNs, without the other attributes.
        await client.searchUsers(
          { attributes: [federation.usernameLdapAttr, 'memberOf'] },
          (entries) => {
            for (const e of entries) {
              if (!e.uid) continue;
              index.set(normalizeDn(e.dn), {
                username: e.uid,
                memberOf: e.attributes['memberof'] ?? [],
              });
            }
          },
        );
      }
      result.groups = {
        created: 0,
        membershipsAdded: 0,
        membershipsRemoved: 0,
      };
      for (const config of groupMappers) {
        await this.syncGroups(federation, client, config, index, result.groups);
      }
    }

    result.synced = result.added;
    result.message = this.describe(result);
    return result;
  }

  private describe(r: LdapSyncResult): string {
    let message =
      `${r.mode === 'full' ? 'Full' : 'Changed-users'} sync: ${r.added} added, ` +
      `${r.updated} updated, ${r.disabled} disabled, ${r.skipped} skipped, ` +
      `${r.failed} failed (${r.total} ${r.mode === 'full' ? 'in LDAP' : 'changed in LDAP'})`;
    if (r.groups) {
      message +=
        `; groups: ${r.groups.created} created, ${r.groups.membershipsAdded} ` +
        `memberships added, ${r.groups.membershipsRemoved} removed`;
    }
    return message;
  }

  private groupMappers(federation: FederationForSync): GroupMapperConfig[] {
    const configs: GroupMapperConfig[] = [];
    for (const m of federation.mappers) {
      if (m.mapperType !== GROUP_MAPPER) continue;
      const { config, problems } = parseGroupMapperConfig(m);
      if (config) configs.push(config);
      else {
        this.logger.warn(
          `Provider '${federation.name}': group mapper '${m.name}' skipped: ${problems.join('; ')}`,
        );
      }
    }
    return configs;
  }

  /** Custom attribute ids by name, for the attribute mappers that use one. */
  private async customAttributeIds(
    federation: UserFederation & { mappers: UserFederationMapper[] },
  ): Promise<Map<string, string>> {
    const names = federation.mappers
      .filter(
        (m) =>
          m.mapperType === USER_ATTRIBUTE_MAPPER &&
          !['email', 'firstName', 'lastName'].includes(m.userAttribute),
      )
      .map((m) => m.userAttribute);
    if (!names.length) return new Map();
    const rows = await this.prisma.customAttribute.findMany({
      where: { realmId: federation.realmId, name: { in: names } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.name, r.id]));
  }

  private async syncPage(
    federation: FederationForSync,
    entries: LdapUserEntry[],
    customIds: Map<string, string>,
    result: LdapSyncResult,
  ): Promise<void> {
    if (!entries.length) return;
    const locals = await this.prisma.user.findMany({
      where: {
        realmId: federation.realmId,
        username: { in: entries.map((e) => e.uid) },
      },
      select: {
        id: true,
        username: true,
        federationLink: true,
        email: true,
        firstName: true,
        lastName: true,
      },
    });
    const byUsername = new Map(locals.map((u) => [u.username, u]));
    const linkedIds = locals
      .filter((u) => u.federationLink === federation.id)
      .map((u) => u.id);
    const customValues =
      customIds.size && linkedIds.length
        ? await this.prisma.userAttribute.findMany({
            where: {
              userId: { in: linkedIds },
              attributeId: { in: [...customIds.values()] },
            },
            select: { userId: true, attributeId: true, value: true },
          })
        : [];

    for (const entry of entries) {
      const mapped = mapUserAttributes(entry, federation.mappers);
      const local = byUsername.get(entry.uid);
      try {
        if (!local) {
          await this.createUser(federation, entry, mapped, customIds);
          result.added++;
        } else if (local.federationLink !== federation.id) {
          result.skipped++;
        } else if (
          await this.updateUser(
            local,
            mapped,
            customIds,
            customValues.filter((v) => v.userId === local.id),
          )
        ) {
          result.updated++;
        }
      } catch (err) {
        result.failed++;
        this.logger.warn(
          `Provider '${federation.name}': user '${entry.uid}' not synced: ${(err as Error).message.split('\n').pop()}`,
        );
      }
    }
  }

  private async createUser(
    federation: UserFederation,
    entry: LdapUserEntry,
    mapped: MappedUser,
    customIds: Map<string, string>,
  ): Promise<{ id: string }> {
    const email = mapped.fields.email ?? null;
    const attributes = Object.entries(mapped.custom)
      .filter(([name, value]) => value !== null && customIds.has(name))
      .map(([name, value]) => ({
        attributeId: customIds.get(name)!,
        value: value!,
      }));
    return this.prisma.user.create({
      data: {
        realmId: federation.realmId,
        username: entry.uid,
        email,
        firstName: mapped.fields.firstName ?? null,
        lastName: mapped.fields.lastName ?? null,
        enabled: true,
        emailVerified: !!email,
        federationLink: federation.id,
        ...(attributes.length ? { attributes: { create: attributes } } : {}),
      },
      select: { id: true },
    });
  }

  /** Writes what changed; true if anything did. */
  private async updateUser(
    local: LocalUser,
    mapped: MappedUser,
    customIds: Map<string, string>,
    current: Array<{ attributeId: string; value: string }>,
  ): Promise<boolean> {
    const data: Record<string, string | boolean | null> = {};
    for (const [field, value] of Object.entries(mapped.fields)) {
      if (local[field as keyof LocalUser] !== value) data[field] = value;
    }
    if ('email' in data) data['emailVerified'] = !!data['email'];

    const writes: Prisma.PrismaPromise<unknown>[] = [];
    let changed = Object.keys(data).length > 0;
    if (changed) {
      writes.push(this.prisma.user.update({ where: { id: local.id }, data }));
    }
    for (const [name, value] of Object.entries(mapped.custom)) {
      const attributeId = customIds.get(name);
      if (!attributeId) continue;
      const existing = current.find((c) => c.attributeId === attributeId);
      if (value === null) {
        if (!existing) continue;
        writes.push(
          this.prisma.userAttribute.deleteMany({
            where: { userId: local.id, attributeId },
          }),
        );
      } else if (existing?.value !== value) {
        writes.push(
          this.prisma.userAttribute.upsert({
            where: { userId_attributeId: { userId: local.id, attributeId } },
            create: { userId: local.id, attributeId, value },
            update: { value },
          }),
        );
      } else {
        continue;
      }
      changed = true;
    }
    if (writes.length) await this.prisma.$transaction(writes);
    return changed;
  }

  /** Disables the enabled linked users that LDAP did not return. */
  private async disableMissing(
    federation: FederationForSync,
    seen: Set<string>,
  ): Promise<number> {
    const linked = await this.prisma.user.findMany({
      where: {
        realmId: federation.realmId,
        federationLink: federation.id,
        enabled: true,
      },
      select: { id: true, username: true },
    });
    const missing = linked.filter((u) => !seen.has(u.username));
    if (!missing.length) return 0;
    if (seen.size === 0) {
      // An empty result from a working directory is far more likely a
      // wrong Users DN or filter than every user being gone.
      this.logger.warn(
        `Provider '${federation.name}': LDAP returned no users; ${missing.length} linked users were not disabled`,
      );
      return 0;
    }
    const realm = { id: federation.realmId, name: federation.realm.name };
    for (const batch of chunks(missing)) {
      await this.prisma.user.updateMany({
        where: { id: { in: batch.map((u) => u.id) }, enabled: true },
        data: { enabled: false },
      });
      // Disabling signs the user out everywhere, as the admin API does.
      for (const u of batch) {
        await this.sessions.revokeAllUserSessions(realm, u.id);
      }
    }
    return missing.length;
  }

  private async syncGroups(
    federation: FederationForSync,
    client: LdapClientWrapper,
    config: GroupMapperConfig,
    index: Map<string, IndexedUser>,
    counts: NonNullable<LdapSyncResult['groups']>,
  ): Promise<void> {
    const ldapGroups: Array<{ dn: string; name: string; members: string[] }> =
      [];
    const nameAttr = config.groupNameLdapAttr.toLowerCase();
    const memberAttr = config.membershipLdapAttr.toLowerCase();
    await client.searchGroups(
      {
        groupsDn: config.groupsDn,
        groupObjectClass: config.groupObjectClass,
        groupsFilter: config.groupsFilter,
        attributes:
          config.retrieveStrategy === 'member'
            ? [config.groupNameLdapAttr, config.membershipLdapAttr]
            : [config.groupNameLdapAttr],
      },
      (entries) => {
        for (const e of entries) {
          const name = e.attributes[nameAttr]?.[0];
          if (!name) continue;
          ldapGroups.push({
            dn: normalizeDn(e.dn),
            name,
            members: e.attributes[memberAttr] ?? [],
          });
        }
      },
    );

    // Realm groups of the same names: an existing one is reused.
    const names = [...new Set(ldapGroups.map((g) => g.name))];
    const existing = new Map<string, string>();
    for (const batch of chunks(names)) {
      const rows = await this.prisma.group.findMany({
        where: { realmId: federation.realmId, name: { in: batch } },
        select: { id: true, name: true },
      });
      for (const r of rows) existing.set(r.name, r.id);
    }
    const toCreate = names.filter((n) => !existing.has(n));
    if (toCreate.length) {
      const { count } = await this.prisma.group.createMany({
        data: toCreate.map((name) => ({
          realmId: federation.realmId,
          name,
          description: `Synced from LDAP provider ${federation.name}`,
        })),
        skipDuplicates: true,
      });
      counts.created += count;
      for (const batch of chunks(toCreate)) {
        const rows = await this.prisma.group.findMany({
          where: { realmId: federation.realmId, name: { in: batch } },
          select: { id: true, name: true },
        });
        for (const r of rows) existing.set(r.name, r.id);
      }
    }

    // Who LDAP says is in which group, by username.
    const desired = new Map<string, Set<string>>();
    const want = (username: string, groupId: string | undefined) => {
      if (!groupId) return;
      let set = desired.get(username);
      if (!set) desired.set(username, (set = new Set()));
      set.add(groupId);
    };
    if (config.retrieveStrategy === 'member') {
      const usernames = new Set([...index.values()].map((u) => u.username));
      for (const g of ldapGroups) {
        const groupId = existing.get(g.name);
        for (const member of g.members) {
          if (config.membershipAttrType === 'UID') {
            if (usernames.has(member)) want(member, groupId);
          } else {
            const user = index.get(normalizeDn(member));
            if (user) want(user.username, groupId);
          }
        }
      }
    } else {
      const byDn = new Map(ldapGroups.map((g) => [g.dn, existing.get(g.name)]));
      for (const user of index.values()) {
        for (const dn of user.memberOf) {
          want(user.username, byDn.get(normalizeDn(dn)));
        }
      }
    }

    // Reconcile the provider's users that LDAP returned, within these groups.
    const groupIds = [...new Set(existing.values())];
    const ldapUsernames = new Set([...index.values()].map((u) => u.username));
    const locals = (
      await this.prisma.user.findMany({
        where: { realmId: federation.realmId, federationLink: federation.id },
        select: { id: true, username: true },
      })
    ).filter((u) => ldapUsernames.has(u.username));
    const localIds = new Set(locals.map((u) => u.id));
    const current = groupIds.length
      ? await this.prisma.userGroup.findMany({
          where: {
            groupId: { in: groupIds },
            user: { federationLink: federation.id },
          },
          select: { id: true, userId: true, groupId: true },
        })
      : [];
    const have = new Set(current.map((m) => `${m.userId}:${m.groupId}`));
    const toAdd: Array<{ userId: string; groupId: string }> = [];
    const wanted = new Set<string>();
    for (const u of locals) {
      for (const groupId of desired.get(u.username) ?? []) {
        wanted.add(`${u.id}:${groupId}`);
        if (!have.has(`${u.id}:${groupId}`)) {
          toAdd.push({ userId: u.id, groupId });
        }
      }
    }
    const toRemove = current.filter(
      (m) => localIds.has(m.userId) && !wanted.has(`${m.userId}:${m.groupId}`),
    );
    for (const batch of chunks(toAdd)) {
      const { count } = await this.prisma.userGroup.createMany({
        data: batch,
        skipDuplicates: true,
      });
      counts.membershipsAdded += count;
    }
    for (const batch of chunks(toRemove)) {
      const { count } = await this.prisma.userGroup.deleteMany({
        where: { id: { in: batch.map((m) => m.id) } },
      });
      counts.membershipsRemoved += count;
    }
  }

  private async audit(
    federation: FederationForSync,
    trigger: SyncTrigger,
    actor: { adminUserId?: string; ipAddress?: string },
    outcome: Record<string, unknown>,
  ): Promise<void> {
    await this.events
      .recordAdminEvent({
        realmId: federation.realmId,
        adminUserId:
          trigger === 'scheduled'
            ? 'system:ldap-sync'
            : (actor.adminUserId ?? 'api-key'),
        operationType: 'UPDATE',
        resourceType: 'USER_FEDERATION',
        resourcePath: `/admin/realms/${federation.realm.name}/user-federation/${federation.id}/sync`,
        representation: { action: 'sync', trigger, ...outcome },
        ipAddress: actor.ipAddress,
      })
      .catch(() => undefined);
  }
}
