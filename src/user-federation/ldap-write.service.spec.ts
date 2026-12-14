import { BadGatewayException, ConflictException } from '@nestjs/common';

const client = {
  findUser: jest.fn(),
  modifyEntry: jest.fn(),
  setPassword: jest.fn(),
  verifyPassword: jest.fn(),
  serverInfo: jest.fn(),
  addEntry: jest.fn(),
  deleteEntry: jest.fn(),
  renameEntry: jest.fn(),
  changeValues: jest.fn(),
  findGroups: jest.fn(),
};
jest.mock('./ldap.client.js', () => ({
  ...jest.requireActual<typeof import('./ldap.client.js')>('./ldap.client.js'),
  LdapClientWrapper: jest.fn().mockImplementation(() => client),
}));

import {
  EMPTY_ATTRIBUTE_VALUE,
  LdapWriteService,
  ldapWriteFailed,
  membershipChanges,
  newEntryAttributes,
  profileChanges,
  userObjectClasses,
} from './ldap-write.service.js';
import {
  EMPTY_MEMBERSHIP_PLACEHOLDER,
  LdapOperationError,
  escapeDnValue,
  parentDn,
} from './ldap.client.js';
import { DEFAULT_MAPPERS, GROUP_MAPPER } from './ldap-mappers.js';
import { CryptoService } from '../crypto/crypto.service.js';

const crypto = new CryptoService();

function federation(editMode: string, extra: Record<string, unknown> = {}) {
  return {
    id: 'fed-1',
    realmId: 'realm-1',
    name: 'corp',
    connectionUrl: 'ldaps://directory.example.test',
    bindDn: 'cn=admin',
    bindCredential: 'x',
    startTls: false,
    connectionTimeout: 1000,
    usersDn: 'ou=people',
    userObjectClass: 'inetOrgPerson',
    usernameLdapAttr: 'uid',
    uuidLdapAttr: 'entryUUID',
    searchFilter: null,
    pageSize: 500,
    editMode,
    syncRegistrations: false,
    rdnLdapAttr: 'uid',
    mappers: [
      ...DEFAULT_MAPPERS,
      {
        name: 'department',
        mapperType: 'user-attribute-ldap-mapper',
        ldapAttribute: 'departmentNumber',
        userAttribute: 'department',
        config: {},
      },
    ] as unknown[],
    ...extra,
  };
}

describe('LdapWriteService', () => {
  let prisma: {
    userFederation: { findUnique: jest.Mock; findFirst: jest.Mock };
  };
  let service: LdapWriteService;
  const alice = {
    id: 'user-1',
    username: 'alice',
    federationLink: 'fed-1',
    federationExternalId: 'uuid-alice',
  };
  const entry = { dn: 'uid=alice,ou=people', uid: 'alice', uuid: 'uuid-alice' };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = {
      userFederation: { findUnique: jest.fn(), findFirst: jest.fn() },
    };
    service = new LdapWriteService(prisma as never, crypto);
    client.findUser.mockResolvedValue(entry);
    client.modifyEntry.mockResolvedValue(undefined);
    client.setPassword.mockResolvedValue(undefined);
    client.serverInfo.mockResolvedValue({
      activeDirectory: false,
      passwordModify: true,
    });
    client.addEntry.mockResolvedValue(undefined);
    client.deleteEntry.mockResolvedValue(undefined);
    client.renameEntry.mockResolvedValue(undefined);
    client.changeValues.mockResolvedValue(undefined);
    client.findGroups.mockResolvedValue([]);
  });

  it('leaves local users and read-only providers alone', async () => {
    await expect(
      service.writeProfile(
        { ...alice, federationLink: null },
        { fields: { firstName: 'A' } },
      ),
    ).resolves.toBe(false);
    prisma.userFederation.findUnique.mockResolvedValue(federation('READ_ONLY'));
    await expect(service.writePassword(alice, 'pw')).resolves.toBe(false);
    expect(client.setPassword).not.toHaveBeenCalled();
    expect(client.modifyEntry).not.toHaveBeenCalled();
  });

  it('writes the mapped profile changes to the entry found by its UUID', async () => {
    prisma.userFederation.findUnique.mockResolvedValue(federation('WRITABLE'));
    await expect(
      service.writeProfile(alice, {
        fields: { lastName: 'Smith', email: null },
        custom: { department: 'R&D', unmapped: 'x' },
      }),
    ).resolves.toBe(true);
    expect(client.findUser).toHaveBeenCalledWith({ uuid: 'uuid-alice' });
    expect(client.modifyEntry).toHaveBeenCalledWith('uid=alice,ou=people', [
      { attribute: 'mail', values: [] },
      { attribute: 'sn', values: ['Smith'] },
      { attribute: 'departmentNumber', values: ['R&D'] },
    ]);
  });

  it('writes nothing when no change is mapped', async () => {
    prisma.userFederation.findUnique.mockResolvedValue(federation('WRITABLE'));
    await expect(
      service.writeProfile(alice, { custom: { unmapped: 'x' } }),
    ).resolves.toBe(false);
    expect(client.findUser).not.toHaveBeenCalled();
  });

  it('sets the password of the entry, found by username without a UUID', async () => {
    prisma.userFederation.findUnique.mockResolvedValue(federation('WRITABLE'));
    await expect(
      service.writePassword({ ...alice, federationExternalId: null }, 'n3w'),
    ).resolves.toBe(true);
    expect(client.findUser).toHaveBeenCalledWith({ username: 'alice' });
    expect(client.setPassword).toHaveBeenCalledWith(
      'uid=alice,ou=people',
      'n3w',
    );
  });

  it('fails when the entry is gone or LDAP refuses', async () => {
    prisma.userFederation.findUnique.mockResolvedValue(federation('WRITABLE'));
    client.findUser.mockResolvedValueOnce(null);
    await expect(service.writePassword(alice, 'pw')).rejects.toThrow(
      /LDAP write failed: the LDAP entry of user 'alice' was not found/,
    );
    client.setPassword.mockRejectedValueOnce(
      new LdapOperationError('write', 'constraint violation (LDAP result 19)'),
    );
    await expect(service.writePassword(alice, 'pw')).rejects.toBeInstanceOf(
      LdapOperationError,
    );
  });

  it('checks the current password with a bind as the entry', async () => {
    prisma.userFederation.findUnique.mockResolvedValue(federation('WRITABLE'));
    client.verifyPassword.mockResolvedValue(true);
    await expect(service.verifyPassword(alice, 'pw')).resolves.toBe(true);
    expect(client.verifyPassword).toHaveBeenCalledWith(
      'uid=alice,ou=people',
      'pw',
    );
    client.findUser.mockRejectedValueOnce(new Error('down'));
    await expect(service.verifyPassword(alice, 'pw')).resolves.toBe(false);
  });

  describe('createEntry (sync registrations)', () => {
    const newUser = {
      username: 'nina',
      email: 'nina@example.test',
      firstName: 'Nina',
      lastName: 'North',
      custom: { department: 'R&D' },
    };

    it('creates nothing without a provider that syncs registrations', async () => {
      prisma.userFederation.findFirst.mockResolvedValue(null);
      await expect(service.createEntry('realm-1', newUser, 'pw')).resolves.toBe(
        null,
      );
      expect(prisma.userFederation.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            realmId: 'realm-1',
            enabled: true,
            editMode: 'WRITABLE',
            syncRegistrations: true,
          },
        }),
      );
      expect(client.addEntry).not.toHaveBeenCalled();
    });

    it('refuses a temporary password before creating a directory entry', async () => {
      prisma.userFederation.findFirst.mockResolvedValue(
        federation('WRITABLE', { syncRegistrations: true }),
      );
      await expect(
        service.createEntry('realm-1', newUser, 'pw', true),
      ).rejects.toThrow(
        'Temporary passwords are available only for local accounts',
      );
      expect(client.addEntry).not.toHaveBeenCalled();
    });

    it('adds the entry with the mapped attributes, sets the password, links its UUID', async () => {
      prisma.userFederation.findFirst.mockResolvedValue(
        federation('WRITABLE', { syncRegistrations: true }),
      );
      client.findUser.mockResolvedValueOnce(null).mockResolvedValueOnce({
        dn: 'uid=nina,ou=people',
        uid: 'nina',
        uuid: 'uuid-nina',
      });
      const created = await service.createEntry('realm-1', newUser, 'pw');
      expect(created).toMatchObject({
        federationId: 'fed-1',
        externalId: 'uuid-nina',
        dn: 'uid=nina,ou=people',
      });
      expect(client.addEntry).toHaveBeenCalledWith('uid=nina,ou=people', {
        objectClass: ['top', 'person', 'organizationalPerson', 'inetOrgPerson'],
        mail: ['nina@example.test'],
        givenName: ['Nina'],
        sn: ['North'],
        departmentNumber: ['R&D'],
        uid: ['nina'],
        cn: ['Nina North'],
      });
      expect(client.setPassword).toHaveBeenCalledWith(
        'uid=nina,ou=people',
        'pw',
      );
      await created!.undo();
      expect(client.deleteEntry).toHaveBeenCalledWith('uid=nina,ou=people');
    });

    it('refuses a username the directory has (409), and removes an entry whose password failed', async () => {
      prisma.userFederation.findFirst.mockResolvedValue(
        federation('WRITABLE', { syncRegistrations: true }),
      );
      client.findUser.mockResolvedValueOnce(entry);
      const err = await service
        .createEntry('realm-1', newUser, 'pw')
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LdapOperationError);
      expect(ldapWriteFailed(err)).toBeInstanceOf(ConflictException);
      expect(client.addEntry).not.toHaveBeenCalled();

      client.findUser.mockResolvedValueOnce(null);
      client.setPassword.mockRejectedValueOnce(
        new LdapOperationError(
          'write',
          'constraint violation (LDAP result 19)',
          19,
        ),
      );
      await expect(
        service.createEntry('realm-1', newUser, 'weak'),
      ).rejects.toThrow(/constraint violation/);
      expect(client.deleteEntry).toHaveBeenCalledWith('uid=nina,ou=people');
    });

    it('creates an Active Directory account disabled until its password is set', async () => {
      prisma.userFederation.findFirst.mockResolvedValue(
        federation('WRITABLE', {
          syncRegistrations: true,
          userObjectClass: 'user',
          usernameLdapAttr: 'sAMAccountName',
          rdnLdapAttr: 'cn',
          usersDn: 'OU=People,DC=corp',
        }),
      );
      client.serverInfo.mockResolvedValue({
        activeDirectory: true,
        passwordModify: false,
      });
      client.findUser.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      const created = await service.createEntry('realm-1', newUser, 'pw');
      expect(created!.dn).toBe('cn=Nina North,OU=People,DC=corp');
      expect(client.addEntry.mock.calls[0][1]).toMatchObject({
        sAMAccountName: ['nina'],
        userAccountControl: ['546'],
      });
      expect(client.modifyEntry).toHaveBeenCalledWith(
        'cn=Nina North,OU=People,DC=corp',
        [{ attribute: 'userAccountControl', values: ['512'] }],
      );
    });
  });

  describe('deleteEntry and renameEntry', () => {
    it('touch nothing unless the provider syncs registrations', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(
        federation('WRITABLE'),
      );
      await expect(service.deleteEntry(alice)).resolves.toBe(false);
      await expect(service.renameEntry(alice, 'alicia')).resolves.toBe(null);
      expect(client.deleteEntry).not.toHaveBeenCalled();
      expect(client.renameEntry).not.toHaveBeenCalled();
    });

    it('deletes the entry found by its UUID; a gone entry is nothing to do', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(
        federation('WRITABLE', { syncRegistrations: true }),
      );
      await expect(service.deleteEntry(alice)).resolves.toBe(true);
      expect(client.deleteEntry).toHaveBeenCalledWith('uid=alice,ou=people');
      client.findUser.mockResolvedValueOnce(null);
      await expect(service.deleteEntry(alice)).resolves.toBe(false);
    });

    it('renames by modify DN when the username is the RDN, and undoes it', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(
        federation('WRITABLE', { syncRegistrations: true }),
      );
      client.findUser.mockResolvedValueOnce(entry).mockResolvedValueOnce(null);
      const renamed = await service.renameEntry(alice, 'alicia, jr');
      expect(client.renameEntry).toHaveBeenCalledWith(
        'uid=alice,ou=people',
        'uid=alicia\\, jr,ou=people',
      );
      await renamed!.undo();
      expect(client.renameEntry).toHaveBeenLastCalledWith(
        'uid=alicia\\, jr,ou=people',
        'uid=alice,ou=people',
      );
    });

    it('renames the username attribute when the RDN is another one; refuses a taken name', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(
        federation('WRITABLE', { syncRegistrations: true, rdnLdapAttr: 'cn' }),
      );
      client.findUser
        .mockResolvedValueOnce({
          ...entry,
          dn: 'cn=Alice,ou=people',
          attributes: { uid: ['alice'] },
        })
        .mockResolvedValueOnce(null);
      await service.renameEntry(alice, 'alicia');
      expect(client.modifyEntry).toHaveBeenCalledWith('cn=Alice,ou=people', [
        { attribute: 'uid', values: ['alicia'] },
      ]);
      client.findUser
        .mockResolvedValueOnce(entry)
        .mockResolvedValueOnce({ dn: 'uid=bob,ou=people', uid: 'bob' });
      await expect(service.renameEntry(alice, 'bob')).rejects.toMatchObject({
        code: 68,
      });
    });
  });

  describe('writeGroupMembership', () => {
    const withGroups = (
      config: Record<string, unknown>,
      ldapAttribute = 'member',
    ) =>
      federation('WRITABLE', {
        mappers: [
          {
            name: 'groups',
            mapperType: GROUP_MAPPER,
            ldapAttribute,
            userAttribute: '',
            config: { groupsDn: 'ou=groups', ...config },
          },
        ],
      });

    it('does nothing for a group no mapper reads', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(withGroups({}));
      await expect(
        service.writeGroupMembership(alice, 'local-only', 'add'),
      ).resolves.toBe(null);
      expect(client.findGroups).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'local-only', nameAttr: 'cn' }),
      );
      expect(client.changeValues).not.toHaveBeenCalled();
    });

    it('adds the user DN to member, replacing the placeholder, and undoes it', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(withGroups({}));
      client.findGroups.mockResolvedValue([
        {
          dn: 'cn=dev,ou=groups',
          attributes: {
            member: [EMPTY_MEMBERSHIP_PLACEHOLDER],
            objectclass: ['groupOfNames'],
          },
        },
      ]);
      const done = await service.writeGroupMembership(alice, 'dev', 'add');
      expect(client.changeValues).toHaveBeenCalledWith(
        'cn=dev,ou=groups',
        [
          {
            operation: 'delete',
            attribute: 'member',
            values: [EMPTY_MEMBERSHIP_PLACEHOLDER],
          },
          {
            operation: 'add',
            attribute: 'member',
            values: ['uid=alice,ou=people'],
          },
        ],
        [20],
      );
      await done!.undo();
      expect(client.changeValues).toHaveBeenLastCalledWith(
        'cn=dev,ou=groups',
        [
          {
            operation: 'delete',
            attribute: 'member',
            values: ['uid=alice,ou=people'],
          },
        ],
        [20, 16],
      );
    });

    it('removes a memberUid by username (UID type)', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(
        withGroups(
          { groupObjectClass: 'posixGroup', membershipAttrType: 'UID' },
          'memberUid',
        ),
      );
      client.findGroups.mockResolvedValue([
        { dn: 'cn=ops,ou=groups', attributes: { memberuid: ['alice', 'bob'] } },
      ]);
      await service.writeGroupMembership(alice, 'ops', 'remove');
      expect(client.changeValues).toHaveBeenCalledWith(
        'cn=ops,ou=groups',
        [{ operation: 'delete', attribute: 'memberUid', values: ['alice'] }],
        [16],
      );
    });

    it('writes member with the memberOf strategy, and fails on a refusal', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(
        withGroups({ retrieveStrategy: 'memberOf' }, 'memberOf'),
      );
      client.findGroups.mockResolvedValue([
        { dn: 'cn=dev,ou=groups', attributes: { objectclass: ['group'] } },
      ]);
      client.changeValues.mockRejectedValueOnce(
        new LdapOperationError(
          'write',
          'insufficient access rights (LDAP result 50)',
          50,
        ),
      );
      await expect(
        service.writeGroupMembership(alice, 'dev', 'add'),
      ).rejects.toThrow(/insufficient access/);
      expect(client.changeValues.mock.calls[0][1]).toEqual([
        {
          operation: 'add',
          attribute: 'member',
          values: ['uid=alice,ou=people'],
        },
      ]);
    });

    it('leaves READ_ONLY providers alone', async () => {
      prisma.userFederation.findUnique.mockResolvedValue({
        ...withGroups({}),
        editMode: 'READ_ONLY',
      });
      await expect(
        service.writeGroupMembership(alice, 'dev', 'add'),
      ).resolves.toBe(null);
      expect(client.findGroups).not.toHaveBeenCalled();
    });

    describe('writeGroupMemberships', () => {
      const bob = {
        id: 'user-2',
        username: 'bob',
        federationLink: 'fed-1',
        federationExternalId: 'uuid-bob',
      };
      const dev = () => ({
        dn: 'cn=dev,ou=groups',
        attributes: {
          member: ['uid=carol,ou=people'],
          objectclass: ['groupOfNames'],
        },
      });

      it('asks once for a group no mapper reads, and writes nothing', async () => {
        prisma.userFederation.findUnique.mockResolvedValue(withGroups({}));
        await expect(
          service.writeGroupMemberships(
            [
              { user: alice, operation: 'add' },
              { user: bob, operation: 'remove' },
              {
                user: { ...bob, id: 'local', federationLink: null },
                operation: 'add',
              },
            ],
            'local-only',
          ),
        ).resolves.toBe(null);
        expect(client.findGroups).toHaveBeenCalledTimes(1);
        expect(client.changeValues).not.toHaveBeenCalled();
      });

      it('writes each change, and undoes the ones made when one fails', async () => {
        prisma.userFederation.findUnique.mockResolvedValue(withGroups({}));
        client.findGroups.mockImplementation(() => Promise.resolve([dev()]));
        client.findUser.mockImplementation(({ uuid }: { uuid: string }) =>
          Promise.resolve(
            uuid === 'uuid-bob'
              ? { dn: 'uid=bob,ou=people', uid: 'bob', uuid }
              : entry,
          ),
        );
        client.changeValues
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(
            new LdapOperationError(
              'write',
              'insufficient access rights (LDAP result 50)',
              50,
            ),
          );
        await expect(
          service.writeGroupMemberships(
            [
              { user: alice, operation: 'add' },
              { user: bob, operation: 'add' },
            ],
            'dev',
          ),
        ).rejects.toThrow(/insufficient access/);
        expect(client.changeValues).toHaveBeenCalledTimes(3);
        expect(client.changeValues).toHaveBeenLastCalledWith(
          'cn=dev,ou=groups',
          [
            {
              operation: 'delete',
              attribute: 'member',
              values: ['uid=alice,ou=people'],
            },
          ],
          [20, 16],
        );
      });

      it('returns one undo for every change made', async () => {
        prisma.userFederation.findUnique.mockResolvedValue(withGroups({}));
        client.findGroups.mockImplementation(() => Promise.resolve([dev()]));
        const done = await service.writeGroupMemberships(
          [{ user: alice, operation: 'add' }],
          'dev',
        );
        expect(client.changeValues).toHaveBeenCalledTimes(1);
        await done!.undo();
        expect(client.changeValues).toHaveBeenCalledTimes(2);
      });
    });
  });

  it('answers an LDAP failure with 502 in the admin API', () => {
    const err = ldapWriteFailed(new LdapOperationError('write', 'busy'));
    expect(err).toBeInstanceOf(BadGatewayException);
    expect((err as Error).message).toBe(
      'LDAP write failed: busy; the change was not made',
    );
    const other = new Error('x');
    expect(ldapWriteFailed(other)).toBe(other);
  });
});

describe('membershipChanges', () => {
  const dnA = 'uid=a,ou=people';
  it('keeps a placeholder in a groupOfNames losing its last member', () => {
    expect(
      membershipChanges(
        { member: ['UID=a, ou=people'], objectclass: ['top', 'groupOfNames'] },
        'member',
        dnA,
        'remove',
        false,
      ),
    ).toEqual([
      {
        operation: 'add',
        attribute: 'member',
        values: [EMPTY_MEMBERSHIP_PLACEHOLDER],
      },
      {
        operation: 'delete',
        attribute: 'member',
        values: ['UID=a, ou=people'],
      },
    ]);
  });

  it('has nothing to do for a member already there or already gone', () => {
    expect(
      membershipChanges({ member: [dnA] }, 'member', dnA, 'add', false),
    ).toEqual([]);
    expect(membershipChanges({}, 'member', dnA, 'remove', false)).toEqual([]);
  });

  it('sends the change as is when the members came in ranges (AD)', () => {
    expect(
      membershipChanges(
        { 'member;range=0-1499': ['x'] },
        'member',
        dnA,
        'remove',
        false,
      ),
    ).toEqual([{ operation: 'delete', attribute: 'member', values: [dnA] }]);
  });
});

describe('newEntryAttributes', () => {
  const fed = {
    userObjectClass: 'inetOrgPerson',
    searchFilter: '(objectClass=posixAccount)',
    usernameLdapAttr: 'uid',
    rdnLdapAttr: 'uid',
    mappers: DEFAULT_MAPPERS,
  };

  it('fills what a person needs: cn from the username, sn with the empty value', () => {
    expect(newEntryAttributes(fed, { username: 'zed' })).toEqual({
      objectClass: [
        'top',
        'person',
        'organizationalPerson',
        'inetOrgPerson',
        'posixAccount',
      ],
      uid: ['zed'],
      cn: ['zed'],
      sn: [EMPTY_ATTRIBUTE_VALUE],
    });
  });

  it('knows the usual object class chains', () => {
    expect(
      userObjectClasses({
        userObjectClass: 'customPerson',
        searchFilter: null,
      }),
    ).toEqual(['top', 'customPerson']);
  });
});

describe('DN helpers', () => {
  it("escapes a DN value and finds an entry's parent", () => {
    expect(escapeDnValue('a,b+c"d\\e<f>g;h=i')).toBe(
      'a\\,b\\+c\\"d\\\\e\\<f\\>g\\;h\\=i',
    );
    expect(escapeDnValue(' #x ')).toBe('\\ #x\\ ');
    expect(escapeDnValue('#x')).toBe('\\#x');
    expect(parentDn('uid=a\\,b,ou=people,dc=x')).toBe('ou=people,dc=x');
  });
});

describe('profileChanges', () => {
  it('maps only attribute mappers of the changed fields', () => {
    expect(
      profileChanges(
        [
          ...DEFAULT_MAPPERS,
          {
            mapperType: GROUP_MAPPER,
            ldapAttribute: 'member',
            userAttribute: '',
          },
        ],
        { fields: { firstName: 'Al', lastName: undefined } },
      ),
    ).toEqual([{ attribute: 'givenName', values: ['Al'] }]);
  });
});
