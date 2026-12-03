import { BadGatewayException } from '@nestjs/common';

const client = {
  findUser: jest.fn(),
  modifyEntry: jest.fn(),
  setPassword: jest.fn(),
  verifyPassword: jest.fn(),
};
jest.mock('./ldap.client.js', () => ({
  ...jest.requireActual<typeof import('./ldap.client.js')>('./ldap.client.js'),
  LdapClientWrapper: jest.fn().mockImplementation(() => client),
}));

import {
  LdapWriteService,
  ldapWriteFailed,
  profileChanges,
} from './ldap-write.service.js';
import { LdapOperationError } from './ldap.client.js';
import { DEFAULT_MAPPERS, GROUP_MAPPER } from './ldap-mappers.js';
import { CryptoService } from '../crypto/crypto.service.js';

const crypto = new CryptoService();

function federation(editMode: string) {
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
    mappers: [
      ...DEFAULT_MAPPERS,
      {
        name: 'department',
        mapperType: 'user-attribute-ldap-mapper',
        ldapAttribute: 'departmentNumber',
        userAttribute: 'department',
        config: {},
      },
    ],
  };
}

describe('LdapWriteService', () => {
  let prisma: { userFederation: { findUnique: jest.Mock } };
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
    prisma = { userFederation: { findUnique: jest.fn() } };
    service = new LdapWriteService(prisma as never, crypto);
    client.findUser.mockResolvedValue(entry);
    client.modifyEntry.mockResolvedValue(undefined);
    client.setPassword.mockResolvedValue(undefined);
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
