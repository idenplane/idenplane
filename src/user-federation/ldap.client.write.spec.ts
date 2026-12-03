import { Client } from 'ldapts';
import {
  LdapClientWrapper,
  LdapOperationError,
  decodeObjectGuid,
  objectGuidFilterValue,
  passwordModifyRequestValue,
  writeTransportProblem,
} from './ldap.client.js';

jest.mock('ldapts', () => ({
  ...jest.requireActual<typeof import('ldapts')>('ldapts'),
  Client: jest.fn(),
}));
const ClientMock = Client as unknown as jest.Mock;

const config = {
  connectionUrl: 'ldaps://directory.example.test',
  bindDn: 'cn=service',
  bindCredential: 'service-test-secret',
  startTls: false,
  connectionTimeout: 1000,
};
const search = {
  usersDn: 'ou=people,dc=example',
  userObjectClass: 'inetOrgPerson',
  usernameLdapAttr: 'uid',
  uuidLdapAttr: 'entryUUID',
};

/** The bytes AD stores for {01020304-0506-0708-090a-0b0c0d0e0f10}. */
const GUID_BYTES = Buffer.from([
  0x04, 0x03, 0x02, 0x01, 0x06, 0x05, 0x08, 0x07, 0x09, 0x0a, 0x0b, 0x0c, 0x0d,
  0x0e, 0x0f, 0x10,
]);

function mockClient(rootDse: Record<string, unknown> = {}) {
  const client = {
    startTLS: jest.fn().mockResolvedValue(undefined),
    bind: jest.fn().mockResolvedValue(undefined),
    unbind: jest.fn().mockResolvedValue(undefined),
    modify: jest.fn().mockResolvedValue(undefined),
    exop: jest.fn().mockResolvedValue({}),
    search: jest.fn().mockResolvedValue({
      searchEntries: [{ dn: '', ...rootDse }],
      searchReferences: [],
    }),
  };
  ClientMock.mockReturnValue(client);
  return client;
}

describe('objectGUID', () => {
  it('decodes the binary GUID as Keycloak shows it', () => {
    expect(decodeObjectGuid(GUID_BYTES)).toBe(
      '01020304-0506-0708-090a-0b0c0d0e0f10',
    );
  });

  it('turns the GUID string back into the bytes for a filter', () => {
    expect(objectGuidFilterValue('01020304-0506-0708-090a-0b0c0d0e0f10')).toBe(
      '\\04\\03\\02\\01\\06\\05\\08\\07\\09\\0a\\0b\\0c\\0d\\0e\\0f\\10',
    );
    expect(objectGuidFilterValue('not-a-guid')).toBeNull();
  });

  it('reads objectGUID as bytes and stores the GUID string as the uuid', async () => {
    const client = mockClient();
    client.search.mockResolvedValue({
      searchEntries: [
        {
          dn: 'CN=Alice,OU=People',
          sAMAccountName: 'alice',
          objectGUID: GUID_BYTES,
        },
      ],
      searchReferences: [],
    });
    const ldap = new LdapClientWrapper(config, {
      ...search,
      usernameLdapAttr: 'sAMAccountName',
      uuidLdapAttr: 'objectGUID',
    });

    const user = await ldap.findUser({ username: 'alice' });

    expect(user).toMatchObject({
      uid: 'alice',
      uuid: '01020304-0506-0708-090a-0b0c0d0e0f10',
    });
    expect(client.search.mock.calls[0][1]).toMatchObject({
      explicitBufferAttributes: ['objectGUID'],
    });
  });

  it('finds a renamed entry by its UUID', async () => {
    const client = mockClient();
    const ldap = new LdapClientWrapper(config, {
      ...search,
      uuidLdapAttr: 'objectGUID',
    });
    await ldap.findUser({ uuid: '01020304-0506-0708-090a-0b0c0d0e0f10' });
    expect(client.search.mock.calls[0][1].filter).toBe(
      '(&(objectClass=inetOrgPerson)(objectGUID=\\04\\03\\02\\01\\06\\05\\08\\07\\09\\0a\\0b\\0c\\0d\\0e\\0f\\10))',
    );

    const entryUuid = new LdapClientWrapper(config, search);
    await entryUuid.findUser({ uuid: 'a1b2*' });
    expect(client.search.mock.calls[1][1].filter).toBe(
      '(&(objectClass=inetOrgPerson)(entryUUID=a1b2\\2a))',
    );
  });
});

describe('writes', () => {
  beforeEach(() => ClientMock.mockReset());

  it('needs ldaps:// or StartTLS', () => {
    expect(
      writeTransportProblem({ connectionUrl: 'ldaps://x', startTls: false }),
    ).toBeNull();
    expect(
      writeTransportProblem({ connectionUrl: 'ldap://x', startTls: true }),
    ).toBeNull();
    expect(
      writeTransportProblem({ connectionUrl: 'ldap://x', startTls: false }),
    ).toMatch(/needs an encrypted connection/);
  });

  it('refuses to write over plain ldap:// without connecting', async () => {
    const ldap = new LdapClientWrapper(
      { ...config, connectionUrl: 'ldap://directory.example.test' },
      search,
    );
    await expect(ldap.setPassword('uid=a', 'pw')).rejects.toMatchObject({
      stage: 'write',
    });
    await expect(
      ldap.modifyEntry('uid=a', [{ attribute: 'sn', values: ['X'] }]),
    ).rejects.toBeInstanceOf(LdapOperationError);
    expect(ClientMock).not.toHaveBeenCalled();
  });

  it('replaces attributes, and removes one with no values', async () => {
    const client = mockClient();
    const ldap = new LdapClientWrapper(config, search);
    await ldap.modifyEntry('uid=alice,ou=people', [
      { attribute: 'sn', values: ['Smith'] },
      { attribute: 'mail', values: [] },
    ]);
    const changes = client.modify.mock.calls[0][1] as Array<{
      operation: string;
      modification: { type: string; values: string[] };
    }>;
    expect(
      changes.map((c) => [
        c.operation,
        c.modification.type,
        c.modification.values,
      ]),
    ).toEqual([
      ['replace', 'sn', ['Smith']],
      ['replace', 'mail', []],
    ]);
    expect(client.bind).toHaveBeenCalledWith(
      'cn=service',
      'service-test-secret',
    );
  });

  it('reports a refused write as a write failure', async () => {
    const client = mockClient();
    client.modify.mockRejectedValue(
      Object.assign(new Error(' Code: 0x32'), { code: 50 }),
    );
    const ldap = new LdapClientWrapper(config, search);
    await expect(
      ldap.modifyEntry('uid=a', [{ attribute: 'sn', values: ['X'] }]),
    ).rejects.toThrow(
      'LDAP write failed: insufficient access rights (LDAP result 50)',
    );
  });

  it('sets the password with unicodePwd on Active Directory', async () => {
    const client = mockClient({
      supportedCapabilities: ['1.2.840.113556.1.4.800'],
    });
    await new LdapClientWrapper(config, search).setPassword(
      'CN=Alice',
      'Pässw0rd',
    );
    const change = client.modify.mock.calls[0][1] as {
      modification: { type: string; values: Buffer[] };
    };
    expect(change.modification.type).toBe('unicodePwd');
    expect(change.modification.values[0]).toEqual(
      Buffer.from('"Pässw0rd"', 'utf16le'),
    );
    expect(client.exop).not.toHaveBeenCalled();
  });

  it('uses the password modify extended operation when offered', async () => {
    const client = mockClient({
      supportedExtension: ['1.3.6.1.4.1.4203.1.11.1'],
    });
    await new LdapClientWrapper(config, search).setPassword('uid=a', 'pw');
    expect(client.exop).toHaveBeenCalledWith(
      '1.3.6.1.4.1.4203.1.11.1',
      passwordModifyRequestValue('uid=a', 'pw'),
    );
    expect(client.modify).not.toHaveBeenCalled();
  });

  it('falls back to replacing userPassword', async () => {
    const client = mockClient({});
    await new LdapClientWrapper(config, search).setPassword('uid=a', 'pw');
    const change = client.modify.mock.calls[0][1] as {
      modification: { type: string; values: string[] };
    };
    expect(change.modification).toMatchObject({
      type: 'userPassword',
      values: ['pw'],
    });
  });

  it('encodes the RFC 3062 request', () => {
    // SEQUENCE { [0] "uid=a", [2] "pw" }
    expect(passwordModifyRequestValue('uid=a', 'pw').toString('hex')).toBe(
      '300b' + '8005' + Buffer.from('uid=a').toString('hex') + '8202' + '7077',
    );
    // A long value gets a long-form length.
    const long = passwordModifyRequestValue('x'.repeat(200), 'pw');
    expect(long.subarray(0, 5).toString('hex')).toBe('3081cf8081');
  });
});
