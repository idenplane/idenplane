import { BadRequestException, ConflictException } from '@nestjs/common';
import { makeFakeIdp } from '../broker/saml/__mocks__/fake-saml-idp.js';

jest.mock('../crypto/jwk.service.js', () => ({
  JwkService: jest.fn(),
}));

import { RealmImportService } from './realm-import.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';

describe('RealmImportService', () => {
  let service: RealmImportService;
  let prisma: MockPrismaService;
  let jwkService: { generateRsaKeyPair: jest.Mock; generateKeyPair: jest.Mock };
  let cache: {
    invalidateRealmCache: jest.Mock;
    invalidateCorsOrigins: jest.Mock;
  };
  let cors: { invalidateLocalCache: jest.Mock };

  /** The built-in scopes seeded through the transaction. */
  const seededScopeNames = () =>
    prisma.clientScope.create.mock.calls
      .map((c) => c[0].data)
      .filter((d) => d.builtIn === true && d.protocolMappers)
      .map((d) => d.name);

  const keyPair = {
    kid: 'kid-1',
    publicKeyPem: '-----BEGIN PUBLIC KEY-----\nfake\n-----END PUBLIC KEY-----',
    privateKeyPem:
      '-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----',
  };

  const validPayload = {
    version: 1,
    realm: {
      name: 'imported-realm',
      displayName: 'Imported',
      enabled: true,
    },
    clients: [
      {
        clientId: 'app-1',
        clientType: 'CONFIDENTIAL',
        name: 'App 1',
        enabled: true,
        redirectUris: ['http://localhost/callback'],
        grantTypes: ['authorization_code'],
      },
    ],
    roles: [
      { name: 'admin', description: 'Admin role', clientId: null },
      { name: 'client-admin', description: 'Client admin', clientId: 'app-1' },
    ],
    groups: [
      { name: 'devs', description: 'Developers', parentName: null },
      { name: 'backend', description: 'Backend devs', parentName: 'devs' },
    ],
    clientScopes: [
      {
        name: 'openid',
        description: 'OpenID scope',
        protocol: 'openid-connect',
        builtIn: true,
        protocolMappers: [
          {
            name: 'sub',
            mapperType: 'oidc-usermodel-attribute-mapper',
            config: {},
          },
        ],
      },
    ],
    identityProviders: [
      {
        alias: 'google',
        displayName: 'Google',
        enabled: true,
        providerType: 'oidc',
        clientId: 'google-client',
        authorizationUrl: 'https://accounts.google.com/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
      },
    ],
    clientScopeAssignments: [
      { clientId: 'app-1', defaultScopes: ['openid'], optionalScopes: [] },
    ],
    users: [
      {
        username: 'testuser',
        email: 'test@example.com',
        enabled: true,
        roles: [{ name: 'admin', clientId: null }],
        groups: ['devs'],
      },
    ],
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    jwkService = {
      generateRsaKeyPair: jest.fn().mockResolvedValue(keyPair),
      generateKeyPair: jest.fn().mockResolvedValue(keyPair),
    };
    cache = {
      invalidateRealmCache: jest.fn().mockResolvedValue(undefined),
      invalidateCorsOrigins: jest.fn().mockResolvedValue(undefined),
    };
    cors = { invalidateLocalCache: jest.fn() };
    // The import runs in one interactive transaction; the mock runs it
    // against the same mock client.
    prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(prisma),
    );

    service = new RealmImportService(
      prisma as any,
      jwkService as any,
      new CryptoService(),
      cache as any,
      cors as any,
    );

    // Default mock return values
    prisma.realm.findUnique.mockResolvedValue(null);
    prisma.realm.create.mockResolvedValue({
      id: 'new-realm-id',
      name: 'imported-realm',
    });
    prisma.clientScope.create.mockResolvedValue({ id: 'scope-db-1' });
    prisma.protocolMapper.create.mockResolvedValue({});
    prisma.client.create.mockResolvedValue({ id: 'client-db-1' });
    prisma.role.create
      .mockResolvedValueOnce({ id: 'role-db-1' })
      .mockResolvedValueOnce({ id: 'role-db-2' });
    prisma.group.create
      .mockResolvedValueOnce({ id: 'group-db-1' })
      .mockResolvedValueOnce({ id: 'group-db-2' });
    prisma.identityProvider.create.mockResolvedValue({});
    prisma.clientDefaultScope.create.mockResolvedValue({});
    prisma.clientOptionalScope.create.mockResolvedValue({});
    prisma.user.create.mockResolvedValue({ id: 'user-db-1' });
    prisma.userRole.create.mockResolvedValue({});
    prisma.userGroup.create.mockResolvedValue({});
  });

  describe('importRealm', () => {
    it('should throw if payload is missing version', async () => {
      await expect(
        service.importRealm({ realm: { name: 'test' } }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw if payload is missing realm', async () => {
      await expect(service.importRealm({ version: 1 })).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw if realm name is missing', async () => {
      await expect(
        service.importRealm({ version: 1, realm: {} }),
      ).rejects.toThrow('realm name is required');
    });

    it('should throw ConflictException if realm exists without overwrite', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        id: 'existing',
        name: 'imported-realm',
      });

      await expect(service.importRealm(validPayload)).rejects.toThrow(
        ConflictException,
      );
    });

    it('refuses to replace the master realm, even with overwrite', async () => {
      prisma.realm.findUnique.mockResolvedValue({ id: 'm', name: 'master' });
      const payload = {
        ...validPayload,
        realm: { ...(validPayload['realm'] as object), name: 'master' },
      };

      await expect(
        service.importRealm(payload, { overwrite: true }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.realm.delete).not.toHaveBeenCalled();
    });

    it('should delete existing realm when overwrite is true', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        id: 'existing',
        name: 'imported-realm',
      });
      prisma.realm.delete.mockResolvedValue({});

      await service.importRealm(validPayload, { overwrite: true });

      expect(prisma.realm.delete).toHaveBeenCalledWith({
        where: { id: 'existing' },
      });
      expect(prisma.realm.create).toHaveBeenCalled();
      // Inside the transaction, so a failed import keeps the old realm.
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(cache.invalidateRealmCache).toHaveBeenCalledWith(
        'existing',
        'imported-realm',
      );
    });

    it('keeps the realm-admin assignments of a replaced realm', async () => {
      let deleted = false;
      prisma.realm.findUnique.mockImplementation(() =>
        Promise.resolve(
          deleted
            ? { id: 'replacement', name: 'imported-realm' }
            : { id: 'existing', name: 'imported-realm' },
        ),
      );
      prisma.realm.delete.mockImplementation(() => {
        deleted = true;
        return Promise.resolve({});
      });
      prisma.adminRealmAssignment.findMany.mockResolvedValue([
        { userId: 'admin-1', createdBy: 'api-key:admin' },
      ]);

      await service.importRealm(validPayload, { overwrite: true });

      expect(prisma.adminRealmAssignment.findMany).toHaveBeenCalledWith({
        where: { realmId: 'existing' },
        select: { userId: true, createdBy: true },
      });
      expect(prisma.adminRealmAssignment.createMany).toHaveBeenCalledWith({
        data: [
          {
            userId: 'admin-1',
            realmId: 'replacement',
            createdBy: 'api-key:admin',
          },
        ],
        skipDuplicates: true,
      });
    });

    it('creates nothing outside the transaction', async () => {
      await service.importRealm(validPayload);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      const [, txOptions] = prisma.$transaction.mock.calls[0];
      expect(txOptions.timeout).toBeGreaterThan(5000);
    });

    it('rejects a version it does not know', async () => {
      await expect(
        service.importRealm({ ...validPayload, version: 3 }),
      ).rejects.toThrow('Unsupported export version');
    });

    it("accepts version 1 written as '1.0'", async () => {
      const result = await service.importRealm({
        ...validPayload,
        version: '1.0',
      });
      expect(result.realmName).toBe('imported-realm');
    });

    it('rejects a section that is not an array', async () => {
      await expect(
        service.importRealm({ ...validPayload, clients: { a: 1 } }),
      ).rejects.toThrow('clients: must be an array');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('should create realm with signing key', async () => {
      await service.importRealm(validPayload);

      expect(jwkService.generateRsaKeyPair).toHaveBeenCalled();
      expect(prisma.realm.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'imported-realm',
            signingKeys: expect.objectContaining({
              create: expect.objectContaining({ kid: 'kid-1' }),
            }),
          }),
        }),
      );
    });

    it('turns brute-force protection on when the file does not set it', async () => {
      await service.importRealm(validPayload);

      expect(prisma.realm.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            bruteForceEnabled: true,
            maxLoginFailures: 10,
            lockoutDuration: 300,
            failureResetTime: 900,
            permanentLockoutAfter: 0,
          }),
        }),
      );
    });

    it('keeps brute-force protection off when the file says so', async () => {
      await service.importRealm({
        ...validPayload,
        realm: { ...validPayload.realm, bruteForceEnabled: false },
      });

      expect(prisma.realm.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ bruteForceEnabled: false }),
        }),
      );
    });

    it('carries the remember-me settings, with the defaults when absent', async () => {
      await service.importRealm({
        ...validPayload,
        realm: {
          ...validPayload.realm,
          ssoSessionMaxLifespanRememberMe: 0,
          ssoSessionIdleTimeoutRememberMe: 86400,
        },
      });
      expect(prisma.realm.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ssoSessionMaxLifespanRememberMe: 0,
            ssoSessionIdleTimeoutRememberMe: 86400,
          }),
        }),
      );
    });

    it('gives remember-me its defaults when the file does not set it', async () => {
      await service.importRealm(validPayload);
      expect(prisma.realm.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ssoSessionMaxLifespanRememberMe: 2592000,
            ssoSessionIdleTimeoutRememberMe: 0,
          }),
        }),
      );
    });

    it('should import client scopes with protocol mappers', async () => {
      await service.importRealm(validPayload);

      expect(prisma.clientScope.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            realmId: 'new-realm-id',
            name: 'openid',
          }),
        }),
      );
      expect(prisma.protocolMapper.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'sub',
            mapperType: 'oidc-usermodel-attribute-mapper',
          }),
        }),
      );
    });

    it('should seed default scopes if no scopes provided', async () => {
      const payloadNoScopes = { ...validPayload, clientScopes: [] };

      await service.importRealm(payloadNoScopes);

      expect(seededScopeNames()).toEqual(
        expect.arrayContaining(['openid', 'profile', 'email']),
      );
    });

    it('should not seed default scopes if scopes are provided', async () => {
      await service.importRealm(validPayload);

      expect(seededScopeNames()).toEqual([]);
    });

    it('should import clients', async () => {
      await service.importRealm(validPayload);

      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            realmId: 'new-realm-id',
            clientId: 'app-1',
          }),
        }),
      );
    });

    it('keeps an exported client secret hash, so the secret keeps working', async () => {
      const crypto = new CryptoService();
      const hash = await crypto.hashSecret(crypto.generateSecret());
      await service.importRealm({
        ...validPayload,
        clients: [{ ...validPayload.clients[0], clientSecret: hash }],
      });

      expect(prisma.client.create.mock.calls[0][0].data.clientSecret).toBe(
        hash,
      );
    });

    it('hashes a plaintext client secret written into the payload by hand', async () => {
      await service.importRealm({
        ...validPayload,
        clients: [{ ...validPayload.clients[0], clientSecret: 'hand-written' }],
      });

      const stored = prisma.client.create.mock.calls[0][0].data.clientSecret;
      expect(stored).not.toBe('hand-written');
      expect(
        await new CryptoService().verifySecret(stored, 'hand-written'),
      ).toEqual({ valid: true });
    });

    it('should import roles including client roles', async () => {
      await service.importRealm(validPayload);

      expect(prisma.role.create).toHaveBeenCalledTimes(2);
    });

    it('should import groups with parent-child relationships', async () => {
      await service.importRealm(validPayload);

      // First pass: groups without parents (no parentId field)
      expect(prisma.group.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: 'devs' }),
        }),
      );
      // Second pass: groups with parents
      expect(prisma.group.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'backend',
            parentId: 'group-db-1',
          }),
        }),
      );
    });

    it('should import identity providers', async () => {
      await service.importRealm(validPayload);

      expect(prisma.identityProvider.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            realmId: 'new-realm-id',
            alias: 'google',
          }),
        }),
      );
    });

    it('should create client scope assignments', async () => {
      await service.importRealm(validPayload);

      expect(prisma.clientDefaultScope.create).toHaveBeenCalled();
    });

    it('should import users with roles and groups', async () => {
      await service.importRealm(validPayload);

      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            realmId: 'new-realm-id',
            username: 'testuser',
          }),
        }),
      );
      expect(prisma.userRole.create).toHaveBeenCalled();
      expect(prisma.userGroup.create).toHaveBeenCalled();
    });

    it('should return import summary', async () => {
      const result = await service.importRealm(validPayload);

      expect(result).toEqual({
        realmName: 'imported-realm',
        clientsImported: 1,
        rolesImported: 2,
        groupsImported: 2,
        scopesImported: 1,
        idpsImported: 1,
        usersImported: 1,
      });
    });

    it('should handle payload with no optional entities', async () => {
      const minimalPayload = {
        version: 1,
        realm: { name: 'minimal' },
      };
      prisma.realm.create.mockResolvedValue({ id: 'min-id', name: 'minimal' });

      const result = await service.importRealm(minimalPayload);

      expect(result.clientsImported).toBe(0);
      expect(result.rolesImported).toBe(0);
      expect(result.groupsImported).toBe(0);
      expect(result.usersImported).toBe(0);
      expect(seededScopeNames()).toContain('openid');
    });
  });

  describe('identity provider types', () => {
    const idpsOf = (types: Array<string | undefined>) =>
      types.map((providerType, i) => ({
        alias: `idp-${i}`,
        ...(providerType === undefined ? {} : { providerType }),
        clientId: 'c',
        clientSecret: 's',
        authorizationUrl: 'https://idp.example/auth',
        tokenUrl: 'https://idp.example/token',
      }));

    it('version 1: stores supported types lower-case and skips incomplete SAML and unknown types with a warning', async () => {
      const result = await service.importRealm({
        version: 1,
        realm: { name: 'imported-realm' },
        identityProviders: idpsOf([
          'OIDC',
          'oauth2',
          undefined,
          'saml',
          'ldap',
        ]),
      });

      const stored = prisma.identityProvider.create.mock.calls.map(
        (c) => c[0].data,
      );
      expect(stored.map((d) => [d.alias, d.providerType])).toEqual([
        ['idp-0', 'oidc'],
        ['idp-1', 'oauth2'],
        ['idp-2', 'oidc'],
      ]);
      expect(result.idpsImported).toBe(3);
      const warnings = (result as { warnings?: string[] }).warnings ?? [];
      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toMatch(
        /^identity provider 'idp-3': not imported, its SAML settings are incomplete or unusable \(samlConfig must be an object\)/,
      );
      expect(warnings[1]).toMatch(
        /^identity provider 'idp-4': not imported, provider type 'ldap' is not supported \(supported: oidc, oauth2, saml\)/,
      );
    });

    it('version 1: stores a SAML provider with a usable samlConfig, normalized', async () => {
      const cert = (await makeFakeIdp()).certificatePem;
      const result = await service.importRealm({
        version: 1,
        realm: { name: 'imported-realm' },
        identityProviders: [
          {
            alias: 'okta',
            providerType: 'saml',
            samlConfig: {
              entityId: 'https://idp.example/saml',
              ssoUrl: 'https://idp.example/sso',
              signingCertificates: [cert],
            },
          },
        ],
      });
      const stored = prisma.identityProvider.create.mock.calls.map(
        (c) => c[0].data,
      );
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        alias: 'okta',
        providerType: 'saml',
        clientId: '',
        authorizationUrl: '',
        samlConfig: expect.objectContaining({
          entityId: 'https://idp.example/saml',
          wantAssertionsSigned: true,
        }),
      });
      expect(result.idpsImported).toBe(1);
    });

    it('version 2: never stores an incomplete SAML or unknown identity provider', async () => {
      // Version 2 writes through more model methods than the shared mock
      // has; give every missing one a harmless default.
      const autoMock = (target: Record<string, any>) =>
        new Proxy(target, {
          get: (obj, method: string) =>
            (obj[method] ??= jest
              .fn()
              .mockResolvedValue({ id: `${method}-id`, count: 0 })),
        });
      const tx = new Proxy(prisma as unknown as Record<string, any>, {
        get: (obj, model: string) =>
          typeof obj[model] === 'function'
            ? obj[model]
            : autoMock((obj[model] ??= {})),
      });
      prisma.$transaction.mockImplementation((fn: (t: unknown) => unknown) =>
        fn(tx),
      );
      const result = (await service.importRealm({
        version: 2,
        realm: { name: 'imported-realm' },
        identityProviders: idpsOf(['oidc', 'SAML', 'kerberos']),
      })) as { idpsImported: number; warnings: string[] };

      const data = (prisma.identityProvider as any).createMany.mock.calls[0][0]
        .data;
      expect(data.map((d: any) => [d.alias, d.providerType])).toEqual([
        ['idp-0', 'oidc'],
      ]);
      expect(result.idpsImported).toBe(1);
      expect(result.warnings).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /^identity provider 'idp-1': not imported, its SAML settings are incomplete or unusable/,
          ),
          expect.stringMatching(
            /^identity provider 'idp-2': not imported, provider type 'kerberos' is not supported/,
          ),
        ]),
      );
    });
  });

  describe('composite roles', () => {
    it('version 2: creates the roles each composite role contains', async () => {
      const autoMock = (target: Record<string, any>) =>
        new Proxy(target, {
          get: (obj, method: string) =>
            (obj[method] ??= jest
              .fn()
              .mockResolvedValue({ id: `${method}-id`, count: 0 })),
        });
      const tx = new Proxy(prisma as unknown as Record<string, any>, {
        get: (obj, model: string) =>
          typeof obj[model] === 'function'
            ? obj[model]
            : autoMock((obj[model] ??= {})),
      });
      prisma.$transaction.mockImplementation((fn: (t: unknown) => unknown) =>
        fn(tx),
      );
      prisma.role.create.mockReset();
      prisma.role.create.mockImplementation(({ data }: any) =>
        Promise.resolve({ id: `db-${data.name}` }),
      );

      await service.importRealm({
        version: 2,
        realm: { name: 'imported-realm' },
        clients: [{ clientId: 'web', redirectUris: [], webOrigins: [] }],
        roles: [
          {
            name: 'admin',
            clientId: null,
            composites: [
              { name: 'viewer', clientId: null },
              { name: 'read', clientId: 'web' },
            ],
          },
          { name: 'viewer', clientId: null, composites: [] },
          { name: 'read', clientId: 'web' },
        ],
      });

      expect(prisma.roleComposite.createMany).toHaveBeenCalledWith({
        data: [
          { parentRoleId: 'db-admin', childRoleId: 'db-viewer' },
          { parentRoleId: 'db-admin', childRoleId: 'db-read' },
        ],
      });
    });

    it('version 2: refuses a file whose composite roles form a cycle', async () => {
      await expect(
        service.importRealm({
          version: 2,
          realm: { name: 'imported-realm' },
          roles: [
            {
              name: 'a',
              clientId: null,
              composites: [{ name: 'b', clientId: null }],
            },
            {
              name: 'b',
              clientId: null,
              composites: [{ name: 'a', clientId: null }],
            },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.roleComposite.createMany).not.toHaveBeenCalled();
    });
  });

  describe('identity provider mappers', () => {
    it('version 2: imports the mappers whose target exists, and names the others', async () => {
      const autoMock = (target: Record<string, any>) =>
        new Proxy(target, {
          get: (obj, method: string) =>
            (obj[method] ??= jest
              .fn()
              .mockResolvedValue({ id: `${method}-id`, count: 0 })),
        });
      const tx = new Proxy(prisma as unknown as Record<string, any>, {
        get: (obj, model: string) =>
          typeof obj[model] === 'function'
            ? obj[model]
            : autoMock((obj[model] ??= {})),
      });
      prisma.$transaction.mockImplementation((fn: (t: unknown) => unknown) =>
        fn(tx),
      );
      prisma.identityProvider.findMany.mockResolvedValue([
        { id: 'idp-db-1', alias: 'entra' },
      ]);
      prisma.role.findFirst.mockImplementation(async ({ where }: any) =>
        where.name === 'developer' ? { id: 'r-1', name: 'developer' } : null,
      );
      (tx['group'] as any).findFirst = jest.fn(async ({ where }: any) =>
        where.name === 'devs' ? { id: 'g-1' } : null,
      );

      const result = (await service.importRealm({
        version: 2,
        realm: { name: 'imported-realm' },
        roles: [{ name: 'developer', clientId: null }],
        groups: [{ name: 'devs', parentName: null, roles: [] }],
        identityProviders: [
          {
            alias: 'entra',
            providerType: 'oidc',
            clientId: 'c',
            clientSecret: 's',
            authorizationUrl: 'https://login.example/auth',
            tokenUrl: 'https://login.example/token',
            mappers: [
              {
                name: 'eng',
                mapperType: 'role',
                claim: 'groups',
                claimValue: 'eng',
                target: 'developer',
              },
              {
                name: 'devs',
                mapperType: 'group',
                syncMode: 'IMPORT',
                target: 'devs',
              },
              { name: 'gone', mapperType: 'role', target: 'missing' },
            ],
          },
        ],
      })) as { warnings: string[] };

      expect(prisma.identityProviderMapper.createMany).toHaveBeenCalledWith({
        data: [
          {
            name: 'eng',
            mapperType: 'role',
            syncMode: 'FORCE',
            claim: 'groups',
            claimValue: 'eng',
            claimValueRegex: false,
            target: 'developer',
            targetClientId: null,
            identityProviderId: 'idp-db-1',
          },
          {
            name: 'devs',
            mapperType: 'group',
            syncMode: 'IMPORT',
            claim: null,
            claimValue: null,
            target: 'devs',
            claimValueRegex: false,
            targetClientId: null,
            identityProviderId: 'idp-db-1',
          },
        ],
      });
      expect(result.warnings).toContain(
        "identity provider 'entra': mapper 'gone' not imported, realm role 'missing' not found",
      );
    });
  });

  function mockV2Transaction() {
    const autoMock = (target: Record<string, any>) =>
      new Proxy(target, {
        get: (obj, method: string) =>
          (obj[method] ??= jest
            .fn()
            .mockResolvedValue({ id: `${method}-id`, count: 0 })),
      });
    const tx = new Proxy(prisma as unknown as Record<string, any>, {
      get: (obj, model: string) =>
        typeof obj[model] === 'function'
          ? obj[model]
          : autoMock((obj[model] ??= {})),
    });
    prisma.$transaction.mockImplementation((fn: (t: unknown) => unknown) =>
      fn(tx),
    );
  }

  describe('the password grant, removed in 1.0', () => {
    it('version 1: drops it from an imported client', async () => {
      await service.importRealm({
        ...validPayload,
        clients: [
          {
            ...validPayload.clients[0],
            grantTypes: ['authorization_code', 'password', 'refresh_token'],
          },
        ],
      });

      expect(prisma.client.create.mock.calls[0][0].data.grantTypes).toEqual([
        'authorization_code',
        'refresh_token',
      ]);
    });

    it('version 2: drops it from an imported client and says so', async () => {
      mockV2Transaction();

      const result = (await service.importRealm({
        version: 2,
        realm: { name: 'imported-realm' },
        clients: [
          {
            clientId: 'web',
            redirectUris: [],
            webOrigins: [],
            grantTypes: ['password', 'authorization_code'],
          },
        ],
      })) as { warnings: string[] };

      expect(prisma.client.create.mock.calls[0][0].data.grantTypes).toEqual([
        'authorization_code',
      ]);
      expect(result.warnings).toContainEqual(
        expect.stringContaining('clients[0].grantTypes: password not imported'),
      );
    });
  });

  describe('client scope names', () => {
    it('version 2: restores a resource server with links to the imported scopes', async () => {
      mockV2Transaction();
      await service.importRealm({
        version: 2,
        realm: { name: 'imported-realm' },
        clientScopes: [{ name: 'orders:read', protocolMappers: [] }],
        clients: [
          {
            clientId: 'orders-api',
            redirectUris: [],
            webOrigins: [],
            resourceIdentifier: 'https://api.example.com',
            requireApiScope: true,
            apiScopes: ['orders:read'],
          },
        ],
      });
      expect(prisma.client.create.mock.calls[0][0].data.requireApiScope).toBe(
        true,
      );
      expect(prisma.clientApiScope.createMany).toHaveBeenCalledWith({
        data: [{ clientId: 'client-db-1', clientScopeId: 'scope-db-1' }],
      });
    });

    it('version 1: skips a scope whose name the admin API would refuse, and its assignments, with a warning', async () => {
      prisma.clientScope.create.mockImplementation(
        async (args: { data: { name: string } }) => ({
          id: `scope-${args.data.name}`,
        }),
      );

      const result = (await service.importRealm({
        ...validPayload,
        clientScopes: [
          ...validPayload.clientScopes,
          { name: '<script>x</script>', protocol: 'openid-connect' },
        ],
        clientScopeAssignments: [
          {
            clientId: 'app-1',
            defaultScopes: ['openid', '<script>x</script>'],
            optionalScopes: [],
          },
        ],
      })) as { scopesImported: number; warnings?: string[] };

      const created = prisma.clientScope.create.mock.calls.map(
        (c: any[]) => c[0].data.name,
      );
      expect(created).toEqual(['openid']);
      expect(result.scopesImported).toBe(1);
      expect(prisma.clientDefaultScope.create).toHaveBeenCalledTimes(1);
      expect(result.warnings).toEqual([
        'clientScopes[1]: not imported, its name may contain only letters, digits and : . _ - / * (1 to 255 characters)',
      ]);
    });
  });
});
