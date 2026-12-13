import {
  NotFoundException,
  ConflictException,
  BadRequestException,
  BadGatewayException,
  InternalServerErrorException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

jest.mock('./ldap.client.js', () => ({
  ...jest.requireActual<typeof import('./ldap.client.js')>('./ldap.client.js'),
  LdapClientWrapper: jest.fn().mockImplementation(() => ({
    testConnection: jest.fn(),
    authenticate: jest.fn(),
    searchUser: jest.fn(),
    searchUsers: jest.fn(),
  })),
}));

import { UserFederationService } from './user-federation.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import { LdapClientWrapper, LdapOperationError } from './ldap.client.js';
import { SyncInProgressError } from './ldap-sync.service.js';
import { DEFAULT_MAPPERS } from './ldap-mappers.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { SECRET_PLACEHOLDER } from '../realms/secret-placeholder.js';

const MockLdapClientWrapper = LdapClientWrapper as jest.MockedClass<
  typeof LdapClientWrapper
>;

describe('UserFederationService', () => {
  const crypto = new CryptoService();
  let service: UserFederationService;
  let prisma: MockPrismaService;
  let ldapSync: {
    sync: jest.Mock;
    importUser: jest.Mock;
    syncAccountStatus: jest.Mock;
  };

  const mockRealm = { id: 'realm-1', name: 'test-realm' };

  const mockFederation = {
    id: 'fed-1',
    realmId: 'realm-1',
    name: 'my-ldap',
    providerType: 'ldap',
    enabled: true,
    priority: 0,
    connectionUrl: 'ldap://localhost:389',
    bindDn: 'cn=admin,dc=example,dc=com',
    bindCredential: 'secret',
    startTls: false,
    connectionTimeout: 5000,
    usersDn: 'ou=users,dc=example,dc=com',
    userObjectClass: 'inetOrgPerson',
    usernameLdapAttr: 'uid',
    rdnLdapAttr: 'uid',
    uuidLdapAttr: 'entryUUID',
    searchFilter: null,
    syncMode: 'on_demand',
    syncPeriod: 3600,
    importEnabled: true,
    editMode: 'READ_ONLY',
    realm: { id: 'realm-1', name: 'test-realm' },
    mappers: [],
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    ldapSync = {
      sync: jest.fn(),
      importUser: jest.fn(),
      syncAccountStatus: jest.fn(),
    };
    service = new UserFederationService(prisma as any, crypto, ldapSync as any);
    MockLdapClientWrapper.mockClear();
  });

  // ── create ───────────────────────────────────────────────────────────

  describe('create', () => {
    const minimalDto = {
      name: 'my-ldap',
      connectionUrl: 'ldap://localhost:389',
      bindDn: 'cn=admin,dc=example,dc=com',
      bindCredential: 'secret',
      usersDn: 'ou=users,dc=example,dc=com',
    };

    it('should create a federation with defaults', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);
      prisma.userFederation.findUnique.mockResolvedValue(null);
      prisma.userFederation.create.mockResolvedValue(mockFederation);

      const result = await service.create('test-realm', minimalDto);

      expect(prisma.realm.findUnique).toHaveBeenCalledWith({
        where: { name: 'test-realm' },
      });
      expect(prisma.userFederation.findUnique).toHaveBeenCalledWith({
        where: { realmId_name: { realmId: 'realm-1', name: 'my-ldap' } },
      });
      expect(prisma.userFederation.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          realmId: 'realm-1',
          name: 'my-ldap',
          providerType: 'ldap',
          enabled: true,
          priority: 0,
          startTls: false,
          connectionTimeout: 5000,
          userObjectClass: 'inetOrgPerson',
          usernameLdapAttr: 'uid',
          rdnLdapAttr: 'uid',
          uuidLdapAttr: 'entryUUID',
          searchFilter: null,
          syncMode: 'on_demand',
          syncPeriod: 3600,
          importEnabled: true,
          editMode: 'READ_ONLY',
          // New providers disable users that leave the directory.
          removeMissing: 'disable',
          pageSize: 500,
          // The formerly hard-coded mail, givenName and sn mapping.
          mappers: { create: DEFAULT_MAPPERS },
        }),
        include: { mappers: true },
      });
      expect(result).toEqual(mockFederation);
      const stored = (
        prisma.userFederation.create.mock.calls[0][0] as {
          data: { bindCredential: string };
        }
      ).data.bindCredential;
      expect(stored).not.toBe('secret');
      expect(crypto.decrypt(stored)).toBe('secret');
    });

    it('should create a federation with all fields provided', async () => {
      const fullDto = {
        ...minimalDto,
        providerType: 'ad',
        enabled: false,
        priority: 5,
        startTls: true,
        connectionTimeout: 10000,
        userObjectClass: 'person',
        usernameLdapAttr: 'sAMAccountName',
        rdnLdapAttr: 'cn',
        uuidLdapAttr: 'objectGUID',
        searchFilter: '(memberOf=cn=users)',
        syncMode: 'full',
        syncPeriod: 7200,
        importEnabled: false,
        editMode: 'READ_ONLY',
        removeMissing: 'ignore',
        pageSize: 100,
      };

      prisma.realm.findUnique.mockResolvedValue(mockRealm);
      prisma.userFederation.findUnique.mockResolvedValue(null);
      prisma.userFederation.create.mockResolvedValue({
        ...mockFederation,
        ...fullDto,
      });

      await service.create('test-realm', fullDto);

      expect(prisma.userFederation.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          providerType: 'ad',
          enabled: false,
          priority: 5,
          startTls: true,
          connectionTimeout: 10000,
          userObjectClass: 'person',
          usernameLdapAttr: 'sAMAccountName',
          rdnLdapAttr: 'cn',
          uuidLdapAttr: 'objectGUID',
          searchFilter: '(memberOf=cn=users)',
          syncMode: 'full',
          syncPeriod: 7200,
          importEnabled: false,
          editMode: 'READ_ONLY',
          removeMissing: 'ignore',
          pageSize: 100,
        }),
        include: { mappers: true },
      });
    });

    it('should throw NotFoundException when realm does not exist', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);

      await expect(service.create('unknown', minimalDto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw ConflictException when federation name already exists', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);

      await expect(service.create('test-realm', minimalDto)).rejects.toThrow(
        ConflictException,
      );
    });
  });

  // ── findAll ──────────────────────────────────────────────────────────

  describe('findAll', () => {
    it('should return all federations ordered by priority', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);

      const result = await service.findAll('test-realm');

      expect(prisma.userFederation.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        orderBy: { priority: 'asc' },
      });
      expect(result).toEqual([mockFederation]);
    });

    it('should throw NotFoundException when realm does not exist', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);

      await expect(service.findAll('unknown')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ── findById ─────────────────────────────────────────────────────────

  describe('findById', () => {
    it('should return the federation when found and realm matches', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);

      const result = await service.findById('test-realm', 'fed-1');

      expect(prisma.userFederation.findUnique).toHaveBeenCalledWith({
        where: { id: 'fed-1' },
        // Only the realm's name, never the full realm row (settings, secrets).
        include: {
          realm: { select: { name: true } },
          mappers: { orderBy: { name: 'asc' } },
        },
      });
      expect(result).toEqual(mockFederation);
    });

    it('should throw NotFoundException when federation does not exist', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(null);

      await expect(service.findById('test-realm', 'fed-x')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw NotFoundException when realm name does not match', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);

      await expect(service.findById('other-realm', 'fed-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ── update ───────────────────────────────────────────────────────────

  describe('update', () => {
    it('should update a federation', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);
      const updated = { ...mockFederation, priority: 10 };
      prisma.userFederation.update.mockResolvedValue(updated);

      const result = await service.update('test-realm', 'fed-1', {
        priority: 10,
      });

      expect(prisma.userFederation.update).toHaveBeenCalledWith({
        where: { id: 'fed-1' },
        data: expect.objectContaining({ priority: 10 }),
      });
      expect(result).toEqual(updated);
    });

    it('keeps the stored credential when the placeholder is sent back', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);
      prisma.userFederation.update.mockResolvedValue(mockFederation);

      await service.update('test-realm', 'fed-1', {
        bindCredential: SECRET_PLACEHOLDER,
      });

      const data = (
        prisma.userFederation.update.mock.calls[0][0] as {
          data: Record<string, unknown>;
        }
      ).data;
      expect(data['bindCredential']).toBeUndefined();
    });

    it('encrypts a new credential on update', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);
      prisma.userFederation.update.mockResolvedValue(mockFederation);

      await service.update('test-realm', 'fed-1', { bindCredential: 'new' });

      const data = (
        prisma.userFederation.update.mock.calls[0][0] as {
          data: { bindCredential: string };
        }
      ).data;
      expect(crypto.decrypt(data.bindCredential)).toBe('new');
    });

    it('should throw NotFoundException when federation not found', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(null);

      await expect(
        service.update('test-realm', 'fed-x', { priority: 10 }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ── remove ───────────────────────────────────────────────────────────

  describe('remove', () => {
    it('should delete the federation', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);
      prisma.userFederation.delete.mockResolvedValue(mockFederation);

      const result = await service.remove('test-realm', 'fed-1');

      expect(prisma.userFederation.delete).toHaveBeenCalledWith({
        where: { id: 'fed-1' },
      });
      expect(result).toEqual(mockFederation);
    });

    it('should throw NotFoundException when federation not found', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(null);

      await expect(service.remove('test-realm', 'fed-x')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ── testConnection ───────────────────────────────────────────────────

  describe('testConnection', () => {
    it('should return success when LDAP connection succeeds', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);

      // After findById resolves, createLdapClient will instantiate a new mock.
      // We pre-configure what the next instance will return.
      const mockTestConn = jest.fn().mockResolvedValue({ success: true });
      MockLdapClientWrapper.mockImplementationOnce(() => ({
        testConnection: mockTestConn,
        authenticate: jest.fn(),
        searchUser: jest.fn(),
        searchUsers: jest.fn(),
      }));

      const result = await service.testConnection('test-realm', 'fed-1');

      expect(MockLdapClientWrapper).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionUrl: 'ldap://localhost:389',
          bindDn: 'cn=admin,dc=example,dc=com',
          bindCredential: 'secret',
        }),
        expect.objectContaining({
          usersDn: 'ou=users,dc=example,dc=com',
        }),
      );
      expect(result).toEqual({ success: true });
    });

    it('binds with the decrypted credential when it is stored encrypted', async () => {
      prisma.userFederation.findUnique.mockResolvedValue({
        ...mockFederation,
        bindCredential: crypto.encryptSecret('secret'),
      });
      MockLdapClientWrapper.mockImplementationOnce(() => ({
        testConnection: jest.fn().mockResolvedValue({ success: true }),
        authenticate: jest.fn(),
        searchUser: jest.fn(),
        searchUsers: jest.fn(),
      }));

      await service.testConnection('test-realm', 'fed-1');

      expect(MockLdapClientWrapper).toHaveBeenLastCalledWith(
        expect.objectContaining({ bindCredential: 'secret' }),
        expect.anything(),
      );
    });

    it('should return failure when LDAP connection fails', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);

      const mockTestConn = jest
        .fn()
        .mockResolvedValue({ success: false, error: 'Connection refused' });
      MockLdapClientWrapper.mockImplementationOnce(() => ({
        testConnection: mockTestConn,
        authenticate: jest.fn(),
        searchUser: jest.fn(),
        searchUsers: jest.fn(),
      }));

      const result = await service.testConnection('test-realm', 'fed-1');

      expect(result).toEqual({ success: false, error: 'Connection refused' });
    });
  });

  // ── syncUsers ────────────────────────────────────────────────────────

  describe('syncUsers', () => {
    it('refuses when import is disabled, without contacting LDAP', async () => {
      prisma.userFederation.findUnique.mockResolvedValue({
        ...mockFederation,
        importEnabled: false,
      });

      await expect(service.syncUsers('test-realm', 'fed-1')).rejects.toThrow(
        BadRequestException,
      );
      expect(ldapSync.sync).not.toHaveBeenCalled();
    });

    it('runs the sync in the requested mode and returns its result', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);
      const result = { mode: 'changed', added: 1, message: 'ok' };
      ldapSync.sync.mockResolvedValue(result);

      await expect(
        service.syncUsers('test-realm', 'fed-1', 'changed', {
          adminUserId: 'admin-1',
        }),
      ).resolves.toBe(result);
      expect(ldapSync.sync).toHaveBeenCalledWith(
        mockFederation,
        'changed',
        'manual',
        { adminUserId: 'admin-1' },
      );
    });

    it('answers 502 with the LDAP error when LDAP fails', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);
      ldapSync.sync.mockRejectedValue(
        new LdapOperationError('bind', 'Invalid Credentials'),
      );

      const err = await service
        .syncUsers('test-realm', 'fed-1')
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadGatewayException);
      expect((err as Error).message).toBe(
        'LDAP bind failed: Invalid Credentials',
      );
    });

    it('answers 409 while another sync runs', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);
      ldapSync.sync.mockRejectedValue(new SyncInProgressError());

      await expect(service.syncUsers('test-realm', 'fed-1')).rejects.toThrow(
        ConflictException,
      );
    });

    it('answers 500 without internals on any other failure', async () => {
      prisma.userFederation.findUnique.mockResolvedValue(mockFederation);
      ldapSync.sync.mockRejectedValue(new Error('connection pool timeout'));

      const err = await service
        .syncUsers('test-realm', 'fed-1')
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(InternalServerErrorException);
      expect((err as Error).message).toBe(
        'LDAP sync failed; see the server log',
      );
    });
  });

  // ── mappers ──────────────────────────────────────────────────────────

  describe('mappers', () => {
    const fedWithMapper = {
      ...mockFederation,
      mappers: [
        {
          id: 'm-1',
          name: 'email',
          mapperType: 'user-attribute-ldap-mapper',
          ldapAttribute: 'mail',
          userAttribute: 'email',
          config: {},
        },
      ],
    };

    beforeEach(() => {
      prisma.userFederationMapper = {
        create: jest
          .fn()
          .mockImplementation(({ data }) => ({ id: 'm-new', ...data })),
        update: jest.fn().mockImplementation(({ data }) => data),
        delete: jest.fn().mockResolvedValue({ id: 'm-1' }),
      };
      prisma.userFederation.findUnique.mockResolvedValue(fedWithMapper);
    });

    it('lists the mappers', async () => {
      await expect(service.listMappers('test-realm', 'fed-1')).resolves.toBe(
        fedWithMapper.mappers,
      );
    });

    it('creates an attribute mapper to a built-in field', async () => {
      await service.createMapper('test-realm', 'fed-1', {
        name: 'phone-less name',
        mapperType: 'user-attribute-ldap-mapper',
        ldapAttribute: 'displayName',
        userAttribute: 'firstName',
      });
      expect(prisma.userFederationMapper.create).toHaveBeenCalledWith({
        data: {
          name: 'phone-less name',
          mapperType: 'user-attribute-ldap-mapper',
          ldapAttribute: 'displayName',
          userAttribute: 'firstName',
          config: {},
          federationId: 'fed-1',
        },
      });
    });

    it('creates an attribute mapper to a custom attribute of the realm', async () => {
      prisma.customAttribute.findUnique.mockResolvedValue({ id: 'ca-1' });
      await service.createMapper('test-realm', 'fed-1', {
        name: 'department',
        mapperType: 'user-attribute-ldap-mapper',
        ldapAttribute: 'departmentNumber',
        userAttribute: 'department',
      });
      expect(prisma.customAttribute.findUnique).toHaveBeenCalledWith({
        where: { realmId_name: { realmId: 'realm-1', name: 'department' } },
      });
      expect(prisma.userFederationMapper.create).toHaveBeenCalled();
    });

    it('rejects an attribute mapper to an unknown user attribute', async () => {
      prisma.customAttribute.findUnique.mockResolvedValue(null);
      await expect(
        service.createMapper('test-realm', 'fed-1', {
          name: 'x',
          mapperType: 'user-attribute-ldap-mapper',
          ldapAttribute: 'title',
          userAttribute: 'jobTitle',
        }),
      ).rejects.toThrow(
        "userAttribute must be email, firstName, lastName or a custom attribute of the realm; 'jobTitle' is neither",
      );
    });

    it('requires both attributes on an attribute mapper', async () => {
      await expect(
        service.createMapper('test-realm', 'fed-1', {
          name: 'x',
          mapperType: 'user-attribute-ldap-mapper',
          userAttribute: 'email',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('creates a group mapper and checks its config', async () => {
      await service.createMapper('test-realm', 'fed-1', {
        name: 'groups',
        mapperType: 'group-ldap-mapper',
        config: { groupsDn: 'ou=groups,dc=example,dc=com' },
      });
      expect(prisma.userFederationMapper.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          mapperType: 'group-ldap-mapper',
          ldapAttribute: 'member',
          userAttribute: '',
        }),
      });

      await expect(
        service.createMapper('test-realm', 'fed-1', {
          name: 'bad',
          mapperType: 'group-ldap-mapper',
          config: {},
        }),
      ).rejects.toThrow('Invalid group mapper: config.groupsDn is required');
    });

    it('answers 409 for a duplicate name', async () => {
      prisma.userFederationMapper.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      await expect(
        service.createMapper('test-realm', 'fed-1', {
          name: 'email',
          mapperType: 'user-attribute-ldap-mapper',
          ldapAttribute: 'mail',
          userAttribute: 'email',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('updates a mapper of the provider, merging the stored values', async () => {
      await service.updateMapper('test-realm', 'fed-1', 'm-1', {
        ldapAttribute: 'userPrincipalName',
      });
      expect(prisma.userFederationMapper.update).toHaveBeenCalledWith({
        where: { id: 'm-1' },
        data: expect.objectContaining({
          name: 'email',
          ldapAttribute: 'userPrincipalName',
          userAttribute: 'email',
        }),
      });
    });

    it('does not touch a mapper of another provider', async () => {
      await expect(
        service.updateMapper('test-realm', 'fed-1', 'm-other', { name: 'x' }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.removeMapper('test-realm', 'fed-1', 'm-other'),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.userFederationMapper.delete).not.toHaveBeenCalled();
    });

    it('deletes a mapper', async () => {
      await service.removeMapper('test-realm', 'fed-1', 'm-1');
      expect(prisma.userFederationMapper.delete).toHaveBeenCalledWith({
        where: { id: 'm-1' },
      });
    });
  });

  // ── authenticateViaFederation ────────────────────────────────────────

  describe('authenticateViaFederation', () => {
    const linkedUser = {
      id: 'user-1',
      username: 'alice',
      realmId: 'realm-1',
      enabled: true,
      federationLink: 'fed-1',
      federationExternalId: 'uuid-alice',
    };
    const entry = (uid = 'alice', uuid = 'uuid-alice') => ({
      dn: `uid=${uid},ou=users,dc=example,dc=com`,
      uid,
      uuid,
      attributes: { mail: [`${uid}@example.com`] },
    });
    // `found`: the entry the username search finds; `passwordOk`: the
    // result of the bind as it.
    const ldapClient = (
      found: ReturnType<typeof entry> | null,
      passwordOk = true,
    ) => ({
      testConnection: jest.fn(),
      searchUser: jest.fn().mockResolvedValue(found),
      verifyPassword: jest.fn().mockResolvedValue(passwordOk),
      searchUsers: jest.fn(),
    });

    beforeEach(() => {
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.user.update.mockResolvedValue({});
    });

    it('checks AD account status before trying the password bind', async () => {
      const disabled = {
        ...entry(),
        attributes: { ...entry().attributes, useraccountcontrol: ['514'] },
      };
      const client = ldapClient(disabled);
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);
      prisma.user.findUnique.mockResolvedValue(linkedUser);
      MockLdapClientWrapper.mockImplementationOnce(() => client as never);
      ldapSync.syncAccountStatus.mockResolvedValue(false);

      await expect(
        service.authenticateViaFederation('realm-1', 'alice', 'pw'),
      ).resolves.toEqual({ authenticated: false });
      expect(ldapSync.syncAccountStatus).toHaveBeenCalledWith(
        mockRealm,
        linkedUser,
        disabled,
        'fed-1',
      );
      expect(client.verifyPassword).not.toHaveBeenCalled();
    });

    it('signs in the linked user the directory verified', async () => {
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);
      MockLdapClientWrapper.mockImplementationOnce(
        () => ldapClient(entry()) as never,
      );
      prisma.user.findUnique.mockResolvedValue(linkedUser);

      const result = await service.authenticateViaFederation(
        'realm-1',
        'alice',
        'password123',
      );

      expect(result).toEqual({ authenticated: true, userId: 'user-1' });
      expect(prisma.userFederation.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', enabled: true },
        orderBy: { priority: 'asc' },
        include: { mappers: true, realm: { select: { name: true } } },
      });
      // Nothing to record: same UUID, same username.
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('finds a user renamed in LDAP by the entry UUID, and renames it', async () => {
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);
      MockLdapClientWrapper.mockImplementationOnce(
        () => ldapClient(entry('alice.smith')) as never,
      );
      prisma.user.findFirst.mockResolvedValue(linkedUser);
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.authenticateViaFederation('realm-1', 'alice.smith', 'pw'),
      ).resolves.toEqual({ authenticated: true, userId: 'user-1' });
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          federationLink: 'fed-1',
          federationExternalId: 'uuid-alice',
        },
      });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { username: 'alice.smith' },
      });
      expect(ldapSync.importUser).not.toHaveBeenCalled();
    });

    it('stores the UUID of a user linked before UUIDs were kept', async () => {
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);
      MockLdapClientWrapper.mockImplementationOnce(
        () => ldapClient(entry()) as never,
      );
      prisma.user.findUnique.mockResolvedValue({
        ...linkedUser,
        federationExternalId: null,
      });

      await expect(
        service.authenticateViaFederation('realm-1', 'alice', 'pw'),
      ).resolves.toEqual({ authenticated: true, userId: 'user-1' });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { federationExternalId: 'uuid-alice' },
      });
    });

    it('never signs in the user of another entry that had the same username', async () => {
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);
      MockLdapClientWrapper.mockImplementationOnce(
        () => ldapClient(entry('alice', 'uuid-new-alice')) as never,
      );
      prisma.user.findUnique.mockResolvedValue(linkedUser);

      await expect(
        service.authenticateViaFederation('realm-1', 'alice', 'pw'),
      ).resolves.toEqual({ authenticated: false });
      expect(ldapSync.importUser).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('refuses a disabled linked user', async () => {
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);
      MockLdapClientWrapper.mockImplementationOnce(
        () => ldapClient(entry('alice.smith')) as never,
      );
      prisma.user.findFirst.mockResolvedValue({
        ...linkedUser,
        enabled: false,
      });

      await expect(
        service.authenticateViaFederation('realm-1', 'alice.smith', 'pw'),
      ).resolves.toEqual({ authenticated: false });
    });

    it('never signs in a local user, or another provider’s, on a directory password', async () => {
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);
      for (const federationLink of [null, 'fed-2']) {
        MockLdapClientWrapper.mockImplementationOnce(
          () => ldapClient(entry()) as never,
        );
        prisma.user.findUnique.mockResolvedValue({
          ...linkedUser,
          federationLink,
        });

        await expect(
          service.authenticateViaFederation('realm-1', 'alice', 'pw'),
        ).resolves.toEqual({ authenticated: false });
      }
      expect(ldapSync.importUser).not.toHaveBeenCalled();
    });

    it('imports the user with the mappers when not found locally', async () => {
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);
      const ldapUser = entry('alice', 'ldap-uuid-1');
      MockLdapClientWrapper.mockImplementationOnce(
        () => ldapClient(ldapUser) as never,
      );
      prisma.user.findUnique.mockResolvedValue(null);
      ldapSync.importUser.mockResolvedValue({ id: 'user-new' });

      const result = await service.authenticateViaFederation(
        'realm-1',
        'alice',
        'password123',
      );

      expect(result).toEqual({ authenticated: true, userId: 'user-new' });
      expect(ldapSync.importUser).toHaveBeenCalledWith(
        mockFederation,
        ldapUser,
      );
    });

    it('finds the linked user when the directory matched another letter case', async () => {
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);
      MockLdapClientWrapper.mockImplementationOnce(
        () => ldapClient(entry()) as never,
      );
      prisma.user.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(linkedUser);

      await expect(
        service.authenticateViaFederation('realm-1', 'Alice', 'pw'),
      ).resolves.toEqual({ authenticated: true, userId: 'user-1' });
      expect(ldapSync.importUser).not.toHaveBeenCalled();
    });

    it('checks the lockout of a user renamed in LDAP before the password, and counts a wrong one', async () => {
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);
      prisma.user.findFirst.mockResolvedValue(linkedUser);
      prisma.user.findUnique.mockResolvedValue(null);
      const locked = new Error('locked');
      const client = ldapClient(entry('alice.smith'));
      MockLdapClientWrapper.mockImplementationOnce(() => client as never);
      const beforePasswordCheck = jest.fn().mockRejectedValue(locked);
      await expect(
        service.authenticateViaFederation('realm-1', 'alice.smith', 'pw', {
          beforePasswordCheck,
        }),
      ).rejects.toBe(locked);
      expect(beforePasswordCheck).toHaveBeenCalledWith(linkedUser);
      expect(client.verifyPassword).not.toHaveBeenCalled();

      const wrong = ldapClient(entry('alice.smith'), false);
      MockLdapClientWrapper.mockImplementationOnce(() => wrong as never);
      const onWrongPassword = jest.fn().mockResolvedValue(undefined);
      await expect(
        service.authenticateViaFederation('realm-1', 'alice.smith', 'bad', {
          beforePasswordCheck: jest.fn(),
          onWrongPassword,
        }),
      ).resolves.toEqual({ authenticated: false });
      expect(wrong.verifyPassword).toHaveBeenCalledWith(
        'uid=alice.smith,ou=users,dc=example,dc=com',
        'bad',
      );
      expect(onWrongPassword).toHaveBeenCalledWith(linkedUser);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('imports no one on a wrong password, and binds with no empty password', async () => {
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);
      prisma.user.findUnique.mockResolvedValue(null);
      MockLdapClientWrapper.mockImplementationOnce(
        () => ldapClient(entry(), false) as never,
      );
      await expect(
        service.authenticateViaFederation('realm-1', 'alice', 'bad'),
      ).resolves.toEqual({ authenticated: false });
      await expect(
        service.authenticateViaFederation('realm-1', 'alice', ''),
      ).resolves.toEqual({ authenticated: false });
      expect(ldapSync.importUser).not.toHaveBeenCalled();
    });

    it('should return not authenticated when no federations match', async () => {
      prisma.userFederation.findMany.mockResolvedValue([]);

      const result = await service.authenticateViaFederation(
        'realm-1',
        'alice',
        'password123',
      );

      expect(result).toEqual({ authenticated: false });
    });

    it('should return not authenticated when LDAP auth fails', async () => {
      prisma.userFederation.findMany.mockResolvedValue([mockFederation]);
      MockLdapClientWrapper.mockImplementationOnce(
        () => ldapClient(null) as never,
      );

      const result = await service.authenticateViaFederation(
        'realm-1',
        'alice',
        'wrong-password',
      );

      expect(result).toEqual({ authenticated: false });
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('should return not authenticated when user not found locally and import disabled', async () => {
      prisma.userFederation.findMany.mockResolvedValue([
        { ...mockFederation, importEnabled: false },
      ]);
      MockLdapClientWrapper.mockImplementationOnce(
        () => ldapClient(entry()) as never,
      );
      prisma.user.findUnique.mockResolvedValue(null);

      const result = await service.authenticateViaFederation(
        'realm-1',
        'alice',
        'password123',
      );

      expect(result).toEqual({ authenticated: false });
      expect(ldapSync.importUser).not.toHaveBeenCalled();
    });

    it('should try next federation when first one fails LDAP auth', async () => {
      const fed2 = { ...mockFederation, id: 'fed-2', priority: 1 };
      prisma.userFederation.findMany.mockResolvedValue([mockFederation, fed2]);
      MockLdapClientWrapper.mockImplementationOnce(
        () => ldapClient(null) as never,
      ).mockImplementationOnce(() => ldapClient(entry()) as never);
      prisma.user.findUnique.mockResolvedValue({
        ...linkedUser,
        federationLink: 'fed-2',
      });

      const result = await service.authenticateViaFederation(
        'realm-1',
        'alice',
        'password123',
      );

      expect(MockLdapClientWrapper).toHaveBeenCalledTimes(2);
      expect(result).toEqual({ authenticated: true, userId: 'user-1' });
    });
  });

  describe('editMode WRITABLE', () => {
    it('is refused over plain ldap:// without StartTLS', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);
      prisma.userFederation.findUnique.mockResolvedValue(null);
      await expect(
        service.create('test-realm', {
          name: 'w',
          connectionUrl: 'ldap://directory.example.test',
          bindDn: 'cn=admin',
          bindCredential: 'pw',
          usersDn: 'ou=users',
          editMode: 'WRITABLE',
        }),
      ).rejects.toThrow(
        /editMode WRITABLE: writing to LDAP needs an encrypted connection/,
      );
      expect(prisma.userFederation.create).not.toHaveBeenCalled();
    });

    it('is accepted over ldaps:// or with StartTLS', async () => {
      prisma.realm.findUnique.mockResolvedValue(mockRealm);
      prisma.userFederation.findUnique.mockResolvedValue(null);
      prisma.userFederation.create.mockResolvedValue({});
      for (const extra of [
        { connectionUrl: 'ldaps://directory.example.test' },
        { connectionUrl: 'ldap://directory.example.test', startTls: true },
      ]) {
        await service.create('test-realm', {
          name: 'w',
          bindDn: 'cn=admin',
          bindCredential: 'pw',
          usersDn: 'ou=users',
          editMode: 'WRITABLE',
          ...extra,
        });
      }
      expect(prisma.userFederation.create).toHaveBeenCalledTimes(2);
      expect(prisma.userFederation.create.mock.calls[0][0].data).toMatchObject({
        editMode: 'WRITABLE',
      });
    });

    it('an update turning StartTLS off on a writable provider is refused', async () => {
      prisma.userFederation.findUnique.mockResolvedValue({
        ...mockFederation,
        editMode: 'WRITABLE',
        startTls: true,
        realm: { name: 'test-realm' },
        mappers: [],
      });
      await expect(
        service.update('test-realm', 'fed-1', { startTls: false }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.userFederation.update).not.toHaveBeenCalled();
    });
  });
});
