import { ScimFilterParserService } from './filter-parser.service';
import { getPatchOperations } from './patch-request';
import { ScimException } from './scim-errors';
import { LdapOperationError } from '../user-federation/ldap.client';
import { ScimGroupsService } from './scim-groups.service';
import { SCIM_SCOPES } from './scim-access';
import type { PrismaService } from '../prisma/prisma.service';
import type { EventsService } from '../events/events.service';

const realm = {
  id: 'realm-1',
  name: 'acme',
  scimUserAutocreate: true,
  scimGroupSyncEnabled: true,
  scopes: SCIM_SCOPES,
};

const group = (overrides: Record<string, unknown> = {}) => ({
  id: 'g-1',
  realmId: realm.id,
  name: 'Engineering',
  description: 'Engineering',
  scimExternalId: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  ...overrides,
});

interface UserGroupWhere {
  groupId: string;
  userId?: { in?: string[]; notIn?: string[] };
}

function matches(key: string, where: UserGroupWhere): boolean {
  const [groupId, userId] = key.split('|');
  if (groupId !== where.groupId) return false;
  if (where.userId?.in && !where.userId.in.includes(userId)) return false;
  if (where.userId?.notIn?.includes(userId)) return false;
  return true;
}

/** A user linked to a WRITABLE LDAP provider, as the write-back gets it. */
const linkedUser = (id: string) => ({
  id,
  username: `user-${id}`,
  federationLink: 'fed-1',
  federationExternalId: `uuid-${id}`,
});

interface UserWhere {
  id?: { in: string[] };
  OR?: Array<{
    id?: { in: string[] };
    userGroups?: { some: { groupId: string } };
  }>;
}

function setup(
  existing = group(),
  ldap?: { ldapWrite: unknown; linked: string[] },
) {
  const members = new Set<string>([`${existing.id}|u-1`]);
  const prisma = {
    group: {
      findFirst: jest.fn(
        ({ where }: { where: Record<string, unknown> }): Promise<unknown> => {
          if (where['id'] === existing.id) {
            return Promise.resolve({
              ...existing,
              userGroups: [{ user: { id: 'u-1', username: 'ada' } }],
            });
          }
          return Promise.resolve(null);
        },
      ),
      findMany: jest.fn().mockResolvedValue([existing]),
      count: jest.fn().mockResolvedValue(1),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(group({ id: 'g-2', ...data })),
      ),
      update: jest.fn().mockResolvedValue(existing),
      delete: jest.fn().mockResolvedValue(existing),
    },
    user: {
      findMany: jest.fn(({ where }: { where: UserWhere }) => {
        if (!where.OR) {
          return Promise.resolve(where.id!.in.map((id) => ({ id })));
        }
        // The linked users the LDAP write-back asks for.
        return Promise.resolve(
          (ldap?.linked ?? [])
            .filter((id) =>
              where.OR!.some(
                (c) =>
                  c.id?.in.includes(id) ||
                  (c.userGroups &&
                    members.has(`${c.userGroups.some.groupId}|${id}`)),
              ),
            )
            .map(linkedUser),
        );
      }),
    },
    userFederation: {
      findMany: jest.fn(() => Promise.resolve(ldap ? [{ id: 'fed-1' }] : [])),
    },
    // The members of every group, as "groupId|userId".
    userGroup: {
      createMany: jest.fn(
        ({ data }: { data: Array<{ userId: string; groupId: string }> }) => {
          for (const m of data) members.add(`${m.groupId}|${m.userId}`);
          return Promise.resolve({ count: data.length });
        },
      ),
      deleteMany: jest.fn(({ where }: { where: UserGroupWhere }) => {
        for (const key of [...members]) {
          if (matches(key, where)) members.delete(key);
        }
        return Promise.resolve({ count: 0 });
      }),
      findMany: jest.fn(({ where }: { where: UserGroupWhere }) =>
        Promise.resolve(
          [...members]
            .filter((key) => matches(key, where))
            .map((key) => ({ userId: key.split('|')[1] })),
        ),
      ),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(
    (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma),
  );
  const events = { recordAdminEvent: jest.fn().mockResolvedValue(undefined) };
  const service = new ScimGroupsService(
    prisma as unknown as PrismaService,
    events as unknown as EventsService,
    new ScimFilterParserService(),
    ldap?.ldapWrite as never,
  );
  return { service, prisma, events };
}

/** The webhook events of the n-th recorded admin event. */
const webhookEventsOf = (events: { recordAdminEvent: jest.Mock }, n = 0) =>
  (events.recordAdminEvent.mock.calls[n][0] as { webhookEvents?: unknown })
    .webhookEvents;

const ops = (operations: unknown[]) =>
  getPatchOperations({ Operations: operations });

const includeOf = (mock: jest.Mock) =>
  (mock.mock.calls[0][0] as { include?: unknown }).include;

describe('ScimGroupsService', () => {
  describe('reads', () => {
    it('returns member references without usernames to a groups-only reader', async () => {
      const { service, prisma } = setup();
      const g = await service.findById(
        { ...realm, scopes: ['groups:read'] },
        'g-1',
      );
      expect(g.members?.[0]).toMatchObject({ value: 'u-1', type: 'User' });
      expect(g.members?.[0]).not.toHaveProperty('display');
      expect(includeOf(prisma.group.findFirst)).toMatchObject({
        userGroups: {
          select: { user: { select: { id: true, username: false } } },
        },
      });
    });

    it('does not fetch group members for a write-only response', async () => {
      const { service, prisma } = setup();
      await service.findById({ ...realm, scopes: ['groups:write'] }, 'g-1', {
        attributes: ['members'],
      });
      expect(includeOf(prisma.group.findFirst)).toBeUndefined();
    });

    it('does not load members when they are excluded or not asked for', async () => {
      const { service, prisma } = setup();
      const g = await service.findById(realm, 'g-1', {
        excludedAttributes: ['members'],
      });
      expect(includeOf(prisma.group.findFirst)).toBeUndefined();
      expect(g).not.toHaveProperty('members');

      await service.findAll(realm, { attributes: ['displayName'] });
      expect(includeOf(prisma.group.findMany)).toBeUndefined();
    });

    it('loads and returns members by default', async () => {
      const { service, prisma } = setup();
      const g = await service.findById(realm, 'g-1');
      expect(includeOf(prisma.group.findFirst)).toBeDefined();
      expect(g.members).toEqual([
        {
          value: 'u-1',
          display: 'ada',
          type: 'User',
          $ref: 'http://localhost:3000/scim/v2/acme/Users/u-1',
        },
      ]);
    });

    it('returns externalId when one is stored', async () => {
      const { service } = setup(group({ scimExternalId: 'entra-gid' }));
      expect((await service.findById(realm, 'g-1')).externalId).toBe(
        'entra-gid',
      );
    });
  });

  describe('patch', () => {
    it('returns null (204) without a projection, the group with one', async () => {
      const { service } = setup();
      expect(
        await service.patch(
          realm,
          'g-1',
          ops([{ op: 'add', path: 'members', value: [{ value: 'u-2' }] }]),
        ),
      ).toBeNull();
      const projected = await service.patch(
        realm,
        'g-1',
        ops([{ op: 'add', path: 'members', value: [{ value: 'u-2' }] }]),
        { excludedAttributes: ['members'] },
      );
      expect(projected).toMatchObject({
        id: 'g-1',
        displayName: 'Engineering',
      });
      expect(projected).not.toHaveProperty('members');
    });

    it('writes in one transaction and bumps lastModified on a member change', async () => {
      const { service, prisma } = setup();
      await service.patch(
        realm,
        'g-1',
        ops([{ op: 'Remove', path: 'members', value: [{ value: 'u-1' }] }]),
      );
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.userGroup.deleteMany).toHaveBeenCalledWith({
        where: { groupId: 'g-1', userId: { in: ['u-1'] } },
      });
      expect(prisma.group.update).toHaveBeenCalledWith({
        where: { id: 'g-1' },
        data: { updatedAt: expect.any(Date) as Date },
      });
    });

    it('stores externalId', async () => {
      const { service, prisma } = setup();
      await service.patch(
        realm,
        'g-1',
        ops([{ op: 'replace', path: 'externalId', value: 'gid-9' }]),
      );
      expect(prisma.group.update).toHaveBeenCalledWith({
        where: { id: 'g-1' },
        data: { scimExternalId: 'gid-9' },
      });
    });

    it('refuses a name another group has, compared case-insensitively', async () => {
      const { service, prisma } = setup();
      prisma.group.findFirst.mockImplementation(
        ({ where }: { where: Record<string, unknown> }) => {
          if (where['id'] === 'g-1') return Promise.resolve(group());
          const name = where['name'] as { equals: string; mode: string };
          return Promise.resolve(
            name?.mode === 'insensitive' &&
              name.equals.toLowerCase() === 'platform'
              ? { id: 'g-9' }
              : null,
          );
        },
      );
      const error = await service
        .patch(
          realm,
          'g-1',
          ops([{ op: 'replace', path: 'displayName', value: 'PLATFORM' }]),
        )
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ScimException);
      expect((error as ScimException).getStatus()).toBe(409);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('update (PUT)', () => {
    it('replaces the members: none listed leaves the group empty', async () => {
      const { service, prisma } = setup();
      await service.update(realm, 'g-1', {
        schemas: [],
        displayName: 'Engineering',
      });
      expect(prisma.userGroup.deleteMany).toHaveBeenCalledWith({
        where: { groupId: 'g-1', userId: { notIn: [] } },
      });
      expect(prisma.group.update).toHaveBeenCalledWith({
        where: { id: 'g-1' },
        data: {
          name: 'Engineering',
          description: 'Engineering',
          scimExternalId: null,
        },
      });
    });
  });

  describe('create', () => {
    it('stores externalId and members in one transaction', async () => {
      const { service, prisma } = setup();
      prisma.group.findFirst
        .mockResolvedValueOnce(null) // the name is free
        .mockResolvedValueOnce({ ...group({ id: 'g-2' }), userGroups: [] });
      await service.create(realm, {
        schemas: [],
        displayName: 'New',
        externalId: 'gid-1',
        members: [{ value: 'u-1' }],
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.group.create).toHaveBeenCalledWith({
        data: {
          realmId: realm.id,
          name: 'New',
          description: 'New',
          scimExternalId: 'gid-1',
        },
      });
      expect(prisma.userGroup.createMany).toHaveBeenCalledWith({
        data: [{ userId: 'u-1', groupId: 'g-2' }],
        skipDuplicates: true,
      });
    });
  });

  describe('membership webhook events', () => {
    const added = (userId: string, groupId = 'g-1') => ({
      eventType: 'group.member_added',
      ids: { userId, groupId },
    });
    const removed = (userId: string, groupId = 'g-1') => ({
      eventType: 'group.member_removed',
      ids: { userId, groupId },
    });

    it('sends one event per member a created group starts with', async () => {
      const { service, prisma, events } = setup();
      prisma.group.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...group({ id: 'g-2' }), userGroups: [] });
      await service.create(realm, {
        schemas: [],
        displayName: 'New',
        members: [{ value: 'u-7' }, { value: 'u-8' }],
      });
      expect(webhookEventsOf(events)).toEqual([
        added('u-7', 'g-2'),
        added('u-8', 'g-2'),
      ]);
    });

    it('sends who joined and who left on a PUT', async () => {
      const { service, events } = setup();
      await service.update(realm, 'g-1', {
        schemas: [],
        displayName: 'Engineering',
        members: [{ value: 'u-2' }],
      });
      expect(webhookEventsOf(events)).toEqual([added('u-2'), removed('u-1')]);
    });

    it('sends only real changes on a PATCH (an existing member is not added again)', async () => {
      const { service, prisma, events } = setup();
      await service.patch(
        realm,
        'g-1',
        ops([
          {
            op: 'add',
            path: 'members',
            value: [{ value: 'u-1' }, { value: 'u-3' }],
          },
        ]),
      );
      expect(webhookEventsOf(events)).toEqual([added('u-3')]);
      // Only the users named were read, not the whole group.
      expect(prisma.userGroup.findMany).toHaveBeenCalledWith({
        where: { groupId: 'g-1', userId: { in: ['u-1', 'u-3'] } },
        select: { userId: true },
      });

      await service.patch(
        realm,
        'g-1',
        ops([{ op: 'remove', path: 'members' }]),
      );
      expect(webhookEventsOf(events, 1)).toEqual([
        removed('u-1'),
        removed('u-3'),
      ]);
    });

    it('sends none when only the name changes', async () => {
      const { service, events } = setup();
      await service.patch(
        realm,
        'g-1',
        ops([{ op: 'replace', path: 'displayName', value: 'Eng' }]),
      );
      expect(webhookEventsOf(events)).toEqual([]);
    });
  });
});

describe('ScimGroupsService and a WRITABLE LDAP provider', () => {
  const ldapWrite = () => ({
    writeGroupMemberships: jest.fn().mockResolvedValue(null),
  });
  const refusal = () =>
    new LdapOperationError(
      'write',
      'insufficient access rights (LDAP result 50)',
      50,
    );

  it('writes PATCH member changes of linked users to LDAP first', async () => {
    const ldap = ldapWrite();
    const { service, prisma } = setup(group(), {
      ldapWrite: ldap,
      linked: ['u-1', 'u-2'],
    });
    await service.patch(
      realm,
      'g-1',
      ops([
        {
          op: 'add',
          path: 'members',
          value: [{ value: 'u-2' }, { value: 'u-3' }],
        },
        { op: 'remove', path: 'members', value: [{ value: 'u-1' }] },
      ]),
    );
    expect(ldap.writeGroupMemberships).toHaveBeenCalledWith(
      [
        { user: linkedUser('u-2'), operation: 'add' },
        { user: linkedUser('u-1'), operation: 'remove' },
      ],
      'Engineering',
    );
    expect(ldap.writeGroupMemberships.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.$transaction.mock.invocationCallOrder[0],
    );
  });

  it('writes nothing for local users, members already in, or no WRITABLE provider', async () => {
    const ldap = ldapWrite();
    const { service } = setup(group(), { ldapWrite: ldap, linked: ['u-1'] });
    await service.patch(
      realm,
      'g-1',
      ops([
        {
          op: 'add',
          path: 'members',
          value: [{ value: 'u-1' }, { value: 'u-3' }],
        },
      ]),
    );
    expect(ldap.writeGroupMemberships).not.toHaveBeenCalled();

    // A realm whose providers are all READ_ONLY: no user is even looked up.
    const readOnly = setup(group(), { ldapWrite: ldap, linked: ['u-2'] });
    readOnly.prisma.userFederation.findMany.mockResolvedValue([]);
    await readOnly.service.patch(
      realm,
      'g-1',
      ops([{ op: 'add', path: 'members', value: [{ value: 'u-2' }] }]),
    );
    expect(readOnly.prisma.user.findMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ OR: expect.anything() }),
      }),
    );
    expect(ldap.writeGroupMemberships).not.toHaveBeenCalled();
  });

  it('a PUT removes the linked members it leaves out, under the old name', async () => {
    const ldap = ldapWrite();
    const { service } = setup(group(), {
      ldapWrite: ldap,
      linked: ['u-1', 'u-2'],
    });
    await service.update(realm, 'g-1', {
      schemas: [],
      displayName: 'Platform',
      members: [{ value: 'u-2' }],
    } as never);
    expect(ldap.writeGroupMemberships).toHaveBeenCalledWith(
      [
        { user: linkedUser('u-2'), operation: 'add' },
        { user: linkedUser('u-1'), operation: 'remove' },
      ],
      'Engineering',
    );
  });

  it('a POST with members writes them under the new name', async () => {
    const ldap = ldapWrite();
    const { service, prisma } = setup(group(), {
      ldapWrite: ldap,
      linked: ['u-2'],
    });
    prisma.group.findFirst
      .mockResolvedValueOnce(null) // the name is free
      .mockResolvedValueOnce({ ...group({ id: 'g-2' }), userGroups: [] });
    await service.create(realm, {
      schemas: [],
      displayName: 'Ops',
      members: [{ value: 'u-2' }],
    } as never);
    expect(ldap.writeGroupMemberships).toHaveBeenCalledWith(
      [{ user: linkedUser('u-2'), operation: 'add' }],
      'Ops',
    );
  });

  it('changes nothing when LDAP refuses (502)', async () => {
    const ldap = ldapWrite();
    ldap.writeGroupMemberships.mockRejectedValue(refusal());
    const { service, prisma } = setup(group(), {
      ldapWrite: ldap,
      linked: ['u-2'],
    });
    const error = await service
      .patch(
        realm,
        'g-1',
        ops([{ op: 'add', path: 'members', value: [{ value: 'u-2' }] }]),
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ScimException);
    expect((error as ScimException).getStatus()).toBe(502);
    expect((error as ScimException).message).toContain('insufficient access');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('undoes the LDAP change when the local one fails', async () => {
    const ldap = ldapWrite();
    const undo = jest.fn().mockResolvedValue(undefined);
    ldap.writeGroupMemberships.mockResolvedValue({ undo });
    const { service, prisma } = setup(group(), {
      ldapWrite: ldap,
      linked: ['u-1'],
    });
    prisma.$transaction.mockRejectedValueOnce(new Error('db down'));
    await expect(
      service.patch(
        realm,
        'g-1',
        ops([{ op: 'remove', path: 'members', value: [{ value: 'u-1' }] }]),
      ),
    ).rejects.toThrow('db down');
    expect(undo).toHaveBeenCalled();
  });
});
