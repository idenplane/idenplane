import { Test } from '@nestjs/testing';
import { KeycloakImporterService } from './keycloak-importer.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import type { KeycloakRealmExport } from './keycloak-types.js';

describe('KeycloakImporterService', () => {
  let service: KeycloakImporterService;
  let prisma: any;

  const mockKeycloakExport: KeycloakRealmExport = {
    realm: 'test-kc-realm',
    displayName: 'Test KC Realm',
    enabled: true,
    registrationAllowed: true,
    accessTokenLifespan: 600,
    ssoSessionMaxLifespan: 3600,
    smtpServer: {
      host: 'smtp.example.com',
      port: '587',
      from: 'noreply@example.com',
    },
    bruteForceProtected: true,
    failureFactor: 10,
    users: [
      {
        username: 'john',
        email: 'john@example.com',
        firstName: 'John',
        lastName: 'Doe',
        enabled: true,
        emailVerified: true,
        credentials: [
          {
            type: 'password',
            hashedSaltedValue: 'abc123',
            salt: 'c2FsdA==',
            hashIterations: 27500,
          },
        ],
        realmRoles: ['user'],
      },
      {
        username: 'jane',
        email: 'jane@example.com',
        enabled: true,
        credentials: [],
      },
    ],
    clients: [
      {
        clientId: 'my-app',
        name: 'My App',
        enabled: true,
        publicClient: true,
        redirectUris: ['http://localhost:3000/callback'],
        standardFlowEnabled: true,
      },
      { clientId: 'account', enabled: true }, // Built-in, should be skipped
    ],
    roles: {
      realm: [
        { name: 'admin', description: 'Admin role' },
        { name: 'user', description: 'User role' },
        { name: 'offline_access' }, // Built-in, should be skipped
      ],
    },
    groups: [
      {
        name: 'Engineering',
        subGroups: [{ name: 'Frontend' }, { name: 'Backend' }],
      },
    ],
    clientScopes: [
      {
        name: 'custom-scope',
        description: 'A custom scope',
        protocol: 'openid-connect',
      },
    ],
    identityProviders: [
      {
        alias: 'google',
        providerId: 'google',
        enabled: true,
        config: { clientId: 'goog-123', clientSecret: 'secret' },
      },
    ],
  };

  beforeEach(async () => {
    prisma = {
      realm: { findUnique: jest.fn(), create: jest.fn() },
      role: { findFirst: jest.fn(), create: jest.fn() },
      group: { findFirst: jest.fn(), create: jest.fn() },
      clientScope: { findFirst: jest.fn(), create: jest.fn() },
      client: { findFirst: jest.fn(), create: jest.fn() },
      user: { findFirst: jest.fn(), create: jest.fn() },
      userRole: { create: jest.fn() },
      identityProvider: { findFirst: jest.fn(), create: jest.fn() },
      // $transaction executes the callback synchronously with `prisma` itself
      // as the transaction client so that all mocks remain reachable.
      $transaction: jest
        .fn()
        .mockImplementation((cb: (tx: any) => Promise<any>) => cb(prisma)),
    };

    const module = await Test.createTestingModule({
      providers: [
        KeycloakImporterService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: CryptoService,
          useValue: {
            hashPassword: jest.fn().mockResolvedValue('hashed'),
            hashSecret: jest.fn().mockResolvedValue('hashed'),
            encryptSecret: jest.fn((v: string) => (v ? `sealed:${v}` : v)),
            generateSecret: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get(KeycloakImporterService);
  });

  describe('dry run', () => {
    it('should count entities without creating them', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      prisma.role.findFirst.mockResolvedValue(null);
      prisma.group.findFirst.mockResolvedValue(null);
      prisma.clientScope.findFirst.mockResolvedValue(null);
      prisma.client.findFirst.mockResolvedValue(null);
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.identityProvider.findFirst.mockResolvedValue(null);

      const report = await service.importRealm(mockKeycloakExport, {
        dryRun: true,
      });

      expect(report.dryRun).toBe(true);
      expect(report.summary.realms.created).toBe(1);
      expect(report.summary.users.created).toBe(2);
      expect(report.summary.clients.created).toBe(1); // 'account' skipped
      expect(report.summary.roles.created).toBe(2); // 'offline_access' skipped
      expect(report.summary.groups.created).toBe(3); // Engineering + Frontend + Backend
      expect(report.summary.scopes.created).toBe(1);
      expect(report.summary.identityProviders.created).toBe(1);
      expect(prisma.realm.create).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
    });
  });

  describe('actual import', () => {
    beforeEach(() => {
      prisma.realm.findUnique.mockResolvedValue(null);
      prisma.realm.create.mockResolvedValue({ id: 'realm-1' });
      prisma.role.findFirst.mockResolvedValue(null);
      prisma.role.create.mockResolvedValue({ id: 'role-1' });
      prisma.group.findFirst.mockResolvedValue(null);
      prisma.group.create.mockResolvedValue({ id: 'group-1' });
      prisma.clientScope.findFirst.mockResolvedValue(null);
      prisma.clientScope.create.mockResolvedValue({ id: 'scope-1' });
      prisma.client.findFirst.mockResolvedValue(null);
      prisma.client.create.mockResolvedValue({ id: 'client-1' });
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ id: 'user-1' });
      prisma.userRole.create.mockResolvedValue({});
      prisma.identityProvider.findFirst.mockResolvedValue(null);
      prisma.identityProvider.create.mockResolvedValue({ id: 'idp-1' });
    });

    it('should create realm with mapped settings', async () => {
      const report = await service.importRealm(mockKeycloakExport, {
        dryRun: false,
      });
      expect(prisma.realm.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'test-kc-realm',
            displayName: 'Test KC Realm',
            accessTokenLifespan: 600,
            smtpHost: 'smtp.example.com',
            bruteForceEnabled: true,
            maxLoginFailures: 10,
          }),
        }),
      );
      expect(report.summary.realms.created).toBe(1);
    });

    it("maps Keycloak's session idle timeout, and leaves it off when absent", async () => {
      await service.importRealm(
        { ...mockKeycloakExport, ssoSessionIdleTimeout: 900 },
        { dryRun: false },
      );
      expect(prisma.realm.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            refreshTokenLifespan: 3600,
            ssoSessionIdleTimeout: 900,
          }),
        }),
      );

      await service.importRealm(
        { ...mockKeycloakExport, ssoSessionIdleTimeout: 30 },
        { dryRun: false },
      );
      expect(prisma.realm.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ ssoSessionIdleTimeout: 60 }),
        }),
      );

      // The fixture sets no idle timeout.
      await service.importRealm(mockKeycloakExport, { dryRun: false });
      expect(prisma.realm.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ ssoSessionIdleTimeout: 0 }),
        }),
      );
    });

    it("maps Keycloak's remember-me settings", async () => {
      const imported = async (settings: object) => {
        await service.importRealm(
          { ...mockKeycloakExport, ...settings },
          { dryRun: false },
        );
        return (
          prisma.realm.create.mock.calls.at(-1) as [
            { data: Record<string, unknown> },
          ]
        )[0].data;
      };

      // On, with its own lifespan and idle timeout.
      expect(
        await imported({
          rememberMe: true,
          ssoSessionMaxLifespanRememberMe: 1209600,
          ssoSessionIdleTimeoutRememberMe: 86400,
        }),
      ).toEqual(
        expect.objectContaining({
          ssoSessionMaxLifespanRememberMe: 1209600,
          ssoSessionIdleTimeoutRememberMe: 86400,
        }),
      );

      // On, with Keycloak's 0: as long as a normal session.
      expect(
        await imported({
          rememberMe: true,
          ssoSessionMaxLifespan: 36000,
          ssoSessionMaxLifespanRememberMe: 0,
          ssoSessionIdleTimeoutRememberMe: 0,
        }),
      ).toEqual(
        expect.objectContaining({
          refreshTokenLifespan: 36000,
          ssoSessionMaxLifespanRememberMe: 36000,
          ssoSessionIdleTimeoutRememberMe: 0,
        }),
      );

      // Off in Keycloak: off here, whatever the lifespan says.
      expect(
        await imported({
          rememberMe: false,
          ssoSessionMaxLifespanRememberMe: 1209600,
          ssoSessionIdleTimeoutRememberMe: 30,
        }),
      ).toEqual(
        expect.objectContaining({
          ssoSessionMaxLifespanRememberMe: 0,
          ssoSessionIdleTimeoutRememberMe: 60,
        }),
      );

      // Absent: Idenplane's default lifespan.
      const absent = await imported({});
      expect(absent).not.toHaveProperty('ssoSessionMaxLifespanRememberMe');
      expect(absent).toEqual(
        expect.objectContaining({ ssoSessionIdleTimeoutRememberMe: 0 }),
      );
    });

    it('should use targetRealm if provided', async () => {
      await service.importRealm(mockKeycloakExport, {
        dryRun: false,
        targetRealm: 'custom-name',
      });
      expect(prisma.realm.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: 'custom-name' }),
        }),
      );
    });

    it('should skip existing realm and use its ID', async () => {
      prisma.realm.findUnique.mockResolvedValue({ id: 'existing-realm' });
      const report = await service.importRealm(mockKeycloakExport, {
        dryRun: false,
      });
      expect(report.summary.realms.skipped).toBe(1);
      expect(prisma.realm.create).not.toHaveBeenCalled();
    });

    it('should skip Keycloak built-in clients', async () => {
      const report = await service.importRealm(mockKeycloakExport, {
        dryRun: false,
      });
      expect(report.summary.clients.created).toBe(1);
    });

    it('imports exact redirect URIs with exact matching', async () => {
      await service.importRealm(mockKeycloakExport, { dryRun: false });
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientId: 'my-app',
            allowInsecureWildcardRedirectUris: false,
          }),
        }),
      );
    });

    it('imports a Signed JWT (client-jwt) client as private_key_jwt, without its secret', async () => {
      await service.importRealm(
        {
          ...mockKeycloakExport,
          clients: [
            {
              clientId: 'jwt-app',
              enabled: true,
              secret: 'leftover-secret',
              clientAuthenticatorType: 'client-jwt',
              attributes: {
                'use.jwks.url': 'true',
                'jwks.url': 'https://jwt-app.example.com/jwks',
              },
            },
          ],
        },
        { dryRun: false },
      );
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientId: 'jwt-app',
            clientSecret: null,
            tokenEndpointAuthMethod: 'private_key_jwt',
            jwksUri: 'https://jwt-app.example.com/jwks',
          }),
        }),
      );
    });

    it('keeps a Keycloak wildcard client working through the insecure opt-in, and reports it', async () => {
      const report = await service.importRealm(
        {
          ...mockKeycloakExport,
          clients: [
            {
              clientId: 'wild-app',
              enabled: true,
              publicClient: true,
              redirectUris: ['https://app.example.com/*'],
              standardFlowEnabled: true,
            },
          ],
        },
        { dryRun: false },
      );
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientId: 'wild-app',
            redirectUris: ['https://app.example.com/*'],
            allowInsecureWildcardRedirectUris: true,
          }),
        }),
      );
      expect(report.warnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            entity: 'client',
            message: expect.stringContaining(
              'allowInsecureWildcardRedirectUris',
            ),
          }),
        ]),
      );
    });

    it('should skip Keycloak built-in roles', async () => {
      const report = await service.importRealm(mockKeycloakExport, {
        dryRun: false,
      });
      expect(report.summary.roles.created).toBe(2);
    });

    it('should import users with PBKDF2 password hash', async () => {
      await service.importRealm(mockKeycloakExport, { dryRun: false });
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            username: 'john',
            passwordAlgorithm: 'pbkdf2-sha256',
          }),
        }),
      );
    });

    it('should import groups with hierarchy', async () => {
      const report = await service.importRealm(mockKeycloakExport, {
        dryRun: false,
      });
      expect(report.summary.groups.created).toBe(3);
      expect(prisma.group.create).toHaveBeenCalledTimes(3);
    });

    it('should handle errors gracefully per entity', async () => {
      prisma.user.create.mockRejectedValueOnce(new Error('DB constraint'));
      const report = await service.importRealm(mockKeycloakExport, {
        dryRun: false,
      });
      expect(report.summary.users.failed).toBe(1);
      expect(report.summary.users.created).toBe(1);
      expect(report.errors).toHaveLength(1);
    });

    it('should skip duplicate entities', async () => {
      prisma.user.findFirst.mockResolvedValue({ id: 'existing' });
      const report = await service.importRealm(mockKeycloakExport, {
        dryRun: false,
      });
      expect(report.summary.users.skipped).toBe(2);
      expect(report.summary.users.created).toBe(0);
    });
  });

  describe('client scope names', () => {
    it('skips a scope whose name the admin API would refuse, with a warning', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      prisma.realm.create.mockResolvedValue({ id: 'realm-1' });
      prisma.role.findFirst.mockResolvedValue(null);
      prisma.group.findFirst.mockResolvedValue(null);
      prisma.clientScope.findFirst.mockResolvedValue(null);
      prisma.client.findFirst.mockResolvedValue(null);
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.identityProvider.findFirst.mockResolvedValue(null);

      const report = await service.importRealm(
        {
          ...mockKeycloakExport,
          clientScopes: [
            { name: '<script>x</script>', protocol: 'openid-connect' },
            ...(mockKeycloakExport.clientScopes ?? []),
          ],
        },
        { dryRun: true },
      );

      expect(report.summary.scopes.created).toBe(1);
      expect(report.summary.scopes.skipped).toBe(1);
      expect(report.summary.scopes.failed).toBe(0);
      const warnings = report.warnings.filter((w) => w.entity === 'scope');
      expect(warnings).toEqual([
        {
          entity: 'scope',
          message:
            'clientScopes[0]: not imported, its name may contain only letters, digits and : . _ - / * (1 to 255 characters)',
        },
      ]);
      expect(JSON.stringify(report)).not.toContain('<script>');
    });
  });
});
