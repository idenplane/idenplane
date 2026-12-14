import { Test } from '@nestjs/testing';
import {
  KEYCLOAK_LDAP_MAPPER,
  KEYCLOAK_USER_STORAGE,
  keycloakLdapProviders,
} from './keycloak-ldap.js';
import { KeycloakImporterService } from './keycloak-importer.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import type {
  KeycloakComponent,
  KeycloakRealmExport,
} from './keycloak-types.js';

const mapper = (
  name: string,
  providerId: string,
  config: Record<string, string>,
): KeycloakComponent => ({
  name,
  providerId,
  config: Object.fromEntries(Object.entries(config).map(([k, v]) => [k, [v]])),
});

/** An Active Directory provider as Keycloak 26 exports it. */
function adProvider(
  config: Record<string, string> = {},
  mappers?: KeycloakComponent[],
): KeycloakComponent {
  return {
    id: 'kc-ldap-1',
    name: 'corp-ad',
    providerId: 'ldap',
    config: Object.fromEntries(
      Object.entries({
        enabled: 'true',
        priority: '1',
        vendor: 'ad',
        editMode: 'WRITABLE',
        connectionUrl:
          'ldaps://dc1.corp.example.test ldaps://dc2.corp.example.test',
        startTls: 'false',
        bindDn: 'CN=svc-idp,OU=Service,DC=corp,DC=example,DC=test',
        bindCredential: 'svc-test-pw',
        usersDn: 'OU=People,DC=corp,DC=example,DC=test',
        usernameLDAPAttribute: 'sAMAccountName',
        rdnLDAPAttribute: 'cn',
        uuidLDAPAttribute: 'objectGUID',
        userObjectClasses: 'person, organizationalPerson, user',
        customUserSearchFilter:
          '(!(userAccountControl:1.2.840.113556.1.4.803:=2))',
        importEnabled: 'true',
        pagination: 'true',
        batchSizeForSync: '200',
        fullSyncPeriod: '86400',
        changedSyncPeriod: '-1',
        connectionTimeout: '3000',
        ...config,
      }).map(([k, v]) => [k, [v]]),
    ),
    subComponents: mappers ? { [KEYCLOAK_LDAP_MAPPER]: mappers } : undefined,
  };
}

const realmWith = (...providers: KeycloakComponent[]): KeycloakRealmExport => ({
  realm: 'corp',
  components: { [KEYCLOAK_USER_STORAGE]: providers },
});

describe('keycloakLdapProviders', () => {
  it('maps an Active Directory provider: objectGUID, WRITABLE over ldaps, sync, paging', () => {
    const [p] = keycloakLdapProviders(realmWith(adProvider()), new Set());
    expect(p).toMatchObject({
      componentId: 'kc-ldap-1',
      name: 'corp-ad',
      bindCredential: 'svc-test-pw',
      data: {
        enabled: true,
        priority: 1,
        connectionUrl: 'ldaps://dc1.corp.example.test',
        usersDn: 'OU=People,DC=corp,DC=example,DC=test',
        userObjectClass: 'person',
        searchFilter:
          '(&(objectClass=organizationalPerson)(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))',
        usernameLdapAttr: 'sAMAccountName',
        rdnLdapAttr: 'cn',
        uuidLdapAttr: 'objectGUID',
        editMode: 'WRITABLE',
        syncMode: 'full',
        syncPeriod: 86400,
        pageSize: 200,
        connectionTimeout: 3000,
      },
    });
    expect(p.warnings).toEqual([
      "LDAP provider 'corp-ad': several connection URLs; only the first is kept",
    ]);
    // No mappers in the export: the default ones.
    expect(p.mappers.map((m) => m.ldapAttribute)).toEqual([
      'mail',
      'givenName',
      'sn',
    ]);
  });

  it('imports WRITABLE over plain ldap:// as READ_ONLY, and UNSYNCED too', () => {
    const [plain] = keycloakLdapProviders(
      realmWith(adProvider({ connectionUrl: 'ldap://dc1.corp.example.test' })),
      new Set(),
    );
    expect(plain.data.editMode).toBe('READ_ONLY');
    expect(plain.warnings.join()).toContain(
      'editMode WRITABLE refused (writing to LDAP needs an encrypted connection',
    );
    const [startTls] = keycloakLdapProviders(
      realmWith(
        adProvider({
          connectionUrl: 'ldap://dc1.corp.example.test',
          startTls: 'true',
        }),
      ),
      new Set(),
    );
    expect(startTls.data.editMode).toBe('WRITABLE');
    const [unsynced] = keycloakLdapProviders(
      realmWith(adProvider({ editMode: 'UNSYNCED' })),
      new Set(),
    );
    expect(unsynced.data.editMode).toBe('READ_ONLY');
    expect(unsynced.warnings.join()).toContain(
      'editMode UNSYNCED is not supported',
    );
  });

  it('keeps "sync registrations" for a WRITABLE provider only', () => {
    const [off] = keycloakLdapProviders(realmWith(adProvider()), new Set());
    expect(off.data.syncRegistrations).toBe(false);
    const [on] = keycloakLdapProviders(
      realmWith(adProvider({ syncRegistrations: 'true' })),
      new Set(),
    );
    expect(on.data.syncRegistrations).toBe(true);
    const [readOnly] = keycloakLdapProviders(
      realmWith(
        adProvider({ syncRegistrations: 'true', editMode: 'READ_ONLY' }),
      ),
      new Set(),
    );
    expect(readOnly.data.syncRegistrations).toBe(false);
  });

  it('imports a provider with a masked or vaulted credential disabled', () => {
    for (const bindCredential of ['**********', '${vault.ldap_pw}']) {
      const [p] = keycloakLdapProviders(
        realmWith(adProvider({ bindCredential })),
        new Set(),
      );
      expect(p.bindCredential).toBeNull();
      expect(p.data.enabled).toBe(false);
      expect(p.warnings.join()).toContain('imported disabled');
    }
  });

  it('prefers a changed-users period over a full one', () => {
    const [p] = keycloakLdapProviders(
      realmWith(
        adProvider({ changedSyncPeriod: '30', fullSyncPeriod: '86400' }),
      ),
      new Set(),
    );
    expect(p.data).toMatchObject({ syncMode: 'changed', syncPeriod: 60 });
  });

  it('maps attribute and group mappers, nested groups included', () => {
    const [p] = keycloakLdapProviders(
      realmWith(
        adProvider({}, [
          mapper('username', 'user-attribute-ldap-mapper', {
            'ldap.attribute': 'sAMAccountName',
            'user.model.attribute': 'username',
          }),
          mapper('email', 'user-attribute-ldap-mapper', {
            'ldap.attribute': 'mail',
            'user.model.attribute': 'email',
          }),
          mapper('creation date', 'user-attribute-ldap-mapper', {
            'ldap.attribute': 'whenCreated',
            'user.model.attribute': 'createTimestamp',
          }),
          mapper('department', 'user-attribute-ldap-mapper', {
            'ldap.attribute': 'department',
            'user.model.attribute': 'department',
          }),
          mapper('phone', 'user-attribute-ldap-mapper', {
            'ldap.attribute': 'telephoneNumber',
            'user.model.attribute': 'phone',
          }),
          mapper('groups', 'group-ldap-mapper', {
            'groups.dn': 'OU=Groups,DC=corp,DC=example,DC=test',
            'group.name.ldap.attribute': 'cn',
            'group.object.classes': 'group',
            'membership.ldap.attribute': 'member',
            'membership.attribute.type': 'DN',
            'user.roles.retrieve.strategy':
              'LOAD_GROUPS_BY_MEMBER_ATTRIBUTE_RECURSIVELY',
            'groups.ldap.filter': 'cn=app-*',
          }),
          mapper('memberof', 'group-ldap-mapper', {
            'groups.dn': 'OU=Teams,DC=corp,DC=example,DC=test',
            'user.roles.retrieve.strategy':
              'GET_GROUPS_FROM_USER_MEMBEROF_ATTRIBUTE',
            'preserve.group.inheritance': 'true',
          }),
          mapper(
            'MSAD account controls',
            'msad-user-account-control-mapper',
            {},
          ),
        ]),
      ),
      new Set(['department']),
    );
    expect(p.mappers).toEqual([
      {
        name: 'email',
        mapperType: 'user-attribute-ldap-mapper',
        ldapAttribute: 'mail',
        userAttribute: 'email',
        config: {},
      },
      {
        name: 'department',
        mapperType: 'user-attribute-ldap-mapper',
        ldapAttribute: 'department',
        userAttribute: 'department',
        config: {},
      },
      {
        name: 'groups',
        mapperType: 'group-ldap-mapper',
        ldapAttribute: 'member',
        userAttribute: '',
        config: {
          groupsDn: 'OU=Groups,DC=corp,DC=example,DC=test',
          groupObjectClass: 'group',
          groupNameLdapAttr: 'cn',
          groupsFilter: '(cn=app-*)',
          retrieveStrategy: 'member',
          membershipAttrType: 'DN',
          nestedGroups: true,
        },
      },
      {
        name: 'memberof',
        mapperType: 'group-ldap-mapper',
        ldapAttribute: 'memberOf',
        userAttribute: '',
        config: {
          groupsDn: 'OU=Teams,DC=corp,DC=example,DC=test',
          groupObjectClass: 'groupOfNames',
          groupNameLdapAttr: 'cn',
          retrieveStrategy: 'memberOf',
          membershipAttrType: 'DN',
          nestedGroups: true,
        },
      },
    ]);
    expect(p.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "mapper 'phone' left out: 'phone' is not a custom attribute",
        ),
        expect.stringContaining(
          "group mapper 'memberof': the group hierarchy is not recreated",
        ),
        expect.stringContaining(
          "mapper 'MSAD account controls' (msad-user-account-control-mapper) is not supported",
        ),
      ]),
    );
  });

  it('ignores other user storage providers', () => {
    expect(
      keycloakLdapProviders(
        realmWith({ name: 'kerberos', providerId: 'kerberos' }),
        new Set(),
      ),
    ).toEqual([]);
  });
});

describe('KeycloakImporterService: LDAP federation', () => {
  it('creates the provider and keeps its users linked by LDAP_ID', async () => {
    const prisma: any = {
      realm: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'realm-1' }),
      },
      role: { findFirst: jest.fn(), create: jest.fn() },
      group: { findFirst: jest.fn(), create: jest.fn() },
      clientScope: { findFirst: jest.fn(), create: jest.fn() },
      client: { findFirst: jest.fn(), create: jest.fn() },
      customAttribute: { findMany: jest.fn().mockResolvedValue([]) },
      userFederation: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'fed-1' }),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
        createManyAndReturn: jest.fn().mockResolvedValue([{ id: 'user-1' }]),
      },
      userRole: { create: jest.fn() },
      identityProvider: { findFirst: jest.fn(), create: jest.fn() },
      $transaction: jest.fn((cb: (tx: unknown) => Promise<unknown>) =>
        cb(prisma),
      ),
    };
    const module = await Test.createTestingModule({
      providers: [
        KeycloakImporterService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: CryptoService,
          useValue: {
            hashPassword: jest.fn().mockResolvedValue('hashed'),
            encryptSecret: jest.fn((v: string) => `sealed:${v}`),
          },
        },
      ],
    }).compile();
    const service = module.get(KeycloakImporterService);

    const report = await service.importRealm(
      {
        ...realmWith(adProvider()),
        users: [
          {
            username: 'alice',
            federationLink: 'kc-ldap-1',
            attributes: {
              LDAP_ID: ['01020304-0506-0708-090a-0b0c0d0e0f10'],
              LDAP_ENTRY_DN: ['CN=Alice,OU=People,DC=corp,DC=example,DC=test'],
            },
          },
        ],
      },
      { dryRun: false },
    );

    expect(report.errors).toEqual([]);
    expect(report.summary.userFederations).toEqual({
      created: 1,
      skipped: 0,
      failed: 0,
    });
    expect(prisma.userFederation.create.mock.calls[0][0].data).toMatchObject({
      realmId: 'realm-1',
      name: 'corp-ad',
      editMode: 'WRITABLE',
      uuidLdapAttr: 'objectGUID',
      bindCredential: expect.stringContaining('svc-test-pw'),
    });
    expect(prisma.user.createManyAndReturn.mock.calls[0][0].data).toMatchObject(
      {
        username: 'alice',
        federationLink: 'fed-1',
        federationExternalId: '01020304-0506-0708-090a-0b0c0d0e0f10',
      },
    );
  });
});
