import { Client } from 'ldapts';
import {
  LdapClientWrapper,
  LdapOperationError,
  ldapGeneralizedTime,
  normalizeDn,
} from './ldap.client.js';

jest.mock('ldapts', () => ({ Client: jest.fn() }));
const ClientMock = Client as unknown as jest.Mock;

const config = {
  connectionUrl: 'ldap://directory.example.test:389',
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
  pageSize: 2,
};

function pagedClient(pages: Array<Array<Record<string, unknown>>>) {
  return {
    startTLS: jest.fn(),
    bind: jest.fn().mockResolvedValue(undefined),
    unbind: jest.fn().mockResolvedValue(undefined),
    search: jest.fn(),
    searchPaginated: jest.fn(async function* () {
      for (const searchEntries of pages) {
        await Promise.resolve();
        yield { searchEntries, searchReferences: [] };
      }
    }),
  };
}

describe('LdapClientWrapper searches', () => {
  beforeEach(() => ClientMock.mockReset());

  const groupSearch = {
    groupsDn: 'ou=groups,dc=example',
    groupObjectClass: 'group',
    attributes: ['cn', 'member'],
    rangedAttribute: 'member',
  };
  const groupDn = 'cn=large,ou=groups,dc=example';
  const members = Array.from(
    { length: 3001 },
    (_, i) => `uid=user-${i},dc=example`,
  );

  it('reads every AD membership range on the bound search connection', async () => {
    const client = pagedClient([
      [
        {
          dn: groupDn,
          cn: 'large',
          member: [],
          'Member;Range=0-1499': members.slice(0, 1500),
        },
      ],
    ]);
    client.search
      .mockResolvedValueOnce({
        searchEntries: [
          { dn: groupDn, 'member;range=1500-2999': members.slice(1500, 3000) },
        ],
      })
      .mockResolvedValueOnce({
        searchEntries: [{ dn: groupDn, 'member;range=3000-*': members[3000] }],
      });
    ClientMock.mockReturnValue(client);

    const onPage = jest.fn();
    await new LdapClientWrapper(config, search).searchGroups(
      groupSearch,
      onPage,
    );
    expect(client.search).toHaveBeenNthCalledWith(1, groupDn, {
      scope: 'base',
      attributes: ['member;range=1500-*'],
    });
    expect(client.search).toHaveBeenNthCalledWith(2, groupDn, {
      scope: 'base',
      attributes: ['member;range=3000-*'],
    });
    expect(onPage).toHaveBeenCalledWith([
      { dn: groupDn, attributes: expect.objectContaining({ member: members }) },
    ]);
  });

  it('rejects an incomplete range rather than publishing an empty group', async () => {
    const client = pagedClient([
      [
        {
          dn: groupDn,
          cn: 'large',
          member: [],
          'member;range=0-1499': members.slice(0, 1500),
        },
      ],
    ]);
    client.search.mockResolvedValue({
      searchEntries: [{ dn: groupDn, 'member;range=1500-*': [] }],
    });
    ClientMock.mockReturnValue(client);
    const onPage = jest.fn();
    await expect(
      new LdapClientWrapper(config, search).searchGroups(groupSearch, onPage),
    ).rejects.toThrow('memberships kept');
    expect(onPage).not.toHaveBeenCalled();
  });

  it('pages through the users with the paged results control', async () => {
    const client = pagedClient([
      [
        {
          dn: 'uid=alice,ou=people,dc=example',
          uid: 'alice',
          entryUUID: 'id-a',
          mail: 'alice@example.test',
          memberOf: [
            'cn=dev,ou=groups,dc=example',
            'cn=ops,ou=groups,dc=example',
          ],
        },
        { dn: 'uid=bob,ou=people,dc=example', uid: ['bob'], entryUUID: 'id-b' },
      ],
      [{ dn: 'uid=carol,ou=people,dc=example', UID: 'carol' }],
    ]);
    ClientMock.mockReturnValue(client);
    const pages: string[][] = [];
    await new LdapClientWrapper(config, search).searchUsers({}, (users) => {
      pages.push(users.map((u) => u.uid));
    });

    expect(pages).toEqual([['alice', 'bob'], ['carol']]);
    const [base, options] = client.searchPaginated.mock.calls[0];
    expect(base).toBe('ou=people,dc=example');
    expect(options).toMatchObject({
      scope: 'sub',
      filter: '(objectClass=inetOrgPerson)',
      paged: { pageSize: 2 },
    });
    expect(options.attributes).toEqual(
      expect.arrayContaining(['*', 'entryUUID', 'memberOf']),
    );
    expect(client.unbind).toHaveBeenCalledTimes(1);
  });

  it('maps attributes case-insensitively and keeps every value', async () => {
    const client = pagedClient([
      [
        {
          dn: 'uid=alice,ou=people,dc=example',
          uid: 'alice',
          entryUUID: 'id-a',
          memberOf: ['cn=dev,dc=example', 'cn=ops,dc=example'],
          jpegPhoto: Buffer.from('x'),
        },
      ],
    ]);
    ClientMock.mockReturnValue(client);
    const seen: unknown[] = [];
    await new LdapClientWrapper(config, search).searchUsers({}, (users) => {
      seen.push(...users);
    });
    expect(seen[0]).toMatchObject({
      dn: 'uid=alice,ou=people,dc=example',
      uid: 'alice',
      uuid: 'id-a',
      attributes: {
        memberof: ['cn=dev,dc=example', 'cn=ops,dc=example'],
        jpegphoto: ['x'],
      },
    });
  });

  it('asks only for entries created or modified since a date', async () => {
    const client = pagedClient([[]]);
    ClientMock.mockReturnValue(client);
    await new LdapClientWrapper(config, {
      ...search,
      searchFilter: '(employeeType=staff)',
    }).searchUsers(
      { modifiedSince: new Date('2026-12-01T10:20:30.456Z') },
      () => undefined,
    );
    expect(client.searchPaginated.mock.calls[0][1].filter).toBe(
      '(&(&(objectClass=inetOrgPerson)(employeeType=staff))(|(modifyTimestamp>=20261201102030Z)(createTimestamp>=20261201102030Z)))',
    );
  });

  it('pages through groups under the groups DN', async () => {
    const client = pagedClient([
      [{ dn: 'cn=dev,ou=groups,dc=example', cn: 'dev', member: ['uid=a'] }],
    ]);
    ClientMock.mockReturnValue(client);
    const groups: unknown[] = [];
    await new LdapClientWrapper(config, search).searchGroups(
      {
        groupsDn: 'ou=groups,dc=example',
        groupObjectClass: 'groupOfNames',
        groupsFilter: '(cn=d*)',
        attributes: ['cn', 'member'],
      },
      (page) => {
        groups.push(...page);
      },
    );
    expect(client.searchPaginated.mock.calls[0]).toEqual([
      'ou=groups,dc=example',
      expect.objectContaining({
        filter: '(&(objectClass=groupOfNames)(cn=d*))',
        attributes: ['cn', 'member'],
        paged: { pageSize: 2 },
      }),
    ]);
    expect(groups).toEqual([
      {
        dn: 'cn=dev,ou=groups,dc=example',
        attributes: { cn: ['dev'], member: ['uid=a'] },
      },
    ]);
  });

  it('reports a refused connection as a connection failure', async () => {
    const client = pagedClient([]);
    client.bind.mockRejectedValue(
      Object.assign(new Error('connect ECONNREFUSED 203.0.113.7:389'), {
        code: 'ECONNREFUSED',
      }),
    );
    ClientMock.mockReturnValue(client);
    const err = await new LdapClientWrapper(config, search)
      .searchUsers({}, () => undefined)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LdapOperationError);
    expect((err as LdapOperationError).stage).toBe('connect');
    expect((err as Error).message).toBe(
      'LDAP connection failed: connect ECONNREFUSED 203.0.113.7:389',
    );
    expect(client.searchPaginated).not.toHaveBeenCalled();
    expect(client.unbind).toHaveBeenCalledTimes(1);
  });

  it('reports rejected credentials as a bind failure', async () => {
    const client = pagedClient([]);
    client.bind.mockRejectedValue(
      Object.assign(new Error(' Code: 0x31'), { code: 49 }),
    );
    ClientMock.mockReturnValue(client);
    await expect(
      new LdapClientWrapper(config, search).searchUsers({}, () => undefined),
    ).rejects.toThrow('LDAP bind failed: invalid credentials (LDAP result 49)');
  });

  it('reports an invalid URL as a connection failure', async () => {
    await expect(
      new LdapClientWrapper(
        { ...config, connectionUrl: 'http://directory.example.test' },
        search,
      ).searchUsers({}, () => undefined),
    ).rejects.toThrow('LDAP connection failed');
    expect(ClientMock).not.toHaveBeenCalled();
  });

  it('keeps reporting the raw error from testConnection', async () => {
    const client = pagedClient([]);
    client.bind.mockRejectedValue(
      Object.assign(new Error('80090308: LdapErr: DSID-0C09042A Code: 0x31'), {
        code: 49,
      }),
    );
    ClientMock.mockReturnValue(client);
    expect(
      await new LdapClientWrapper(config, search).testConnection(),
    ).toEqual({
      success: false,
      error:
        'invalid credentials (LDAP result 49): 80090308: LdapErr: DSID-0C09042A',
    });
  });
});

describe('LDAP helpers', () => {
  it('normalizes DNs for comparison', () => {
    expect(normalizeDn('UID=Alice, OU=People ,dc=Example')).toBe(
      'uid=alice,ou=people,dc=example',
    );
  });

  it('formats generalized time in UTC', () => {
    expect(ldapGeneralizedTime(new Date('2026-01-02T03:04:05.678Z'))).toBe(
      '20260102030405Z',
    );
  });
});
