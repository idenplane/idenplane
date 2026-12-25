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
import { AdminWebhookEventType } from '../webhooks/webhook-event-types.js';
import type { AdminWebhookEvent } from '../webhooks/admin-webhook-events.js';
import type { OperationTypeValue } from '../events/event-types.js';
import { federationSecrets } from './federation-secrets.js';
import { LdapSyncLock } from './ldap-sync-lock.js';
import {
  LdapClientWrapper,
  LdapOperationError,
  normalizeDn,
  adAccountDisabled,
  type LdapUserEntry,
} from './ldap.client.js';
import {
  GROUP_MAPPER,
  MAX_GROUP_NESTING,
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

/** A webhook event of a sync's change, as the admin API's change sends it. */
type SyncWebhookEvent = AdminWebhookEvent & {
  operationType: OperationTypeValue;
  representation?: Record<string, unknown>;
};

const CHUNK = 1000;

interface IndexedUser {
  username: string;
  memberOf: string[];
}

interface LdapGroup {
  rawDn: string;
  /** Normalised DN. */
  dn: string;
  name: string;
  /** Membership attribute values (strategy "member"). */
  members: string[];
  /** Normalised DNs of the groups it is in (strategy "memberOf"). */
  memberOf: string[];
}

interface LocalUser {
  id: string;
  username: string;
  federationLink: string | null;
  federationExternalId: string | null;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  enabled: boolean;
  federationDisabled: boolean | null;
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

/** How an LDAP entry relates to the realm's users. */
export type LocalMatch<U> =
  | { kind: 'new' }
  | { kind: 'skip'; reason?: string }
  | { kind: 'linked'; user: U };

/**
 * The local user of an LDAP entry: the user of this provider holding the
 * entry's UUID, else the user of the entry's username when it is linked to
 * this provider and not to another entry (a user linked before UUIDs were
 * stored has none yet). A local user, or another provider's, of that name
 * is never taken over.
 */
export function matchLocalUser<
  U extends {
    username: string;
    federationLink: string | null;
    federationExternalId: string | null;
  },
>(
  federationId: string,
  entry: { uid: string; uuid: string },
  byUuid: Map<string, U>,
  byUsername: Map<string, U>,
): LocalMatch<U> {
  const byId = entry.uuid ? byUuid.get(entry.uuid) : undefined;
  if (byId) return { kind: 'linked', user: byId };
  const named = byUsername.get(entry.uid);
  if (!named) return { kind: 'new' };
  if (named.federationLink !== federationId) return { kind: 'skip' };
  if (
    entry.uuid &&
    named.federationExternalId &&
    named.federationExternalId !== entry.uuid
  ) {
    return {
      kind: 'skip',
      reason:
        'its username belongs to a user linked to another LDAP entry (a different UUID)',
    };
  }
  return { kind: 'linked', user: named };
}

/**
 * Every group that contains one of `groups` through nesting, following
 * `parents` at most MAX_GROUP_NESTING levels; a cycle ends the walk.
 */
export function ancestorGroups(
  groups: string[],
  parents: Map<string, Set<string>>,
): Set<string> {
  const found = new Set<string>(groups);
  let frontier = groups;
  for (let depth = 0; depth < MAX_GROUP_NESTING && frontier.length; depth++) {
    const next: string[] = [];
    for (const dn of frontier) {
      for (const parent of parents.get(dn) ?? []) {
        if (!found.has(parent)) {
          found.add(parent);
          next.push(parent);
        }
      }
    }
    frontier = next;
  }
  for (const g of groups) found.delete(g);
  return found;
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
    context: {
      adminUserId?: string;
      ipAddress?: string;
      scheduledAt?: Date;
    } = {},
  ): Promise<LdapSyncResult> {
    const lock = await LdapSyncLock.acquire(
      this.prisma,
      federation,
      requested,
      trigger,
      context.scheduledAt,
    );
    if (!lock) throw new SyncInProgressError();

    const mode: SyncMode =
      requested === 'changed' && federation.lastSuccessfulSyncAt
        ? 'changed'
        : 'full';
    const adminUserId =
      trigger === 'scheduled'
        ? 'system:ldap-sync'
        : (context.adminUserId ?? 'api-key');
    let result: LdapSyncResult | undefined;
    try {
      result = await this.run(federation, mode, adminUserId, lock);
      await lock.finish(true, result.message);
    } catch (err) {
      const message =
        err instanceof LdapOperationError
          ? err.message
          : `LDAP sync failed: ${err instanceof Error ? err.message.split('\n').pop() : 'unknown error'}`;
      // A failed finish may already have committed. Never release twice.
      if (!result) {
        try {
          await lock.finish(false, message);
        } catch {
          // An unreleased lock expires. Keep the original error for the audit.
        }
      }
      this.logger.warn(
        `Realm '${federation.realm.name}', provider '${federation.name}' (${trigger} ${mode} sync): ${message}`,
      );
      await this.audit(federation, trigger, context, {
        ok: false,
        mode,
        error: message,
      });
      throw err;
    }
    this.logger.log(
      `Realm '${federation.realm.name}', provider '${federation.name}' (${trigger}): ${result.message}`,
    );
    if (trigger === 'scheduled') {
      await this.audit(federation, trigger, context, { ok: true, result });
    }
    return result;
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
    adminUserId: string,
    lock: LdapSyncLock,
  ): Promise<LdapSyncResult> {
    lock.assertHeld();
    const client = createLdapClient(this.crypto, federation);
    // The users and groups it creates, updates and disables are sent as
    // the admin API's changes are (user.*, group.*), a page at a time.
    const emit = (events: SyncWebhookEvent[]) =>
      this.emitWebhooks(federation, adminUserId, events);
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
    // Local users that LDAP returned (matched or created), by id.
    const seen = new Set<string>();
    let ldapUsers = 0;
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
        lock.assertHeld();
        const users = entries.filter((e) => e.uid);
        result.total += entries.length;
        ldapUsers += users.length;
        for (const e of users) {
          if (groupMappers.length && mode === 'full') {
            index.set(normalizeDn(e.dn), {
              username: e.uid,
              memberOf: e.attributes['memberof'] ?? [],
            });
          }
        }
        const events: SyncWebhookEvent[] = [];
        await this.syncPage(
          federation,
          users,
          customIds,
          result,
          seen,
          events,
          lock,
        );
        await emit(events);
      },
    );

    if (mode === 'full' && federation.removeMissing === 'disable') {
      lock.assertHeld();
      const disabled = await this.disableMissing(
        federation,
        seen,
        ldapUsers,
        lock,
      );
      result.disabled += disabled.length;
      await emit(
        disabled.map((u) => ({
          eventType: AdminWebhookEventType.USER_UPDATED,
          ids: { userId: u.id },
          operationType: 'UPDATE',
          representation: { username: u.username, enabled: false },
        })),
      );
    }

    if (groupMappers.length) {
      if (mode === 'changed') {
        // Memberships live on the groups (or every user's memberOf): read
        // the whole directory's DNs, without the other attributes.
        await client.searchUsers(
          { attributes: [federation.usernameLdapAttr, 'memberOf'] },
          (entries) => {
            lock.assertHeld();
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
        lock.assertHeld();
        const events: SyncWebhookEvent[] = [];
        await this.syncGroups(
          federation,
          client,
          config,
          index,
          result.groups,
          events,
          lock,
        );
        await emit(events);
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

  private async emitWebhooks(
    federation: FederationForSync,
    adminUserId: string,
    events: SyncWebhookEvent[],
  ): Promise<void> {
    if (!events.length) return;
    await this.events
      .dispatchAdminWebhookEvents(federation.realmId, events, {
        adminUserId,
        resourceType: 'USER_FEDERATION',
        resourcePath: `/admin/realms/${federation.realm.name}/user-federation/${federation.id}/sync`,
      })
      .catch((err: Error) =>
        this.logger.warn(
          `Provider '${federation.name}': webhook events of the sync not queued: ${err.message}`,
        ),
      );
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

  /**
   * Creates, updates or skips each entry of a page. A linked user is found
   * by the entry's UUID first (so a renamed entry keeps its user and the
   * local username follows), then by username. A user of the same name
   * linked to another entry (a username given to someone new) is left
   * alone: the new entry must not take over the old account.
   */
  private async syncPage(
    federation: FederationForSync,
    entries: LdapUserEntry[],
    customIds: Map<string, string>,
    result: LdapSyncResult,
    seen: Set<string>,
    events: SyncWebhookEvent[],
    lock: LdapSyncLock,
  ): Promise<void> {
    if (!entries.length) return;
    const uuids = entries.map((e) => e.uuid).filter((u) => !!u);
    const locals: LocalUser[] = await this.prisma.user.findMany({
      where: {
        realmId: federation.realmId,
        OR: [
          { username: { in: entries.map((e) => e.uid) } },
          ...(uuids.length
            ? [
                {
                  federationLink: federation.id,
                  federationExternalId: { in: uuids },
                },
              ]
            : []),
        ],
      },
      select: {
        id: true,
        username: true,
        federationLink: true,
        federationExternalId: true,
        email: true,
        firstName: true,
        lastName: true,
        enabled: true,
        federationDisabled: true,
      },
    });
    const byUsername = new Map(locals.map((u) => [u.username, u]));
    const byUuid = new Map(
      locals
        .filter((u) => u.federationLink === federation.id)
        .filter((u) => u.federationExternalId)
        .map((u) => [u.federationExternalId!, u]),
    );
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
      lock.assertHeld();
      const mapped = mapUserAttributes(entry, federation.mappers);
      const match = matchLocalUser(federation.id, entry, byUuid, byUsername);
      try {
        if (match.kind === 'new') {
          const created = await this.createUser(
            federation,
            entry,
            mapped,
            customIds,
          );
          seen.add(created.id);
          result.added++;
          events.push({
            eventType: AdminWebhookEventType.USER_CREATED,
            ids: { userId: created.id },
            operationType: 'CREATE',
            representation: { username: entry.uid },
          });
          continue;
        }
        if (match.kind === 'skip') {
          if (match.reason) {
            this.logger.warn(
              `Provider '${federation.name}': user '${entry.uid}' skipped: ${match.reason}`,
            );
          }
          result.skipped++;
          continue;
        }
        const local = match.user;
        seen.add(local.id);
        const identity: { username?: string; federationExternalId?: string } =
          {};
        if (entry.uuid && local.federationExternalId !== entry.uuid) {
          identity.federationExternalId = entry.uuid;
        }
        if (local.username !== entry.uid) {
          const holder = byUsername.get(entry.uid);
          if (holder && holder.id !== local.id) {
            this.logger.warn(
              `Provider '${federation.name}': user '${local.username}' was renamed to '${entry.uid}' in LDAP, but that username is taken; kept '${local.username}'`,
            );
          } else {
            identity.username = entry.uid;
          }
        }
        const enabled = await this.syncAccountStatus(
          { id: federation.realmId, name: federation.realm.name },
          local,
          entry,
          federation.id,
          lock,
        );
        lock.assertHeld();
        const statusChanged = enabled !== local.enabled;
        const profileChanged = await this.updateUser(
          local,
          mapped,
          customIds,
          customValues.filter((v) => v.userId === local.id),
          identity,
        );
        if (statusChanged || profileChanged) {
          if (statusChanged && !enabled) result.disabled++;
          else result.updated++;
          events.push({
            eventType: AdminWebhookEventType.USER_UPDATED,
            ids: { userId: local.id },
            operationType: 'UPDATE',
            representation: {
              username: identity.username ?? local.username,
              ...(statusChanged ? { enabled } : {}),
            },
          });
        }
      } catch (err) {
        // A lost lease stops the whole sync, even in the middle of an entry.
        lock.assertHeld();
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
    const disabled = adAccountDisabled(entry) === true;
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
        enabled: !disabled,
        ...(disabled ? { federationDisabled: true } : {}),
        emailVerified: !!email,
        federationLink: federation.id,
        federationExternalId: entry.uuid || null,
        ...(attributes.length ? { attributes: { create: attributes } } : {}),
      },
      select: { id: true },
    });
  }

  /** Apply AD account status, sharing the admin API's session revocation. */
  async syncAccountStatus(
    realm: { id: string; name: string },
    local: Pick<LocalUser, 'id' | 'enabled' | 'federationDisabled'>,
    entry: LdapUserEntry,
    federationId: string,
    lock?: LdapSyncLock,
  ): Promise<boolean> {
    const disabled = adAccountDisabled(entry);
    if (disabled === undefined) return local.enabled;
    if (disabled && local.enabled) {
      const { count } = await this.prisma.user.updateMany({
        where: { id: local.id, federationLink: federationId, enabled: true },
        data: { enabled: false, federationDisabled: true },
      });
      if (count) await this.sessions.revokeAllUserSessions(realm, local.id);
      return false;
    }
    if (!disabled && !local.enabled && local.federationDisabled) {
      // Complete any interrupted revocation before a local account can use
      // sessions it held before the directory disabled it.
      await this.sessions.revokeAllUserSessions(realm, local.id);
      lock?.assertHeld();
      const { count } = await this.prisma.user.updateMany({
        where: {
          id: local.id,
          federationLink: federationId,
          enabled: false,
          federationDisabled: true,
        },
        data: { enabled: true, federationDisabled: null },
      });
      return count === 1;
    }
    return local.enabled;
  }

  /** Writes what changed; true if anything did. */
  private async updateUser(
    local: LocalUser,
    mapped: MappedUser,
    customIds: Map<string, string>,
    current: Array<{ attributeId: string; value: string }>,
    identity: { username?: string; federationExternalId?: string } = {},
  ): Promise<boolean> {
    const data: Record<string, string | boolean | null> = {};
    for (const [field, value] of Object.entries(mapped.fields)) {
      if (local[field as keyof LocalUser] !== value) data[field] = value;
    }
    if ('email' in data) data['emailVerified'] = !!data['email'];
    // A renamed entry renames the user; storing a missing UUID alone is
    // bookkeeping, not an update.
    if (identity.username) data['username'] = identity.username;
    let changed = Object.keys(data).length > 0;
    if (identity.federationExternalId) {
      data['federationExternalId'] = identity.federationExternalId;
    }

    const writes: Prisma.PrismaPromise<unknown>[] = [];
    if (Object.keys(data).length > 0) {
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

  /**
   * Disables the enabled linked users that LDAP did not return (`seen`
   * holds the ids of the users it did); returns them.
   */
  private async disableMissing(
    federation: FederationForSync,
    seen: Set<string>,
    ldapUsers: number,
    lock: LdapSyncLock,
  ): Promise<Array<{ id: string; username: string }>> {
    const linked = await this.prisma.user.findMany({
      where: {
        realmId: federation.realmId,
        federationLink: federation.id,
        enabled: true,
      },
      select: { id: true, username: true },
    });
    const missing = linked.filter((u) => !seen.has(u.id));
    if (!missing.length) return [];
    if (ldapUsers === 0) {
      // An empty result from a working directory is far more likely a
      // wrong Users DN or filter than every user being gone.
      this.logger.warn(
        `Provider '${federation.name}': LDAP returned no users; ${missing.length} linked users were not disabled`,
      );
      return [];
    }
    const realm = { id: federation.realmId, name: federation.realm.name };
    for (const batch of chunks(missing)) {
      lock.assertHeld();
      await this.prisma.user.updateMany({
        where: { id: { in: batch.map((u) => u.id) }, enabled: true },
        data: { enabled: false },
      });
      // Disabling signs the user out everywhere, as the admin API does.
      for (const u of batch) {
        await this.sessions.revokeAllUserSessions(realm, u.id);
      }
    }
    return missing;
  }

  private async syncGroups(
    federation: FederationForSync,
    client: LdapClientWrapper,
    config: GroupMapperConfig,
    index: Map<string, IndexedUser>,
    counts: NonNullable<LdapSyncResult['groups']>,
    events: SyncWebhookEvent[],
    lock: LdapSyncLock,
  ): Promise<void> {
    const ldapGroups: LdapGroup[] = [];
    const nameAttr = config.groupNameLdapAttr.toLowerCase();
    const memberAttr = config.membershipLdapAttr.toLowerCase();
    const attributes =
      config.retrieveStrategy === 'member'
        ? [config.groupNameLdapAttr, config.membershipLdapAttr]
        : [config.groupNameLdapAttr];
    // With memberOf, a group's own memberOf names the groups it is in.
    if (config.nestedGroups && config.retrieveStrategy === 'memberOf') {
      attributes.push('memberOf');
    }
    await client.searchGroups(
      {
        groupsDn: config.groupsDn,
        groupObjectClass: config.groupObjectClass,
        groupsFilter: config.groupsFilter,
        attributes,
        ...(config.retrieveStrategy === 'member'
          ? { rangedAttribute: memberAttr }
          : {}),
      },
      (entries) => {
        lock.assertHeld();
        for (const e of entries) {
          const name = e.attributes[nameAttr]?.[0];
          if (!name) continue;
          ldapGroups.push({
            rawDn: e.dn,
            dn: normalizeDn(e.dn),
            name,
            members:
              config.retrieveStrategy === 'member'
                ? (e.attributes[memberAttr] ?? [])
                : [],
            memberOf:
              config.retrieveStrategy === 'memberOf'
                ? (e.attributes['memberof'] ?? []).map(normalizeDn)
                : [],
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
      lock.assertHeld();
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
        for (const r of rows) {
          existing.set(r.name, r.id);
          events.push({
            eventType: AdminWebhookEventType.GROUP_CREATED,
            ids: { groupId: r.id },
            operationType: 'CREATE',
            representation: { name: r.name },
          });
        }
      }
    }

    // Who LDAP says is in which group, by username.
    const memberships = await this.groupMemberships(
      client,
      config,
      ldapGroups,
      index,
    );
    const idByDn = new Map(ldapGroups.map((g) => [g.dn, existing.get(g.name)]));
    const desired = new Map<string, Set<string>>();
    for (const [username, dns] of memberships) {
      const ids = new Set<string>();
      for (const dn of dns) {
        const id = idByDn.get(dn);
        if (id) ids.add(id);
      }
      desired.set(username, ids);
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
      lock.assertHeld();
      const { count } = await this.prisma.userGroup.createMany({
        data: batch,
        skipDuplicates: true,
      });
      counts.membershipsAdded += count;
      for (const m of batch) {
        events.push({
          eventType: AdminWebhookEventType.GROUP_MEMBER_ADDED,
          ids: { userId: m.userId, groupId: m.groupId },
          operationType: 'CREATE',
        });
      }
    }
    for (const batch of chunks(toRemove)) {
      lock.assertHeld();
      const { count } = await this.prisma.userGroup.deleteMany({
        where: { id: { in: batch.map((m) => m.id) } },
      });
      counts.membershipsRemoved += count;
      for (const m of batch) {
        events.push({
          eventType: AdminWebhookEventType.GROUP_MEMBER_REMOVED,
          ids: { userId: m.userId, groupId: m.groupId },
          operationType: 'DELETE',
        });
      }
    }
  }

  /**
   * The group DNs each user is in: direct memberships, and with
   * `nestedGroups` the groups that contain those (on Active Directory by
   * LDAP_MATCHING_RULE_IN_CHAIN, elsewhere by following the nesting among
   * the mapper's groups, bounded and cycle-safe).
   */
  private async groupMemberships(
    client: LdapClientWrapper,
    config: GroupMapperConfig,
    groups: LdapGroup[],
    index: Map<string, IndexedUser>,
  ): Promise<Map<string, Set<string>>> {
    const byDn = new Map(groups.map((g) => [g.dn, g]));
    const out = new Map<string, Set<string>>();
    const add = (username: string, dn: string) => {
      let set = out.get(username);
      if (!set) out.set(username, (set = new Set()));
      set.add(dn);
    };
    if (config.retrieveStrategy === 'member') {
      const usernames = new Set([...index.values()].map((u) => u.username));
      for (const g of groups) {
        for (const member of g.members) {
          if (config.membershipAttrType === 'UID') {
            if (usernames.has(member)) add(member, g.dn);
          } else {
            const user = index.get(normalizeDn(member));
            if (user) add(user.username, g.dn);
          }
        }
      }
    } else {
      for (const user of index.values()) {
        for (const dn of user.memberOf) {
          const nd = normalizeDn(dn);
          if (byDn.has(nd)) add(user.username, nd);
        }
      }
    }
    if (!config.nestedGroups) return out;

    if ((await client.serverInfo()).activeDirectory) {
      const usernames = new Set([...index.values()].map((u) => u.username));
      for (const g of groups) {
        await client.searchUsersInGroupChain(g.rawDn, (users) => {
          for (const u of users) {
            if (u.uid && usernames.has(u.uid)) add(u.uid, g.dn);
          }
        });
      }
      return out;
    }

    // Parents of each group, among the mapper's groups.
    const parents = new Map<string, Set<string>>();
    const link = (child: string, parent: string) => {
      if (child === parent || !byDn.has(child) || !byDn.has(parent)) return;
      let set = parents.get(child);
      if (!set) parents.set(child, (set = new Set()));
      set.add(parent);
    };
    for (const g of groups) {
      if (config.retrieveStrategy === 'member') {
        for (const member of g.members) link(normalizeDn(member), g.dn);
      } else {
        for (const parent of g.memberOf) link(g.dn, parent);
      }
    }
    for (const dns of out.values()) {
      for (const dn of ancestorGroups([...dns], parents)) dns.add(dn);
    }
    return out;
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
