import type { LdapEntry, LdapUserEntry } from './ldap.client.js';

/** The directory the mocked LDAP client serves. */
const directory: {
  users: Array<LdapUserEntry & { changedAt?: Date }>;
  groups: LdapEntry[];
  /** Serve as Active Directory (root DSE), with these chain members. */
  activeDirectory?: boolean;
  chainMembers?: Record<string, string[]>;
  waitForSearch?: Promise<void>;
  failWith?: Error;
  userSearches: Array<{ modifiedSince?: Date; attributes?: string[] }>;
} = { users: [], groups: [], userSearches: [] };

jest.mock('./ldap.client.js', () => {
  const actual =
    jest.requireActual<typeof import('./ldap.client.js')>('./ldap.client.js');
  return {
    ...actual,
    LdapClientWrapper: jest.fn().mockImplementation(() => ({
      searchUsers: jest.fn(
        async (
          options: { modifiedSince?: Date; attributes?: string[] },
          onPage: (users: LdapUserEntry[]) => Promise<void> | void,
        ) => {
          directory.userSearches.push(options);
          if (directory.waitForSearch) await directory.waitForSearch;
          if (directory.failWith) throw directory.failWith;
          const users = directory.users.filter(
            (u) =>
              !options.modifiedSince ||
              (u.changedAt && u.changedAt >= options.modifiedSince),
          );
          // Two entries per page, as the paged results control would.
          for (let i = 0; i < users.length; i += 2) {
            await onPage(users.slice(i, i + 2));
          }
        },
      ),
      serverInfo: jest.fn(async () => {
        await Promise.resolve();
        return {
          activeDirectory: !!directory.activeDirectory,
          passwordModify: false,
        };
      }),
      searchUsersInGroupChain: jest.fn(
        async (groupDn: string, onPage: (u: LdapUserEntry[]) => unknown) => {
          const uids = directory.chainMembers?.[groupDn] ?? [];
          await onPage(directory.users.filter((u) => uids.includes(u.uid)));
        },
      ),
      searchGroups: jest.fn(
        async (_search: unknown, onPage: (g: LdapEntry[]) => unknown) => {
          await onPage(directory.groups);
        },
      ),
    })),
  };
});

import {
  LdapSyncService,
  SyncInProgressError,
  ancestorGroups,
  matchLocalUser,
} from './ldap-sync.service.js';
import { LdapOperationError } from './ldap.client.js';
import { LdapSyncScheduler } from './ldap-sync.scheduler.js';
import { DEFAULT_MAPPERS, GROUP_MAPPER } from './ldap-mappers.js';
import { CryptoService } from '../crypto/crypto.service.js';

// ─── An in-memory stand-in for the Prisma calls the sync makes ──────────

interface UserRow {
  id: string;
  realmId: string;
  username: string;
  email: string | null;
  emailVerified: boolean;
  firstName: string | null;
  lastName: string | null;
  enabled: boolean;
  federationLink: string | null;
  federationExternalId: string | null;
  federationDisabled?: boolean | null;
}

function inList(value: unknown, cond: unknown): boolean {
  if (cond === undefined) return true;
  if (cond && typeof cond === 'object' && 'in' in cond) {
    return (cond as { in: unknown[] }).in.includes(value);
  }
  return value === cond;
}

/** The provider's conditional updates, including nested date filters. */
function matches(value: unknown, where: unknown): boolean {
  if (where instanceof Date) {
    return value instanceof Date && value.getTime() === where.getTime();
  }
  if (!where || typeof where !== 'object') return value === where;
  return Object.entries(where).every(([key, test]) => {
    if (key === 'OR') return (test as unknown[]).some((w) => matches(value, w));
    if (key === 'equals') return matches(value, test);
    if (key === 'lte') return value instanceof Date && value <= (test as Date);
    return matches((value as Record<string, unknown>)[key], test);
  });
}

function fakePrisma() {
  let seq = 0;
  const id = (p: string) => `${p}-${++seq}`;
  const db = {
    federation: {} as Record<string, unknown>,
    users: [] as UserRow[],
    customAttributes: [] as Array<{
      id: string;
      realmId: string;
      name: string;
    }>,
    userAttributes: [] as Array<{
      userId: string;
      attributeId: string;
      value: string;
    }>,
    groups: [] as Array<{ id: string; realmId: string; name: string }>,
    userGroups: [] as Array<{ id: string; userId: string; groupId: string }>,
  };
  const matchUser = (u: UserRow, w: Record<string, unknown>): boolean =>
    (!w['OR'] ||
      (w['OR'] as Array<Record<string, unknown>>).some((c) =>
        matchUser(u, c),
      )) &&
    inList(u.federationExternalId, w['federationExternalId']) &&
    inList(u.id, w['id']) &&
    inList(u.realmId, w['realmId']) &&
    inList(u.username, w['username']) &&
    inList(u.federationLink, w['federationLink']) &&
    inList(u.enabled, w['enabled']) &&
    inList(u.federationDisabled, w['federationDisabled']);
  const prisma = {
    $queryRaw: jest.fn(() => Promise.resolve([{ now: new Date() }])),
    userFederation: {
      findMany: jest.fn(),
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          if (!matches(db.federation, where)) return { count: 0 };
          Object.assign(db.federation, data);
          return { count: 1 };
        },
      ),
    },
    customAttribute: {
      findMany: jest.fn(
        ({ where }: { where: { realmId: string; name: { in: string[] } } }) =>
          db.customAttributes.filter(
            (a) =>
              a.realmId === where.realmId && where.name.in.includes(a.name),
          ),
      ),
    },
    user: {
      findMany: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        db.users.filter((u) => matchUser(u, where)).map((u) => ({ ...u })),
      ),
      create: jest.fn(
        ({
          data,
        }: {
          data: Omit<UserRow, 'id'> & {
            attributes?: {
              create: Array<{ attributeId: string; value: string }>;
            };
          };
        }) => {
          const { attributes, ...row } = data;
          if (
            db.users.some(
              (u) =>
                u.realmId === row.realmId &&
                (u.username === row.username ||
                  (row.email !== null && u.email === row.email)),
            )
          ) {
            throw new Error(
              'Unique constraint failed on the fields: (`realm_id`,`email`)',
            );
          }
          const user = { ...row, id: id('user') };
          db.users.push(user);
          for (const a of attributes?.create ?? []) {
            db.userAttributes.push({ userId: user.id, ...a });
          }
          return { id: user.id };
        },
      ),
      update: jest.fn(
        ({
          where,
          data,
        }: {
          where: { id: string };
          data: Partial<UserRow>;
        }) => {
          const user = db.users.find((u) => u.id === where.id)!;
          Object.assign(user, data);
          return Promise.resolve(user);
        },
      ),
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Partial<UserRow>;
        }) => {
          const rows = db.users.filter((u) => matchUser(u, where));
          rows.forEach((u) => Object.assign(u, data));
          return { count: rows.length };
        },
      ),
    },
    userAttribute: {
      findMany: jest.fn(
        ({
          where,
        }: {
          where: { userId: { in: string[] }; attributeId: { in: string[] } };
        }) =>
          db.userAttributes.filter(
            (a) =>
              where.userId.in.includes(a.userId) &&
              where.attributeId.in.includes(a.attributeId),
          ),
      ),
      deleteMany: jest.fn(
        ({ where }: { where: { userId: string; attributeId: string } }) => {
          db.userAttributes = db.userAttributes.filter(
            (a) =>
              a.userId !== where.userId || a.attributeId !== where.attributeId,
          );
          return Promise.resolve({ count: 1 });
        },
      ),
      upsert: jest.fn(
        ({
          create,
        }: {
          create: { userId: string; attributeId: string; value: string };
        }) => {
          const existing = db.userAttributes.find(
            (a) =>
              a.userId === create.userId &&
              a.attributeId === create.attributeId,
          );
          if (existing) existing.value = create.value;
          else db.userAttributes.push({ ...create });
          return Promise.resolve(create);
        },
      ),
    },
    group: {
      findMany: jest.fn(
        ({ where }: { where: { realmId: string; name: { in: string[] } } }) =>
          db.groups.filter(
            (g) =>
              g.realmId === where.realmId && where.name.in.includes(g.name),
          ),
      ),
      createMany: jest.fn(
        ({ data }: { data: Array<{ realmId: string; name: string }> }) => {
          for (const g of data) db.groups.push({ id: id('group'), ...g });
          return { count: data.length };
        },
      ),
    },
    userGroup: {
      findMany: jest.fn(
        ({
          where,
        }: {
          where: {
            groupId: { in: string[] };
            user: { federationLink: string };
          };
        }) =>
          db.userGroups.filter(
            (m) =>
              where.groupId.in.includes(m.groupId) &&
              db.users.find((u) => u.id === m.userId)?.federationLink ===
                where.user.federationLink,
          ),
      ),
      createMany: jest.fn(
        ({ data }: { data: Array<{ userId: string; groupId: string }> }) => {
          for (const m of data) db.userGroups.push({ id: id('ug'), ...m });
          return { count: data.length };
        },
      ),
      deleteMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) => {
        const before = db.userGroups.length;
        db.userGroups = db.userGroups.filter(
          (m) => !where.id.in.includes(m.id),
        );
        return { count: before - db.userGroups.length };
      }),
    },
    $transaction: jest.fn((ops: Array<Promise<unknown>>) => Promise.all(ops)),
  };
  return { db, prisma };
}

// ─── Fixtures ───────────────────────────────────────────────────────────

const crypto = new CryptoService();

function entry(
  uid: string,
  attrs: Record<string, string[]> = {},
  changedAt?: Date,
): LdapUserEntry & { changedAt?: Date } {
  return {
    dn: `uid=${uid},ou=people,dc=example,dc=test`,
    uid,
    uuid: `uuid-${uid}`,
    attributes: { uid: [uid], ...attrs },
    changedAt,
  };
}

function federation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'fed-1',
    realmId: 'realm-1',
    name: 'corp',
    connectionUrl: 'ldap://ldap.example.test',
    bindDn: 'cn=sync',
    bindCredential: 'x',
    startTls: false,
    connectionTimeout: 1000,
    usersDn: 'ou=people,dc=example,dc=test',
    userObjectClass: 'inetOrgPerson',
    usernameLdapAttr: 'uid',
    uuidLdapAttr: 'entryUUID',
    searchFilter: null,
    pageSize: 2,
    removeMissing: 'disable',
    enabled: true,
    importEnabled: true,
    syncMode: 'full',
    syncPeriod: 3600,
    syncStartedAt: null,
    lastSyncAt: null,
    lastSuccessfulSyncAt: null as Date | null,
    realm: { name: 'acme', enabled: true },
    mappers: DEFAULT_MAPPERS.map((m, i) => ({
      ...m,
      id: `m-${i}`,
      federationId: 'fed-1',
      createdAt: new Date(),
    })),
    ...overrides,
  } as never;
}

describe('LdapSyncService', () => {
  let db: ReturnType<typeof fakePrisma>['db'];
  let prisma: ReturnType<typeof fakePrisma>['prisma'];
  let events: {
    recordAdminEvent: jest.Mock;
    dispatchAdminWebhookEvents: jest.Mock;
  };
  let sessions: { revokeAllUserSessions: jest.Mock };
  let service: LdapSyncService;

  const localUser = (u: Partial<UserRow> & { username: string }): UserRow => {
    const row: UserRow = {
      id: `local-${u.username}`,
      realmId: 'realm-1',
      email: null,
      emailVerified: false,
      firstName: null,
      lastName: null,
      enabled: true,
      federationLink: 'fed-1',
      federationExternalId: `uuid-${u.username}`,
      ...u,
    };
    db.users.push(row);
    return row;
  };

  beforeEach(() => {
    ({ db, prisma } = fakePrisma());
    db.federation = federation();
    directory.waitForSearch = undefined;
    directory.users = [];
    directory.groups = [];
    directory.failWith = undefined;
    directory.activeDirectory = false;
    directory.chainMembers = undefined;
    directory.userSearches = [];
    events = {
      recordAdminEvent: jest.fn().mockResolvedValue(undefined),
      dispatchAdminWebhookEvents: jest.fn().mockResolvedValue(undefined),
    };
    sessions = {
      revokeAllUserSessions: jest.fn().mockResolvedValue(undefined),
    };
    service = new LdapSyncService(
      prisma as never,
      crypto,
      events as never,
      sessions as never,
    );
  });

  describe('full sync', () => {
    it('adds the LDAP users with the mapped attributes, page by page', async () => {
      directory.users = [
        entry('alice', {
          mail: ['alice@example.test'],
          givenname: ['Alice'],
          sn: ['Smith'],
        }),
        entry('bob', { givenname: ['Bob'] }),
        entry('carol', { mail: ['carol@example.test'] }),
      ];

      const result = await service.sync(federation(), 'full', 'manual');

      expect(result).toMatchObject({
        mode: 'full',
        total: 3,
        added: 3,
        updated: 0,
        disabled: 0,
        skipped: 0,
        failed: 0,
        synced: 3,
        groups: null,
      });
      expect(db.users).toEqual([
        expect.objectContaining({
          username: 'alice',
          email: 'alice@example.test',
          emailVerified: true,
          firstName: 'Alice',
          lastName: 'Smith',
          federationLink: 'fed-1',
          enabled: true,
        }),
        expect.objectContaining({
          username: 'bob',
          email: null,
          emailVerified: false,
          firstName: 'Bob',
        }),
        expect.objectContaining({ username: 'carol' }),
      ]);
      expect(db.federation).toMatchObject({
        lastSyncOk: true,
        syncStartedAt: null,
        lastSyncStatus:
          'Full sync: 3 added, 0 updated, 0 disabled, 0 skipped, 0 failed (3 in LDAP)',
      });
      expect(db.federation['lastSuccessfulSyncAt']).toBeInstanceOf(Date);
      // The interceptor audits a manual sync that succeeds.
      expect(events.recordAdminEvent).not.toHaveBeenCalled();
    });

    it('updates the mapped attributes of linked users, and clears removed ones', async () => {
      localUser({
        username: 'alice',
        email: 'old@example.test',
        emailVerified: false,
        firstName: 'Alice',
        lastName: 'Old',
      });
      localUser({ username: 'bob', firstName: 'Bob' });
      directory.users = [
        entry('alice', {
          mail: ['alice@example.test'],
          givenname: ['Alice'],
          sn: ['Smith'],
        }),
        entry('bob', { givenname: ['Bob'] }),
      ];

      const result = await service.sync(federation(), 'full', 'manual');

      expect(result).toMatchObject({ added: 0, updated: 1 });
      expect(db.users[0]).toMatchObject({
        email: 'alice@example.test',
        emailVerified: true,
        lastName: 'Smith',
      });
      expect(prisma.user.update).toHaveBeenCalledTimes(1);

      directory.users = [
        entry('alice', { givenname: ['Alice'] }),
        entry('bob'),
      ];
      await service.sync(federation(), 'full', 'manual');
      expect(db.users[0]).toMatchObject({
        email: null,
        emailVerified: false,
        lastName: null,
      });
      expect(db.users[1]).toMatchObject({ firstName: null });
    });

    it('maps an attribute to a custom attribute of the realm', async () => {
      db.customAttributes.push({
        id: 'ca-dept',
        realmId: 'realm-1',
        name: 'department',
      });
      const fed = federation();
      (fed as { mappers: unknown[] }).mappers.push({
        id: 'm-dept',
        name: 'department',
        mapperType: 'user-attribute-ldap-mapper',
        ldapAttribute: 'departmentNumber',
        userAttribute: 'department',
        config: {},
      });
      const bob = localUser({ username: 'bob' });
      db.userAttributes.push({
        userId: bob.id,
        attributeId: 'ca-dept',
        value: 'R&D',
      });
      directory.users = [
        entry('alice', { departmentnumber: ['Sales'] }),
        entry('bob', { departmentnumber: ['Ops'] }),
      ];

      const result = await service.sync(fed, 'full', 'manual');

      expect(result).toMatchObject({ added: 1, updated: 1 });
      const alice = db.users.find((u) => u.username === 'alice')!;
      expect(db.userAttributes).toEqual(
        expect.arrayContaining([
          { userId: alice.id, attributeId: 'ca-dept', value: 'Sales' },
          { userId: bob.id, attributeId: 'ca-dept', value: 'Ops' },
        ]),
      );
    });

    it('leaves a local user, or another provider’s, with the same username alone', async () => {
      localUser({
        username: 'alice',
        federationLink: null,
        firstName: 'Local',
      });
      localUser({ username: 'bob', federationLink: 'fed-2' });
      directory.users = [
        entry('alice', { givenname: ['Directory'] }),
        entry('bob'),
      ];

      const result = await service.sync(federation(), 'full', 'manual');

      expect(result).toMatchObject({ added: 0, updated: 0, skipped: 2 });
      expect(db.users[0]).toMatchObject({
        firstName: 'Local',
        federationLink: null,
      });
    });

    it('counts a user that cannot be written and goes on with the others', async () => {
      localUser({
        username: 'someone',
        federationLink: null,
        email: 'shared@example.test',
      });
      directory.users = [
        entry('alice', { mail: ['shared@example.test'] }),
        entry('bob'),
      ];

      const result = await service.sync(federation(), 'full', 'manual');

      expect(result).toMatchObject({ added: 1, failed: 1 });
      expect(db.users.map((u) => u.username)).toEqual(['someone', 'bob']);
    });

    it('disables and signs out AD accounts, and restores only accounts it disabled', async () => {
      const alice = localUser({ username: 'alice' });
      const bob = localUser({ username: 'bob', enabled: false });
      const locked = localUser({ username: 'locked' });
      const computedLock = localUser({ username: 'computed-lock' });
      directory.users = [
        entry('alice', { useraccountcontrol: ['514'] }),
        entry('bob', { useraccountcontrol: ['514'] }),
        entry('locked', { useraccountcontrol: ['528'] }),
        entry('computed-lock', {
          useraccountcontrol: ['512'],
          'msds-user-account-control-computed': ['16'],
        }),
        entry('imported-disabled', { useraccountcontrol: ['514'] }),
      ];
      const result = await service.sync(federation(), 'full', 'manual');
      expect(result.disabled).toBe(1);
      expect(alice).toMatchObject({ enabled: false, federationDisabled: true });
      expect(locked.enabled).toBe(true);
      expect(computedLock.enabled).toBe(true);
      expect(
        db.users.find((u) => u.username === 'imported-disabled'),
      ).toMatchObject({ enabled: false, federationDisabled: true });
      expect(bob.federationDisabled).toBeUndefined();
      expect(
        sessions.revokeAllUserSessions.mock.calls.map(([, id]) => id),
      ).toEqual([alice.id]);

      directory.users = directory.users.map((u) =>
        entry(u.uid, { useraccountcontrol: ['512'] }),
      );
      await service.sync(federation(), 'full', 'manual');
      expect(alice).toMatchObject({ enabled: true, federationDisabled: null });
      expect(locked.federationDisabled).toBeUndefined();
      expect(computedLock.federationDisabled).toBeUndefined();
      expect(bob.enabled).toBe(false);
    });

    it('disables (never deletes) linked users LDAP no longer returns, and signs them out', async () => {
      localUser({ username: 'alice' });
      const gone = localUser({ username: 'gone' });
      const local = localUser({ username: 'local', federationLink: null });
      const other = localUser({ username: 'other', federationLink: 'fed-2' });
      directory.users = [entry('alice')];

      const result = await service.sync(federation(), 'full', 'manual');

      expect(result.disabled).toBe(1);
      expect(gone.enabled).toBe(false);
      expect(local.enabled).toBe(true);
      expect(other.enabled).toBe(true);
      expect(db.users).toHaveLength(4);
      expect(sessions.revokeAllUserSessions).toHaveBeenCalledWith(
        { id: 'realm-1', name: 'acme' },
        gone.id,
      );
    });

    it('leaves missing users enabled with removeMissing "ignore"', async () => {
      const gone = localUser({ username: 'gone' });
      directory.users = [entry('alice')];

      const result = await service.sync(
        federation({ removeMissing: 'ignore' }),
        'full',
        'manual',
      );

      expect(result.disabled).toBe(0);
      expect(gone.enabled).toBe(true);
    });

    it('disables no one when LDAP returns no users at all', async () => {
      const alice = localUser({ username: 'alice' });

      const result = await service.sync(federation(), 'full', 'manual');

      expect(result).toMatchObject({ total: 0, disabled: 0 });
      expect(alice.enabled).toBe(true);
    });

    it('sends the users it creates, updates and disables as webhook events, a page at a time', async () => {
      localUser({ username: 'alice', firstName: 'Old' });
      localUser({ username: 'gone' });
      directory.users = [
        entry('alice', { givenname: ['Alice'] }),
        entry('bob'),
        entry('carol'),
      ];

      await service.sync(federation(), 'full', 'manual', {
        adminUserId: 'admin-7',
      });

      const sent = events.dispatchAdminWebhookEvents.mock.calls;
      // Two pages of users, then the disabled ones.
      expect(sent).toHaveLength(3);
      const bob = db.users.find((u) => u.username === 'bob')!;
      expect(sent[0]).toEqual([
        'realm-1',
        [
          {
            eventType: 'user.updated',
            ids: { userId: 'local-alice' },
            operationType: 'UPDATE',
            representation: { username: 'alice' },
          },
          {
            eventType: 'user.created',
            ids: { userId: bob.id },
            operationType: 'CREATE',
            representation: { username: 'bob' },
          },
        ],
        {
          adminUserId: 'admin-7',
          resourceType: 'USER_FEDERATION',
          resourcePath: '/admin/realms/acme/user-federation/fed-1/sync',
        },
      ]);
      expect(sent[1][1]).toEqual([
        expect.objectContaining({ eventType: 'user.created' }),
      ]);
      expect(sent[2][1]).toEqual([
        {
          eventType: 'user.updated',
          ids: { userId: 'local-gone' },
          operationType: 'UPDATE',
          representation: { username: 'gone', enabled: false },
        },
      ]);
    });

    it('still syncs when the webhook events cannot be queued', async () => {
      events.dispatchAdminWebhookEvents.mockRejectedValue(new Error('db down'));
      directory.users = [entry('alice')];
      await expect(
        service.sync(federation(), 'full', 'scheduled'),
      ).resolves.toMatchObject({ added: 1 });
    });

    it('does not re-enable a disabled user', async () => {
      const alice = localUser({ username: 'alice', enabled: false });
      directory.users = [entry('alice')];

      await service.sync(federation(), 'full', 'manual');

      expect(alice.enabled).toBe(false);
    });
  });

  describe('entry UUIDs', () => {
    it('stores the UUID of a created user', async () => {
      directory.users = [entry('alice')];
      await service.sync(federation(), 'full', 'manual');
      expect(db.users[0]).toMatchObject({
        username: 'alice',
        federationExternalId: 'uuid-alice',
      });
    });

    it('keeps the user of a renamed entry, and renames it', async () => {
      localUser({ username: 'alice', firstName: 'Alice' });
      directory.users = [
        {
          ...entry('alice.smith', { givenname: ['Alice'] }),
          uuid: 'uuid-alice',
        },
      ];

      const result = await service.sync(federation(), 'full', 'manual');

      expect(result).toMatchObject({ added: 0, updated: 1, disabled: 0 });
      expect(db.users).toHaveLength(1);
      expect(db.users[0]).toMatchObject({
        id: 'local-alice',
        username: 'alice.smith',
        enabled: true,
      });
    });

    it('keeps the old username when the new one is taken', async () => {
      localUser({ username: 'alice' });
      localUser({ username: 'alice.smith', federationLink: null });
      directory.users = [{ ...entry('alice.smith'), uuid: 'uuid-alice' }];

      const result = await service.sync(federation(), 'full', 'manual');

      expect(result).toMatchObject({ added: 0, disabled: 0 });
      expect(db.users.find((u) => u.id === 'local-alice')).toMatchObject({
        username: 'alice',
        enabled: true,
      });
    });

    it('never gives a user to a new entry with a former user’s username', async () => {
      localUser({ username: 'alice', firstName: 'Old Alice' });
      directory.users = [
        { ...entry('alice', { givenname: ['New Alice'] }), uuid: 'uuid-new' },
        entry('bob'),
      ];

      const result = await service.sync(federation(), 'full', 'manual');

      expect(result).toMatchObject({ added: 1, skipped: 1, disabled: 1 });
      expect(db.users.find((u) => u.id === 'local-alice')).toMatchObject({
        firstName: 'Old Alice',
        federationExternalId: 'uuid-alice',
        enabled: false,
      });
    });

    it('stores the UUID of a user linked before UUIDs were kept, without counting an update', async () => {
      localUser({ username: 'alice', federationExternalId: null });
      directory.users = [entry('alice')];

      const result = await service.sync(federation(), 'full', 'manual');

      expect(result).toMatchObject({ added: 0, updated: 0 });
      expect(db.users[0].federationExternalId).toBe('uuid-alice');
    });
  });

  describe('changed-users sync', () => {
    beforeEach(() => {
      db.federation['syncMode'] = 'changed';
    });

    it('reads only the entries changed since the last successful sync and disables no one', async () => {
      const since = new Date('2026-12-01T00:00:00Z');
      const gone = localUser({ username: 'gone' });
      localUser({ username: 'alice' });
      directory.users = [
        entry('alice', { sn: ['New'] }, new Date('2026-12-02T00:00:00Z')),
        entry('bob', {}, new Date('2026-11-01T00:00:00Z')),
      ];

      const result = await service.sync(
        federation({ lastSuccessfulSyncAt: since }),
        'changed',
        'scheduled',
      );

      expect(directory.userSearches[0].modifiedSince).toEqual(since);
      expect(result).toMatchObject({
        mode: 'changed',
        total: 1,
        updated: 1,
        added: 0,
        disabled: 0,
      });
      expect(gone.enabled).toBe(true);
      expect(result.message).toContain('Changed-users sync');
    });

    it('runs a full sync when there was no successful sync yet', async () => {
      directory.users = [entry('alice')];

      const result = await service.sync(federation(), 'changed', 'scheduled');

      expect(result.mode).toBe('full');
      expect(directory.userSearches[0].modifiedSince).toBeUndefined();
    });
  });

  describe('failures', () => {
    it('fails with the LDAP error, records it, audits it, and changes nothing', async () => {
      const alice = localUser({ username: 'alice' });
      directory.failWith = new LdapOperationError(
        'connect',
        'connect ECONNREFUSED 203.0.113.7:389',
      );

      await expect(
        service.sync(federation(), 'full', 'manual', {
          adminUserId: 'admin-1',
          ipAddress: '198.51.100.4',
        }),
      ).rejects.toThrow(
        'LDAP connection failed: connect ECONNREFUSED 203.0.113.7:389',
      );

      expect(alice.enabled).toBe(true);
      expect(db.federation).toMatchObject({
        lastSyncOk: false,
        lastSyncStatus:
          'LDAP connection failed: connect ECONNREFUSED 203.0.113.7:389',
        syncStartedAt: null,
      });
      expect(db.federation['lastSuccessfulSyncAt']).toBeNull();
      expect(events.recordAdminEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          realmId: 'realm-1',
          adminUserId: 'admin-1',
          operationType: 'UPDATE',
          resourceType: 'USER_FEDERATION',
          resourcePath: '/admin/realms/acme/user-federation/fed-1/sync',
          ipAddress: '198.51.100.4',
          representation: expect.objectContaining({
            ok: false,
            trigger: 'manual',
            error:
              'LDAP connection failed: connect ECONNREFUSED 203.0.113.7:389',
          }),
        }),
      );
    });

    it('refuses to start while another sync of the provider runs', async () => {
      db.federation['syncStartedAt'] = new Date();
      await expect(
        service.sync(federation(), 'full', 'manual'),
      ).rejects.toBeInstanceOf(SyncInProgressError);
      expect(directory.userSearches).toHaveLength(0);
    });
  });

  describe('clustered sync', () => {
    const start = new Date('2026-12-20T12:00:00Z');
    const hour = 3600_000;

    beforeEach(() => {
      jest.useFakeTimers({ now: start, doNotFake: ['nextTick'] });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    function pauseSearch() {
      let resume!: () => void;
      directory.waitForSearch = new Promise<void>((resolve) => {
        resume = resolve;
      });
      return resume;
    }

    function pauseHeartbeat() {
      let resume!: () => void;
      prisma.$queryRaw.mockReturnValueOnce(
        new Promise((resolve) => {
          resume = () => resolve([{ now: new Date() }]);
        }),
      );
      return resume;
    }

    it('renews a long sync and keeps its original changed-users checkpoint', async () => {
      const resume = pauseSearch();
      const running = service.sync(federation(), 'full', 'scheduled');
      await jest.advanceTimersByTimeAsync(2 * hour + 1);
      expect(db.federation['syncStartedAt']).toEqual(
        new Date(start.getTime() + 2 * hour),
      );
      await expect(
        service.sync(federation(), 'full', 'manual'),
      ).rejects.toBeInstanceOf(SyncInProgressError);
      expect(directory.userSearches).toHaveLength(1);

      resume();
      await running;
      expect(db.federation).toMatchObject({
        lastSuccessfulSyncAt: start,
        lastSyncAt: new Date(),
        syncStartedAt: null,
      });
      expect(jest.getTimerCount()).toBe(0);
    });

    it('waits for the in-flight heartbeat before releasing its new token', async () => {
      const resume = pauseSearch();
      const running = service.sync(federation(), 'full', 'manual');
      await jest.advanceTimersByTimeAsync(0);
      const finishHeartbeat = pauseHeartbeat();
      await jest.advanceTimersByTimeAsync(5 * 60_000);
      resume();
      await jest.advanceTimersByTimeAsync(0);
      expect(db.federation['syncStartedAt']).toEqual(start);
      finishHeartbeat();
      await running;
      expect(db.federation['syncStartedAt']).toBeNull();
      expect(jest.getTimerCount()).toBe(0);
    });

    it('takes over a crashed worker’s lease one hour after its last heartbeat', async () => {
      db.federation['syncStartedAt'] = start;
      await jest.advanceTimersByTimeAsync(hour - 1);
      await expect(
        service.sync(federation(), 'full', 'manual'),
      ).rejects.toBeInstanceOf(SyncInProgressError);
      await jest.advanceTimersByTimeAsync(1);
      await service.sync(federation(), 'full', 'manual');
      expect(db.federation['syncStartedAt']).toBeNull();
      expect(directory.userSearches).toHaveLength(1);
    });

    it('lets a second worker take over when the first heartbeat stalls past expiry', async () => {
      const resumeFirst = pauseSearch();
      const first = service.sync(federation(), 'full', 'scheduled');
      await jest.advanceTimersByTimeAsync(0);
      const unblockHeartbeat = pauseHeartbeat();
      await jest.advanceTimersByTimeAsync(hour);
      const resumeSecond = pauseSearch();
      const second = service.sync(federation(), 'full', 'manual');
      await jest.advanceTimersByTimeAsync(0);
      expect(directory.userSearches).toHaveLength(2);

      unblockHeartbeat();
      resumeFirst();
      await expect(first).rejects.toThrow('LDAP sync lock lost');
      expect(db.federation).toMatchObject({
        syncStartedAt: new Date(),
        lastSyncAt: null,
      });
      resumeSecond();
      await second;
      expect(db.federation).toMatchObject({
        syncStartedAt: null,
        lastSuccessfulSyncAt: new Date(),
      });
      expect(jest.getTimerCount()).toBe(0);
    });

    it('does not renew an expired lease when only the database clock has advanced', async () => {
      const resume = pauseSearch();
      const running = service.sync(federation(), 'full', 'manual');
      await jest.advanceTimersByTimeAsync(0);
      prisma.$queryRaw.mockResolvedValueOnce([
        { now: new Date(start.getTime() + hour) },
      ]);
      await jest.advanceTimersByTimeAsync(5 * 60_000);
      resume();
      await expect(running).rejects.toThrow('LDAP sync lock lost');
      expect(db.federation['syncStartedAt']).toEqual(start);
      expect(jest.getTimerCount()).toBe(0);
    });

    it.each(['success', 'failure'])(
      'does not release a replacement lease or overwrite its history on late %s',
      async (outcome) => {
        const resume = pauseSearch();
        const running = service.sync(federation(), 'full', 'scheduled');
        await jest.advanceTimersByTimeAsync(1);
        expect(directory.userSearches).toHaveLength(1);
        // The database has accepted another owner before this one finishes.
        const replacement = {
          syncStartedAt: new Date(),
          lastSyncStatus: 'another run',
          lastSyncAt: start,
          lastSuccessfulSyncAt: start,
        };
        Object.assign(db.federation, replacement);
        if (outcome === 'failure') {
          directory.failWith = new LdapOperationError('search', 'interrupted');
        }
        resume();
        await expect(running).rejects.toThrow(
          outcome === 'success' ? 'LDAP sync lock lost' : 'interrupted',
        );
        expect(db.federation).toMatchObject(replacement);
        expect(events.recordAdminEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            representation: expect.objectContaining({ ok: false }),
          }),
        );
        expect(jest.getTimerCount()).toBe(0);
      },
    );

    it('stops processing LDAP pages if a heartbeat no longer owns the lease', async () => {
      directory.users = [entry('alice')];
      const resume = pauseSearch();
      const running = service.sync(federation(), 'full', 'manual');
      await jest.advanceTimersByTimeAsync(1);
      const replacement = new Date();
      db.federation['syncStartedAt'] = replacement;
      await jest.advanceTimersByTimeAsync(5 * 60_000);
      expect(jest.getTimerCount()).toBe(0);
      resume();
      await expect(running).rejects.toThrow('LDAP sync lock lost');
      expect(db.users).toHaveLength(0);
      expect(db.federation['syncStartedAt']).toEqual(replacement);
    });

    it('does not re-enable an AD account after losing the lease during session revocation', async () => {
      const alice = localUser({
        username: 'alice',
        enabled: false,
        federationDisabled: true,
      });
      directory.users = [entry('alice', { useraccountcontrol: ['512'] })];
      sessions.revokeAllUserSessions.mockImplementationOnce(async () => {
        db.federation['syncStartedAt'] = new Date(start.getTime() + 1);
        await jest.advanceTimersByTimeAsync(5 * 60_000);
      });

      await expect(
        service.sync(federation(), 'full', 'scheduled'),
      ).rejects.toThrow('LDAP sync lock lost');
      expect(alice).toMatchObject({ enabled: false, federationDisabled: true });
      expect(prisma.user.updateMany).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    });

    it('stops on a heartbeat error and lets the unconfirmed lease expire', async () => {
      const resume = pauseSearch();
      const running = service.sync(federation(), 'full', 'manual');
      await jest.advanceTimersByTimeAsync(0);
      prisma.$queryRaw.mockRejectedValueOnce(new Error('db down'));
      await jest.advanceTimersByTimeAsync(5 * 60_000);
      resume();
      await expect(running).rejects.toThrow('LDAP sync lock lost');
      expect(db.federation['syncStartedAt']).toEqual(start);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('does not try to release twice if the result write cannot be confirmed', async () => {
      const resume = pauseSearch();
      const running = service.sync(federation(), 'full', 'manual');
      await jest.advanceTimersByTimeAsync(0);
      prisma.userFederation.updateMany.mockImplementationOnce(() => {
        throw new Error('connection lost');
      });
      resume();
      await expect(running).rejects.toThrow('connection lost');
      expect(prisma.userFederation.updateMany).toHaveBeenCalledTimes(2);
      expect(db.federation['syncStartedAt']).toEqual(start);
      expect(jest.getTimerCount()).toBe(0);
    });

    it.each([
      { syncPeriod: 7200 },
      { syncMode: 'on_demand' },
      { enabled: false },
      { importEnabled: false },
      { realm: { enabled: false } },
    ])('skips a stale schedule after a settings change %j', async (change) => {
      const lastSyncAt = new Date(start.getTime() - hour);
      Object.assign(db.federation, { lastSyncAt }, change);
      await expect(
        service.sync(federation({ lastSyncAt }), 'full', 'scheduled'),
      ).rejects.toBeInstanceOf(SyncInProgressError);
      expect(directory.userSearches).toHaveLength(0);
      expect(db.federation['syncStartedAt']).toBeNull();
    });

    it('lets only one leader run a due snapshot, even after the first releases', async () => {
      const lastSyncAt = new Date(start.getTime() - hour);
      db.federation['lastSyncAt'] = lastSyncAt;
      const snapshot = federation({ lastSyncAt });
      prisma.userFederation.findMany.mockResolvedValue([snapshot]);
      const leader = () =>
        new LdapSyncScheduler(
          prisma as never,
          { isLeader: () => true } as never,
          service,
        );
      await leader().tick();
      await jest.advanceTimersByTimeAsync(60_000);
      await leader().tick();
      expect(directory.userSearches).toHaveLength(1);
      expect(events.recordAdminEvent).toHaveBeenCalledTimes(1);
      expect(db.federation['lastSyncAt']).toEqual(start);

      // A fresh snapshot is due exactly one period after that attempt.
      prisma.userFederation.findMany.mockResolvedValue([
        federation({ lastSyncAt: start, lastSuccessfulSyncAt: start }),
      ]);
      await jest.advanceTimersByTimeAsync(hour - 60_000);
      await leader().tick();
      expect(directory.userSearches).toHaveLength(2);
    });

    it('respects a failed attempt and the current period, but allows manual retry', async () => {
      const previous = new Date(start.getTime() - hour);
      db.federation['lastSuccessfulSyncAt'] = previous;
      directory.failWith = new LdapOperationError('bind', 'unavailable');
      await expect(
        service.sync(federation(), 'full', 'scheduled'),
      ).rejects.toThrow('unavailable');
      expect(db.federation['lastSuccessfulSyncAt']).toEqual(previous);
      directory.failWith = undefined;
      await jest.advanceTimersByTimeAsync(60_000);
      // Two snapshots: never run, and just failed.
      for (const lastSyncAt of [null, start]) {
        await expect(
          service.sync(federation({ lastSyncAt }), 'full', 'scheduled'),
        ).rejects.toBeInstanceOf(SyncInProgressError);
      }
      expect(directory.userSearches).toHaveLength(1);
      await service.sync(federation({ lastSyncAt: start }), 'full', 'manual');
      expect(directory.userSearches).toHaveLength(2);
      expect(db.federation['lastSuccessfulSyncAt']).toEqual(new Date());
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  it('audits a scheduled sync with the system actor', async () => {
    directory.users = [entry('alice')];
    await service.sync(federation(), 'full', 'scheduled');
    expect(events.recordAdminEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        adminUserId: 'system:ldap-sync',
        representation: expect.objectContaining({
          ok: true,
          trigger: 'scheduled',
          result: expect.objectContaining({ added: 1 }),
        }),
      }),
    );
  });

  describe('group mapper', () => {
    const groupMapper = (
      config: Record<string, unknown>,
      ldapAttribute = '',
    ) => ({
      id: 'm-groups',
      name: 'groups',
      mapperType: GROUP_MAPPER,
      ldapAttribute,
      userAttribute: '',
      config: { groupsDn: 'ou=groups,dc=example,dc=test', ...config },
    });
    const withMapper = (
      m: unknown,
      overrides: Record<string, unknown> = {},
    ) => {
      const fed = federation(overrides);
      (fed as { mappers: unknown[] }).mappers.push(m);
      return fed;
    };
    const dn = (uid: string) => `uid=${uid},ou=people,dc=example,dc=test`;
    const memberships = () =>
      db.userGroups
        .map(
          (m) =>
            `${db.users.find((u) => u.id === m.userId)!.username}:${
              db.groups.find((g) => g.id === m.groupId)!.name
            }`,
        )
        .sort();

    it('creates the groups and syncs memberships from groupOfNames/member', async () => {
      db.groups.push({ id: 'g-existing', realmId: 'realm-1', name: 'ops' });
      db.groups.push({ id: 'g-local', realmId: 'realm-1', name: 'local-only' });
      const carol = localUser({ username: 'carol' });
      // A stale LDAP membership, and one in a group LDAP does not know.
      db.userGroups.push({
        id: 'ug-stale',
        userId: carol.id,
        groupId: 'g-existing',
      });
      db.userGroups.push({
        id: 'ug-local',
        userId: carol.id,
        groupId: 'g-local',
      });
      directory.users = [entry('alice'), entry('bob'), entry('carol')];
      directory.groups = [
        {
          dn: 'cn=dev,ou=groups,dc=example,dc=test',
          attributes: {
            cn: ['dev'],
            // DNs compare case- and space-insensitively.
            member: [dn('alice'), 'UID=Bob, ou=People,dc=example,dc=test'],
          },
        },
        {
          dn: 'cn=ops,ou=groups,dc=example,dc=test',
          attributes: { cn: ['ops'], member: [dn('bob'), 'uid=unknown,dc=x'] },
        },
      ];

      const result = await service.sync(
        withMapper(groupMapper({})),
        'full',
        'manual',
      );

      expect(result.groups).toEqual({
        created: 1,
        membershipsAdded: 3,
        membershipsRemoved: 1,
      });
      expect(db.groups.map((g) => g.name).sort()).toEqual([
        'dev',
        'local-only',
        'ops',
      ]);
      expect(memberships()).toEqual([
        'alice:dev',
        'bob:dev',
        'bob:ops',
        'carol:local-only',
      ]);
      // The group and membership changes are webhook events too.
      const groupEvents = events.dispatchAdminWebhookEvents.mock.calls
        .flatMap((c: unknown[]) => c[1] as Array<{ eventType: string }>)
        .filter((e) => e.eventType.startsWith('group.'));
      const dev = db.groups.find((g) => g.name === 'dev')!;
      expect(groupEvents).toEqual([
        expect.objectContaining({
          eventType: 'group.created',
          ids: { groupId: dev.id },
          representation: { name: 'dev' },
        }),
        ...[1, 2, 3].map(() =>
          expect.objectContaining({ eventType: 'group.member_added' }),
        ),
        {
          eventType: 'group.member_removed',
          ids: { userId: carol.id, groupId: 'g-existing' },
          operationType: 'DELETE',
        },
      ]);

      // A second run changes nothing.
      const again = await service.sync(
        withMapper(groupMapper({})),
        'full',
        'manual',
      );
      expect(again.groups).toEqual({
        created: 0,
        membershipsAdded: 0,
        membershipsRemoved: 0,
      });
    });

    it('reads memberships from the users’ memberOf', async () => {
      directory.users = [
        entry('alice', {
          memberof: ['CN=Dev,OU=Groups,DC=example,DC=test'],
        }),
        entry('bob'),
      ];
      directory.groups = [
        {
          dn: 'cn=dev,ou=groups,dc=example,dc=test',
          attributes: { cn: ['Dev'] },
        },
      ];

      const result = await service.sync(
        withMapper(groupMapper({ retrieveStrategy: 'memberOf' })),
        'full',
        'manual',
      );

      expect(result.groups).toMatchObject({ created: 1, membershipsAdded: 1 });
      expect(memberships()).toEqual(['alice:Dev']);
    });

    it('resolves nested groups from member DNs, ignoring a cycle', async () => {
      directory.users = [entry('alice'), entry('bob')];
      const g = (cn: string) => `cn=${cn},ou=groups,dc=example,dc=test`;
      directory.groups = [
        {
          dn: g('eng'),
          attributes: { cn: ['eng'], member: [dn('alice'), g('all')] },
        },
        {
          dn: g('backend'),
          attributes: { cn: ['backend'], member: [g('eng')] },
        },
        {
          dn: g('all'),
          attributes: { cn: ['all'], member: [g('backend'), dn('bob')] },
        },
      ];

      const flat = await service.sync(
        withMapper(groupMapper({})),
        'full',
        'manual',
      );
      expect(flat.groups).toMatchObject({ membershipsAdded: 2 });
      expect(memberships()).toEqual(['alice:eng', 'bob:all']);

      await service.sync(
        withMapper(groupMapper({ nestedGroups: true })),
        'full',
        'manual',
      );
      // eng is in backend, backend in all, all in eng: a cycle.
      expect(memberships()).toEqual([
        'alice:all',
        'alice:backend',
        'alice:eng',
        'bob:all',
        'bob:backend',
        'bob:eng',
      ]);
    });

    it('resolves nested groups from the groups’ own memberOf', async () => {
      const g = (cn: string) => `cn=${cn},ou=groups,dc=example,dc=test`;
      directory.users = [entry('alice', { memberof: [g('eng')] })];
      directory.groups = [
        { dn: g('eng'), attributes: { cn: ['eng'], memberof: [g('staff')] } },
        { dn: g('staff'), attributes: { cn: ['staff'] } },
      ];

      await service.sync(
        withMapper(
          groupMapper({ retrieveStrategy: 'memberOf', nestedGroups: true }),
        ),
        'full',
        'manual',
      );
      expect(memberships()).toEqual(['alice:eng', 'alice:staff']);
    });

    it('asks Active Directory for nested members with LDAP_MATCHING_RULE_IN_CHAIN', async () => {
      const g = (cn: string) => `CN=${cn},OU=Groups,DC=example,DC=test`;
      directory.activeDirectory = true;
      directory.users = [
        entry('alice', { memberof: [g('eng')] }),
        entry('bob'),
      ];
      directory.groups = [
        { dn: g('eng'), attributes: { cn: ['eng'] } },
        { dn: g('staff'), attributes: { cn: ['staff'] } },
      ];
      // The chain search also finds members through groups outside groupsDn.
      directory.chainMembers = {
        [g('eng')]: ['alice'],
        [g('staff')]: ['alice', 'bob'],
      };

      await service.sync(
        withMapper(
          groupMapper({ retrieveStrategy: 'memberOf', nestedGroups: true }),
        ),
        'full',
        'manual',
      );
      expect(memberships()).toEqual(['alice:eng', 'alice:staff', 'bob:staff']);
    });

    it('reads posixGroup memberUid values as usernames', async () => {
      directory.users = [entry('alice'), entry('bob')];
      directory.groups = [
        {
          dn: 'cn=staff,ou=groups,dc=example,dc=test',
          attributes: { cn: ['staff'], memberuid: ['bob', 'nobody'] },
        },
      ];

      await service.sync(
        withMapper(
          groupMapper(
            { groupObjectClass: 'posixGroup', membershipAttrType: 'UID' },
            'memberUid',
          ),
        ),
        'full',
        'manual',
      );

      expect(memberships()).toEqual(['bob:staff']);
    });

    it('reads every user’s DN for the groups on a changed-users sync', async () => {
      localUser({ username: 'alice' });
      directory.users = [entry('alice', {}, new Date('2026-01-01T00:00:00Z'))];
      directory.groups = [
        {
          dn: 'cn=dev,ou=groups,dc=example,dc=test',
          attributes: { cn: ['dev'], member: [dn('alice')] },
        },
      ];

      const result = await service.sync(
        withMapper(groupMapper({}), {
          lastSuccessfulSyncAt: new Date('2026-12-01T00:00:00Z'),
        }),
        'changed',
        'manual',
      );

      expect(result.total).toBe(0);
      expect(directory.userSearches[1]).toEqual({
        attributes: ['uid', 'memberOf'],
      });
      expect(memberships()).toEqual(['alice:dev']);
    });

    it('skips a group mapper with an invalid config', async () => {
      directory.users = [entry('alice')];
      const result = await service.sync(
        withMapper({ ...groupMapper({}), config: {} }),
        'full',
        'manual',
      );
      expect(result.groups).toBeNull();
    });
  });

  it('imports a user at first sign-in with the mapped attributes', async () => {
    const created = await service.importUser(
      federation(),
      entry('alice', { mail: ['alice@example.test'], sn: ['Smith'] }),
    );
    expect(db.users).toEqual([
      expect.objectContaining({
        id: created.id,
        username: 'alice',
        email: 'alice@example.test',
        emailVerified: true,
        lastName: 'Smith',
        federationLink: 'fed-1',
      }),
    ]);
  });
});

describe('ancestorGroups', () => {
  it('follows at most MAX_GROUP_NESTING levels', () => {
    const parents = new Map<string, Set<string>>();
    for (let i = 0; i < 30; i++) parents.set(`g${i}`, new Set([`g${i + 1}`]));
    const found = ancestorGroups(['g0'], parents);
    expect(found.size).toBe(20);
    expect(found.has('g20')).toBe(true);
    expect(found.has('g21')).toBe(false);
  });
});

describe('matchLocalUser', () => {
  const user = (over: Record<string, unknown> = {}) => ({
    username: 'alice',
    federationLink: 'fed-1',
    federationExternalId: 'u-1' as string | null,
    ...over,
  });
  it('prefers the UUID, then a linked user of the username', () => {
    const byUuid = new Map([['u-1', user({ username: 'old' })]]);
    expect(
      matchLocalUser('fed-1', { uid: 'alice', uuid: 'u-1' }, byUuid, new Map()),
    ).toMatchObject({ kind: 'linked', user: { username: 'old' } });
    expect(
      matchLocalUser(
        'fed-1',
        { uid: 'alice', uuid: '' },
        new Map(),
        new Map([['alice', user()]]),
      ),
    ).toMatchObject({ kind: 'linked' });
    expect(
      matchLocalUser(
        'fed-1',
        { uid: 'alice', uuid: 'u-2' },
        new Map(),
        new Map(),
      ),
    ).toEqual({ kind: 'new' });
  });
  it('skips a local user, another provider’s, or another entry’s', () => {
    for (const over of [
      { federationLink: null },
      { federationLink: 'fed-2' },
      { federationExternalId: 'u-9' },
    ]) {
      expect(
        matchLocalUser(
          'fed-1',
          { uid: 'alice', uuid: 'u-1' },
          new Map(),
          new Map([['alice', user(over)]]),
        ).kind,
      ).toBe('skip');
    }
  });
});
