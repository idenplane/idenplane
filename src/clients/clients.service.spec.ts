import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ClientsService } from './clients.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import { Prisma, type Realm } from '@prisma/client';

function createMockCacheService() {
  return {
    getCachedClientConfig: jest.fn().mockResolvedValue(null),
    cacheClientConfig: jest.fn().mockResolvedValue(undefined),
    invalidateClientCache: jest.fn().mockResolvedValue(undefined),
    getCachedRealmConfig: jest.fn().mockResolvedValue(null),
    cacheRealmConfig: jest.fn().mockResolvedValue(undefined),
    invalidateRealmCache: jest.fn().mockResolvedValue(undefined),
    getCachedRealmByName: jest.fn().mockResolvedValue(null),
    cacheRealmByName: jest.fn().mockResolvedValue(undefined),
    getCachedJWKS: jest.fn().mockResolvedValue(null),
    cacheJWKS: jest.fn().mockResolvedValue(undefined),
    cacheCorsOrigins: jest.fn().mockResolvedValue(undefined),
    getCachedCorsOrigins: jest.fn().mockResolvedValue(null),
    invalidateCorsOrigins: jest.fn().mockResolvedValue(undefined),
  };
}

function createMockCorsOriginService() {
  return {
    invalidateLocalCache: jest.fn(),
  };
}

describe('ClientsService', () => {
  let service: ClientsService;
  let prisma: MockPrismaService;
  let cryptoService: {
    generateSecret: jest.Mock;
    hashSecret: jest.Mock;
    verifyPassword: jest.Mock;
    sha256: jest.Mock;
  };
  let scopeSeedService: {
    getDefaultScopeNames: jest.Mock;
    getOptionalScopeNames: jest.Mock;
    seedDefaultScopes: jest.Mock;
  };
  let cacheService: ReturnType<typeof createMockCacheService>;
  let corsOriginService: ReturnType<typeof createMockCorsOriginService>;

  const mockRealm: Realm = {
    id: 'realm-1',
    name: 'test-realm',
    displayName: 'Test Realm',
    enabled: true,
    accessTokenLifespan: 300,
    refreshTokenLifespan: 1800,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as Realm;

  const mockClient = {
    id: 'client-uuid-1',
    realmId: 'realm-1',
    clientId: 'my-app',
    clientType: 'CONFIDENTIAL',
    name: 'My App',
    apiScopes: [],
    requireApiScope: false,
    description: null,
    enabled: true,
    redirectUris: ['https://example.com/callback'],
    webOrigins: [],
    grantTypes: ['authorization_code'],
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    cryptoService = {
      generateSecret: jest.fn(),
      hashSecret: jest.fn(),
      verifyPassword: jest.fn(),
      sha256: jest.fn(),
    };
    scopeSeedService = {
      getDefaultScopeNames: jest
        .fn()
        .mockReturnValue(['openid', 'profile', 'email', 'roles']),
      getOptionalScopeNames: jest
        .fn()
        .mockReturnValue(['web-origins', 'offline_access', 'groups']),
      seedDefaultScopes: jest.fn().mockResolvedValue(undefined),
    };
    cacheService = createMockCacheService();
    corsOriginService = createMockCorsOriginService();
    prisma.clientScope.findFirst.mockResolvedValue(null);
    prisma.clientScope.findMany.mockResolvedValue([
      { id: 'scope-1', name: 'openid', realmId: 'realm-1' },
      { id: 'scope-2', name: 'profile', realmId: 'realm-1' },
      { id: 'scope-3', name: 'email', realmId: 'realm-1' },
      { id: 'scope-4', name: 'roles', realmId: 'realm-1' },
      { id: 'scope-5', name: 'web-origins', realmId: 'realm-1' },
      { id: 'scope-6', name: 'offline_access', realmId: 'realm-1' },
    ]);
    (prisma.clientDefaultScope as any).createMany = jest
      .fn()
      .mockResolvedValue({ count: 4 });
    (prisma.clientOptionalScope as any).createMany = jest
      .fn()
      .mockResolvedValue({ count: 2 });
    prisma.user.create.mockResolvedValue({ id: 'sa-user-1' });
    prisma.clientDefaultScope.create.mockResolvedValue({});
    prisma.clientOptionalScope.create.mockResolvedValue({});
    service = new ClientsService(
      prisma as any,
      cryptoService as any,
      scopeSeedService as any,
      cacheService as any,
      corsOriginService as any,
    );
  });

  describe('create', () => {
    it.each([true, false])(
      'assigns only the built-in groups scope as optional (builtIn %s)',
      async (builtIn) => {
        prisma.client.findUnique.mockResolvedValue(null);
        prisma.client.create.mockResolvedValue(mockClient);
        prisma.clientScope.findMany.mockResolvedValue([
          { id: 'group-scope', name: 'groups', builtIn },
        ]);

        await service.create(mockRealm, {
          clientId: mockClient.clientId,
          clientType: 'PUBLIC',
        });

        expect(prisma.clientDefaultScope.createMany).not.toHaveBeenCalled();
        if (builtIn) {
          expect(prisma.clientOptionalScope.createMany).toHaveBeenCalledWith({
            data: [{ clientId: mockClient.id, clientScopeId: 'group-scope' }],
          });
        } else {
          expect(prisma.clientOptionalScope.createMany).not.toHaveBeenCalled();
        }
      },
    );

    it('takes a token signing algorithm the realm has a key of, and refuses one it has not', async () => {
      prisma.client.findUnique.mockResolvedValue(null);
      prisma.client.create.mockResolvedValue(mockClient);
      (prisma.realmSigningKey as any).count = jest
        .fn()
        .mockImplementation(async ({ where }: any) =>
          where.algorithm === 'ES256' ? 1 : 0,
        );
      await expect(
        service.create(mockRealm, {
          clientId: 'ed',
          idTokenSignedResponseAlg: 'EdDSA',
        }),
      ).rejects.toThrow(/no active EdDSA signing key/);
      expect(prisma.client.create).not.toHaveBeenCalled();

      await service.create(mockRealm, {
        clientId: 'ec',
        idTokenSignedResponseAlg: 'ES256',
        accessTokenSignedResponseAlg: 'RS256',
      });
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            idTokenSignedResponseAlg: 'ES256',
            accessTokenSignedResponseAlg: 'RS256',
          }),
        }),
      );
    });

    it('refuses a wildcard redirect URI unless the client opts in', async () => {
      prisma.client.findUnique.mockResolvedValue(null);
      prisma.client.create.mockResolvedValue(mockClient);
      await expect(
        service.create(mockRealm, {
          clientId: 'wild',
          clientType: 'PUBLIC',
          redirectUris: ['https://example.com/*'],
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.create(mockRealm, {
          clientId: 'frag',
          clientType: 'PUBLIC',
          redirectUris: ['https://example.com/cb#x'],
        }),
      ).rejects.toThrow(/fragment/);
      expect(prisma.client.create).not.toHaveBeenCalled();

      await service.create(mockRealm, {
        clientId: 'wild',
        clientType: 'PUBLIC',
        redirectUris: ['https://example.com/*'],
        allowInsecureWildcardRedirectUris: true,
      });
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            allowInsecureWildcardRedirectUris: true,
          }),
        }),
      );
    });

    it('should create a confidential client with a generated secret', async () => {
      prisma.client.findUnique.mockResolvedValue(null);
      cryptoService.generateSecret.mockReturnValue('raw-secret-hex');
      cryptoService.hashSecret.mockResolvedValue('hashed-secret');
      prisma.client.create.mockResolvedValue(mockClient);

      const result = await service.create(mockRealm, {
        clientId: 'my-app',
        name: 'My App',
        clientType: 'CONFIDENTIAL',
      });

      expect(result.clientSecret).toBe('raw-secret-hex');
      expect(result.secretDisplayedOnce).toBe(true);
      expect(result.secretWarning).toBeDefined();
      expect(cryptoService.generateSecret).toHaveBeenCalled();
      expect(cryptoService.hashSecret).toHaveBeenCalledWith('raw-secret-hex');
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            realmId: 'realm-1',
            clientId: 'my-app',
            clientSecret: 'hashed-secret',
            clientType: 'CONFIDENTIAL',
          }),
        }),
      );
    });

    it('should create a public client without a secret', async () => {
      prisma.client.findUnique.mockResolvedValue(null);
      const publicClient = { ...mockClient, clientType: 'PUBLIC' };
      prisma.client.create.mockResolvedValue(publicClient);

      const result = await service.create(mockRealm, {
        clientId: 'public-app',
        name: 'Public App',
        clientType: 'PUBLIC',
      });

      expect(result.clientSecret).toBeUndefined();
      expect(cryptoService.generateSecret).not.toHaveBeenCalled();
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientSecret: undefined,
            clientType: 'PUBLIC',
          }),
        }),
      );
    });

    it('should default to CONFIDENTIAL when clientType is not specified', async () => {
      prisma.client.findUnique.mockResolvedValue(null);
      cryptoService.generateSecret.mockReturnValue('secret');
      cryptoService.hashSecret.mockResolvedValue('hashed');
      prisma.client.create.mockResolvedValue(mockClient);

      await service.create(mockRealm, {
        clientId: 'my-app',
        name: 'My App',
      });

      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientType: 'CONFIDENTIAL',
          }),
        }),
      );
    });

    it('should throw ConflictException when clientId already exists', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);

      await expect(
        service.create(mockRealm, { clientId: 'my-app', name: 'Dup' }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('findAll', () => {
    it('should return all clients in the realm', async () => {
      const clients = [mockClient];
      prisma.client.findMany.mockResolvedValue(clients);

      const result = await service.findAll(mockRealm);

      expect(result).toEqual(clients);
      expect(prisma.client.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        select: expect.any(Object),
        orderBy: { createdAt: 'asc' },
      });
    });

    it('should return an empty array when no clients exist', async () => {
      prisma.client.findMany.mockResolvedValue([]);

      const result = await service.findAll(mockRealm);

      expect(result).toEqual([]);
    });
  });

  describe('findByClientId', () => {
    it('should return the client when found', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);

      const result = await service.findByClientId(mockRealm, 'my-app');

      expect(result).toEqual(mockClient);
      expect(prisma.client.findUnique).toHaveBeenCalledWith({
        where: {
          realmId_clientId: { realmId: 'realm-1', clientId: 'my-app' },
        },
        select: expect.any(Object),
      });
    });

    it('should NOT include clientSecret in the select projection (secret never exposed via GET)', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);

      await service.findByClientId(mockRealm, 'my-app');

      const callArgs = prisma.client.findUnique.mock.calls[0][0] as {
        select: Record<string, unknown>;
      };
      expect(callArgs.select).not.toHaveProperty('clientSecret');
    });

    it('should throw NotFoundException when client does not exist', async () => {
      prisma.client.findUnique.mockResolvedValue(null);

      await expect(
        service.findByClientId(mockRealm, 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('a client stored with the password grant (removed in 1.0)', () => {
    const legacy = {
      ...mockClient,
      grantTypes: ['authorization_code', 'password', 'refresh_token'],
    };

    it('findAll leaves the password grant out', async () => {
      prisma.client.findMany.mockResolvedValue([legacy]);

      const [client] = await service.findAll(mockRealm);

      expect(client.grantTypes).toEqual([
        'authorization_code',
        'refresh_token',
      ]);
    });

    it('findByClientId leaves it out, read from the database or the cache', async () => {
      prisma.client.findUnique.mockResolvedValue(legacy);
      expect(
        (await service.findByClientId(mockRealm, 'my-app')).grantTypes,
      ).toEqual(['authorization_code', 'refresh_token']);

      cacheService.getCachedClientConfig.mockResolvedValue(legacy);
      expect(
        (await service.findByClientId(mockRealm, 'my-app')).grantTypes,
      ).toEqual(['authorization_code', 'refresh_token']);
    });

    it('drops it from the row on the next save, even one that does not touch grantTypes', async () => {
      prisma.client.findUnique.mockResolvedValue(legacy);
      prisma.client.update.mockResolvedValue({ ...legacy, name: 'Renamed' });

      const result = await service.update(mockRealm, 'my-app', {
        name: 'Renamed',
      });

      expect(prisma.client.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            grantTypes: ['authorization_code', 'refresh_token'],
          }),
        }),
      );
      expect(result.grantTypes).toEqual([
        'authorization_code',
        'refresh_token',
      ]);
    });

    it('a save that sets grantTypes writes them as given', async () => {
      prisma.client.findUnique.mockResolvedValue(legacy);
      prisma.client.update.mockResolvedValue(legacy);

      await service.update(mockRealm, 'my-app', {
        grantTypes: ['client_credentials'],
      });

      expect(prisma.client.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ grantTypes: ['client_credentials'] }),
        }),
      );
    });
  });

  describe('token endpoint authentication', () => {
    it('creates a tls_client_auth client without a secret', async () => {
      prisma.client.findUnique.mockResolvedValue(null);
      prisma.client.create.mockResolvedValue(mockClient);
      const result = await service.create(mockRealm, {
        clientId: 'device',
        tokenEndpointAuthMethod: 'tls_client_auth',
        tlsClientAuthSubjectDn: 'CN=device,O=Example',
      });
      expect(cryptoService.generateSecret).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('clientSecret');
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientSecret: undefined,
            tokenEndpointAuthMethod: 'tls_client_auth',
            tlsClientAuthSubjectDn: 'CN=device,O=Example',
          }),
        }),
      );
    });

    it('refuses tls_client_auth without a rule, and a PUBLIC certificate client', async () => {
      prisma.client.findUnique.mockResolvedValue(null);
      await expect(
        service.create(mockRealm, {
          clientId: 'device',
          tokenEndpointAuthMethod: 'tls_client_auth',
        }),
      ).rejects.toThrow(/exactly one/);
      await expect(
        service.create(mockRealm, {
          clientId: 'device',
          clientType: 'PUBLIC',
          tokenEndpointAuthMethod: 'self_signed_tls_client_auth',
        }),
      ).rejects.toThrow(/CONFIDENTIAL/);
      expect(prisma.client.create).not.toHaveBeenCalled();
    });

    it('validates an update against the stored row merged with the change', async () => {
      prisma.client.findUnique.mockImplementation(async (args: any) =>
        args.select?.tokenEndpointAuthMethod && !args.select?.grantTypes
          ? {
              clientType: 'CONFIDENTIAL',
              tokenEndpointAuthMethod: 'tls_client_auth',
              tlsClientAuthSubjectDn: 'CN=a',
              tlsClientAuthSanDns: null,
              tlsClientAuthSanUri: null,
              tlsClientAuthSanIp: null,
              tlsClientAuthSanEmail: null,
            }
          : mockClient,
      );
      prisma.client.update.mockResolvedValue(mockClient);

      // A second rule on top of the stored one.
      await expect(
        service.update(mockRealm, 'my-app', {
          tlsClientAuthSanDns: 'a.example',
        }),
      ).rejects.toThrow(/exactly one/);
      // Replacing the rule, clearing the old one with null.
      await service.update(mockRealm, 'my-app', {
        tlsClientAuthSubjectDn: null,
        tlsClientAuthSanDns: 'a.example',
      });
      expect(prisma.client.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            tlsClientAuthSubjectDn: null,
            tlsClientAuthSanDns: 'a.example',
          }),
        }),
      );
      // Switching to a secret method while the stored rule remains.
      await expect(
        service.update(mockRealm, 'my-app', {
          tokenEndpointAuthMethod: 'client_secret_basic',
        }),
      ).rejects.toThrow(/only to tls_client_auth/);
      // Switching to PUBLIC while the stored method needs CONFIDENTIAL.
      await expect(
        service.update(mockRealm, 'my-app', { clientType: 'PUBLIC' }),
      ).rejects.toThrow(/CONFIDENTIAL/);
    });

    it('creates a private_key_jwt client with a jwks_uri and no secret', async () => {
      prisma.client.findUnique.mockResolvedValue(null);
      prisma.client.create.mockResolvedValue(mockClient);
      const result = await service.create(mockRealm, {
        clientId: 'signer',
        tokenEndpointAuthMethod: 'private_key_jwt',
        jwksUri: 'https://signer.example.com/jwks',
      });
      expect(cryptoService.generateSecret).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('clientSecret');
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientSecret: undefined,
            tokenEndpointAuthMethod: 'private_key_jwt',
            jwksUri: 'https://signer.example.com/jwks',
          }),
        }),
      );
    });

    it('refuses private_key_jwt without keys', async () => {
      prisma.client.findUnique.mockResolvedValue(null);
      await expect(
        service.create(mockRealm, {
          clientId: 'signer',
          tokenEndpointAuthMethod: 'private_key_jwt',
        }),
      ).rejects.toThrow(/exactly one of jwks and jwksUri/);
      expect(prisma.client.create).not.toHaveBeenCalled();
    });

    it('switches from an inline key set to a jwks_uri, clearing the Json column', async () => {
      prisma.client.findUnique.mockImplementation(async (args: any) =>
        args.select?.tokenEndpointAuthMethod && !args.select?.grantTypes
          ? {
              clientType: 'CONFIDENTIAL',
              tokenEndpointAuthMethod: 'private_key_jwt',
              tlsClientAuthSubjectDn: null,
              tlsClientAuthSanDns: null,
              tlsClientAuthSanUri: null,
              tlsClientAuthSanIp: null,
              tlsClientAuthSanEmail: null,
              jwks: { keys: [] },
              jwksUri: null,
            }
          : mockClient,
      );
      prisma.client.update.mockResolvedValue(mockClient);
      // Adding a URL while the stored key set remains: both set.
      await expect(
        service.update(mockRealm, 'my-app', {
          jwksUri: 'https://signer.example.com/jwks',
        }),
      ).rejects.toThrow(/2 set/);
      await service.update(mockRealm, 'my-app', {
        jwks: null,
        jwksUri: 'https://signer.example.com/jwks',
      });
      expect(prisma.client.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            jwks: Prisma.DbNull,
            jwksUri: 'https://signer.example.com/jwks',
          }),
        }),
      );
    });
  });

  describe('tokenExchangeAudiences', () => {
    it('stores the audiences once each when they are clients of the realm', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.client.findMany.mockResolvedValue([
        { clientId: 'orders-api' },
        { clientId: 'billing-api' },
      ]);
      prisma.client.update.mockResolvedValue(mockClient);

      await service.update(mockRealm, 'my-app', {
        tokenExchangeAudiences: ['orders-api', 'billing-api', 'orders-api'],
      });

      expect(prisma.client.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          clientId: { in: ['orders-api', 'billing-api'] },
        },
        select: { clientId: true },
      });
      expect(prisma.client.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            tokenExchangeAudiences: ['orders-api', 'billing-api'],
          }),
        }),
      );
    });

    it('refuses an audience that is not a client of the realm', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.client.findMany.mockResolvedValue([{ clientId: 'orders-api' }]);

      await expect(
        service.update(mockRealm, 'my-app', {
          tokenExchangeAudiences: ['orders-api', 'nope'],
        }),
      ).rejects.toThrow("no client 'nope'");
      expect(prisma.client.update).not.toHaveBeenCalled();
    });

    it('clears the audiences with an empty list, without a lookup', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.client.update.mockResolvedValue(mockClient);

      await service.update(mockRealm, 'my-app', { tokenExchangeAudiences: [] });

      expect(prisma.client.findMany).not.toHaveBeenCalled();
      expect(prisma.client.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ tokenExchangeAudiences: [] }),
        }),
      );
    });
  });

  describe('update', () => {
    it('should update and return the client', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      const updatedClient = { ...mockClient, name: 'Updated App' };
      prisma.client.update.mockResolvedValue(updatedClient);

      const result = await service.update(mockRealm, 'my-app', {
        name: 'Updated App',
      });

      expect(result).toEqual(updatedClient);
      expect(prisma.client.update).toHaveBeenCalledWith({
        where: {
          realmId_clientId: { realmId: 'realm-1', clientId: 'my-app' },
        },
        data: {
          name: 'Updated App',
          description: undefined,
          clientType: undefined,
          enabled: undefined,
          redirectUris: undefined,
          webOrigins: undefined,
          // Unchanged, written back as read.
          grantTypes: ['authorization_code'],
          requireConsent: undefined,
          backchannelLogoutUri: undefined,
          backchannelLogoutSessionRequired: undefined,
        },
        select: expect.any(Object),
      });
    });

    it('should throw NotFoundException when client does not exist', async () => {
      prisma.client.findUnique.mockResolvedValue(null);

      await expect(
        service.update(mockRealm, 'nonexistent', { name: 'X' }),
      ).rejects.toThrow(NotFoundException);
    });

    describe('wildcard redirect URIs (exact matching since 0.11.0)', () => {
      const wildClient = {
        ...mockClient,
        postLogoutRedirectUris: [],
        redirectUris: ['https://example.com/*'],
        allowInsecureWildcardRedirectUris: true,
      };

      it('refuses a wildcard on a client without the opt-in', async () => {
        prisma.client.findUnique.mockResolvedValue({
          ...mockClient,
          postLogoutRedirectUris: [],
          allowInsecureWildcardRedirectUris: false,
        });
        await expect(
          service.update(mockRealm, 'my-app', {
            redirectUris: ['https://example.com/*'],
          }),
        ).rejects.toThrow(/allowInsecureWildcardRedirectUris/);
        await expect(
          service.update(mockRealm, 'my-app', {
            postLogoutRedirectUris: ['https://example.com/*'],
          }),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.client.update).not.toHaveBeenCalled();
      });

      it('refuses turning the opt-in off while a wildcard is registered', async () => {
        prisma.client.findUnique.mockResolvedValue(wildClient);
        await expect(
          service.update(mockRealm, 'my-app', {
            allowInsecureWildcardRedirectUris: false,
          }),
        ).rejects.toThrow(BadRequestException);
      });

      it('allows replacing the wildcard with exact URIs and turning the opt-in off', async () => {
        prisma.client.findUnique.mockResolvedValue(wildClient);
        prisma.client.update.mockResolvedValue(mockClient);
        await service.update(mockRealm, 'my-app', {
          redirectUris: ['https://example.com/callback'],
          allowInsecureWildcardRedirectUris: false,
        });
        expect(prisma.client.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              redirectUris: ['https://example.com/callback'],
              allowInsecureWildcardRedirectUris: false,
            }),
          }),
        );
      });

      it('leaves a grandfathered client alone on unrelated updates', async () => {
        prisma.client.findUnique.mockResolvedValue(wildClient);
        prisma.client.update.mockResolvedValue(wildClient);
        await expect(
          service.update(mockRealm, 'my-app', { name: 'Renamed' }),
        ).resolves.toBeDefined();
      });
    });
  });

  describe('remove', () => {
    it('should delete the client', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.client.delete.mockResolvedValue(mockClient);

      await service.remove(mockRealm, 'my-app');

      expect(prisma.client.delete).toHaveBeenCalledWith({
        where: {
          realmId_clientId: { realmId: 'realm-1', clientId: 'my-app' },
        },
      });
    });

    it('should throw NotFoundException when client does not exist', async () => {
      prisma.client.findUnique.mockResolvedValue(null);

      await expect(service.remove(mockRealm, 'nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('regenerateSecret', () => {
    it('should regenerate the secret for a confidential client (looked up by clientId string)', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      cryptoService.generateSecret.mockReturnValue('new-raw-secret');
      cryptoService.hashSecret.mockResolvedValue('new-hashed-secret');
      prisma.client.update.mockResolvedValue({});

      const result = await service.regenerateSecret(mockRealm, 'my-app');

      expect(result.clientId).toBe('my-app');
      expect(result.clientSecret).toBe('new-raw-secret');
      expect(result.secretWarning).toBeDefined();
      expect(cryptoService.generateSecret).toHaveBeenCalled();
      expect(cryptoService.hashSecret).toHaveBeenCalledWith('new-raw-secret');
      // Regression for the bug where the update used the raw URL param in the
      // realmId_clientId compound key — that crashed with P2025 whenever the
      // caller passed the row UUID. We now use the resolved row PK.
      expect(prisma.client.update).toHaveBeenCalledWith({
        where: { id: mockClient.id },
        data: { clientSecret: 'new-hashed-secret' },
      });
    });

    it('should regenerate the secret when the caller passes the row UUID instead of the clientId string', async () => {
      const uuid = '00000000-0000-0000-0000-000000000abc';
      // findByClientId tries findUnique by realmId_clientId first; on a UUID
      // that lookup returns null, then it falls back to findUnique({where:{id}})
      // — and only the second resolves to the row.
      prisma.client.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(mockClient);
      cryptoService.generateSecret.mockReturnValue('new-raw-secret');
      cryptoService.hashSecret.mockResolvedValue('new-hashed-secret');
      prisma.client.update.mockResolvedValue({});

      const result = await service.regenerateSecret(mockRealm, uuid);

      expect(result.clientId).toBe(mockClient.clientId);
      expect(prisma.client.update).toHaveBeenCalledWith({
        where: { id: mockClient.id },
        data: { clientSecret: 'new-hashed-secret' },
      });
    });

    it('should throw ConflictException for a public client', async () => {
      prisma.client.findUnique.mockResolvedValue({
        ...mockClient,
        clientType: 'PUBLIC',
      });

      await expect(
        service.regenerateSecret(mockRealm, 'my-app'),
      ).rejects.toThrow(ConflictException);
    });

    it('should throw NotFoundException when client does not exist', async () => {
      prisma.client.findUnique.mockResolvedValue(null);

      await expect(
        service.regenerateSecret(mockRealm, 'nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('NHI-backed clients', () => {
    const nhiClient = {
      ...mockClient,
      nhiIdentityId: 'nhi-1',
      tlsClientCertificateBoundAccessTokens: true,
    };

    it('creates a client_credentials client with no secret, no service account and bound tokens', async () => {
      prisma.client.create.mockResolvedValue({ ...nhiClient, id: 'c-nhi' });

      await service.createForNhiIdentity(mockRealm, {
        clientId: 'nhi-sensor',
        name: 'sensor',
        nhiIdentityId: 'nhi-1',
        tokenEndpointAuthMethod: 'self_signed_tls_client_auth',
      });

      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            realmId: mockRealm.id,
            clientId: 'nhi-sensor',
            clientSecret: null,
            clientType: 'CONFIDENTIAL',
            grantTypes: ['client_credentials'],
            tokenEndpointAuthMethod: 'self_signed_tls_client_auth',
            tlsClientCertificateBoundAccessTokens: true,
            nhiIdentityId: 'nhi-1',
          }),
        }),
      );
      const data = prisma.client.create.mock.calls[0][0].data;
      expect(data.serviceAccountUserId).toBeUndefined();
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(cryptoService.generateSecret).not.toHaveBeenCalled();
      // The built-in scopes, like any client.
      expect((prisma.clientDefaultScope as any).createMany).toHaveBeenCalled();
    });

    it.each([
      [
        'tokenEndpointAuthMethod',
        { tokenEndpointAuthMethod: 'client_secret_basic' },
      ],
      ['clientType', { clientType: 'PUBLIC' }],
      [
        'tlsClientCertificateBoundAccessTokens',
        { tlsClientCertificateBoundAccessTokens: false },
      ],
      ['grantTypes', { grantTypes: ['client_credentials', 'refresh_token'] }],
      ['a subject rule', { tlsClientAuthSanDns: 'device.example' }],
    ])('refuses to change %s', async (_name, dto) => {
      prisma.client.findUnique.mockResolvedValue(nhiClient);
      await expect(
        service.update(mockRealm, 'my-app', dto as never),
      ).rejects.toThrow(ConflictException);
      expect(prisma.client.update).not.toHaveBeenCalled();
    });

    it('allows other changes, and resending the values the binding set', async () => {
      prisma.client.findUnique.mockResolvedValue(nhiClient);
      prisma.client.update.mockResolvedValue(nhiClient);
      await service.update(mockRealm, 'my-app', {
        name: 'Sensor 7',
        enabled: false,
        grantTypes: ['client_credentials'],
        tlsClientCertificateBoundAccessTokens: true,
      } as never);
      expect(prisma.client.update).toHaveBeenCalled();
    });

    it('creates a secret-method client (OAUTH credentials) with unbound tokens and still no secret', async () => {
      prisma.client.create.mockResolvedValue({ ...nhiClient, id: 'c-nhi' });

      await service.createForNhiIdentity(mockRealm, {
        clientId: 'nhi-worker',
        name: 'worker',
        nhiIdentityId: 'nhi-1',
        tokenEndpointAuthMethod: 'client_secret_basic',
      });

      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientSecret: null,
            tokenEndpointAuthMethod: 'client_secret_basic',
            tlsClientCertificateBoundAccessTokens: false,
          }),
        }),
      );
      expect(cryptoService.generateSecret).not.toHaveBeenCalled();
    });

    it("compares tlsClientCertificateBoundAccessTokens with the client's own value", async () => {
      const secretClient = {
        ...nhiClient,
        tokenEndpointAuthMethod: 'client_secret_basic',
        tlsClientCertificateBoundAccessTokens: false,
      };
      prisma.client.findUnique.mockResolvedValue(secretClient);
      prisma.client.update.mockResolvedValue(secretClient);
      await service.update(mockRealm, 'my-app', {
        tlsClientCertificateBoundAccessTokens: false,
      } as never);
      expect(prisma.client.update).toHaveBeenCalled();

      prisma.client.update.mockClear();
      await expect(
        service.update(mockRealm, 'my-app', {
          tlsClientCertificateBoundAccessTokens: true,
        } as never),
      ).rejects.toThrow(ConflictException);
      expect(prisma.client.update).not.toHaveBeenCalled();
    });

    it('never gives it a secret', async () => {
      prisma.client.findUnique.mockResolvedValue(nhiClient);
      await expect(
        service.regenerateSecret(mockRealm, 'my-app'),
      ).rejects.toThrow(ConflictException);
      expect(prisma.client.update).not.toHaveBeenCalled();
    });
  });

  describe('resource identifier (a resource server)', () => {
    const API = 'https://api.example.com';

    it('stores it on a new client', async () => {
      prisma.client.findUnique.mockResolvedValue(null);
      prisma.client.findFirst.mockResolvedValue(null);
      prisma.client.create.mockResolvedValue(mockClient);

      await service.create(mockRealm, {
        clientId: 'orders-api',
        clientType: 'PUBLIC',
        resourceIdentifier: API,
      });

      expect(prisma.client.findFirst).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', resourceIdentifier: API },
        select: { clientId: true },
      });
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ resourceIdentifier: API }),
        }),
      );
    });

    it('stores distinct API scope links from this realm and presents names on all reads', async () => {
      const stored = {
        ...mockClient,
        resourceIdentifier: API,
        requireApiScope: true,
        apiScopes: [{ clientScope: { name: 'orders:read' } }],
      };
      prisma.clientScope.findMany.mockResolvedValueOnce([
        { id: 'read-id', name: 'orders:read' },
      ]);
      prisma.client.create.mockResolvedValue(stored);
      const result = await service.create(mockRealm, {
        clientId: 'my-app',
        resourceIdentifier: API,
        requireApiScope: true,
        apiScopes: ['orders:read', 'orders:read'],
      });
      expect(prisma.clientScope.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            realmId: mockRealm.id,
            name: { in: ['orders:read'] },
          },
        }),
      );
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            requireApiScope: true,
            apiScopes: { create: [{ clientScopeId: 'read-id' }] },
          }),
        }),
      );
      prisma.client.findUnique.mockResolvedValue(stored);
      prisma.client.findMany.mockResolvedValue([stored]);
      for (const client of [
        result,
        await service.findByClientId(mockRealm, 'my-app'),
        ...(await service.findAll(mockRealm)),
      ]) {
        expect(client).toMatchObject({
          apiScopes: ['orders:read'],
          requireApiScope: true,
        });
      }
      expect(cacheService.cacheClientConfig).not.toHaveBeenCalled();
    });

    it.each([
      { resourceIdentifier: API, requireApiScope: true },
      { resourceIdentifier: API, apiScopes: ['missing'] },
      { apiScopes: ['profile'] },
    ])(
      'refuses invalid API settings on create and update: %j',
      async (settings) => {
        await expect(
          service.create(mockRealm, { clientId: 'new', ...settings }),
        ).rejects.toThrow(BadRequestException);
        prisma.client.findUnique.mockResolvedValue(mockClient);
        await expect(
          service.update(mockRealm, 'my-app', settings),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.client.create).not.toHaveBeenCalled();
        expect(prisma.client.update).not.toHaveBeenCalled();
      },
    );

    it('validates partial changes against the stored policy and can clear it atomically', async () => {
      prisma.client.findUnique.mockResolvedValue({
        ...mockClient,
        resourceIdentifier: API,
        requireApiScope: true,
        apiScopes: [{ clientScope: { name: 'orders:read' } }],
      });
      await expect(
        service.update(mockRealm, 'my-app', { apiScopes: [] }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.update(mockRealm, 'my-app', { resourceIdentifier: null }),
      ).rejects.toThrow(BadRequestException);
      prisma.client.update.mockResolvedValue(mockClient);
      await service.update(mockRealm, 'my-app', {
        apiScopes: [],
        requireApiScope: false,
        resourceIdentifier: null,
      });
      expect(prisma.client.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            requireApiScope: false,
            apiScopes: { deleteMany: {}, create: [] },
          }),
        }),
      );
    });

    it('refuses one another client of the realm has', async () => {
      prisma.client.findUnique.mockResolvedValue(null);
      prisma.client.findFirst.mockResolvedValue({ clientId: 'billing-api' });

      await expect(
        service.create(mockRealm, {
          clientId: 'orders-api',
          clientType: 'PUBLIC',
          resourceIdentifier: API,
        }),
      ).rejects.toThrow(ConflictException);
      expect(prisma.client.create).not.toHaveBeenCalled();
    });

    it('compares with the other clients only on update', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.client.findFirst.mockResolvedValue(null);
      prisma.client.update.mockResolvedValue(mockClient);

      await service.update(mockRealm, 'my-app', { resourceIdentifier: API });

      expect(prisma.client.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          resourceIdentifier: API,
          id: { not: mockClient.id },
        },
        select: { clientId: true },
      });
      expect(prisma.client.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ resourceIdentifier: API }),
        }),
      );
    });

    it('clears it with null or an empty string, and leaves it alone when absent', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.client.update.mockResolvedValue(mockClient);

      await service.update(mockRealm, 'my-app', { resourceIdentifier: '' });
      await service.update(mockRealm, 'my-app', { resourceIdentifier: null });
      await service.update(mockRealm, 'my-app', { name: 'x' });

      const data = prisma.client.update.mock.calls.map(
        (call) => (call[0] as { data: Record<string, unknown> }).data,
      );
      expect(data[0]['resourceIdentifier']).toBeNull();
      expect(data[1]['resourceIdentifier']).toBeNull();
      expect(data[2]['resourceIdentifier']).toBeUndefined();
      expect(prisma.client.findFirst).not.toHaveBeenCalled();
    });
  });
});
