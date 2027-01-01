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
      samlServiceProvider: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      user: {
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        createManyAndReturn: jest.fn(),
      },
      userRole: { createMany: jest.fn() },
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
      expect(prisma.user.createManyAndReturn).not.toHaveBeenCalled();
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
      prisma.user.createManyAndReturn.mockResolvedValue([{ id: 'user-1' }]);
      prisma.userRole.createMany.mockResolvedValue({});
      prisma.identityProvider.findFirst.mockResolvedValue(null);
      prisma.identityProvider.create.mockResolvedValue({ id: 'idp-1' });
    });

    it('gives the realm new signing keys and carries ES256, EdDSA and PS256 settings over', async () => {
      prisma.realmSigningKey = {
        findMany: jest.fn(async () => {
          const keys: { algorithm: string }[] =
            prisma.realm.create.mock.calls[0][0].data.signingKeys.create;
          return keys.map(({ algorithm }) => ({ algorithm }));
        }),
      };
      const report = await service.importRealm(
        {
          ...mockKeycloakExport,
          defaultSignatureAlgorithm: 'ES256',
          clients: [
            {
              clientId: 'my-app',
              publicClient: true,
              redirectUris: ['http://localhost:3000/callback'],
              standardFlowEnabled: true,
              attributes: {
                'id.token.signed.response.alg': 'EdDSA',
                'access.token.signed.response.alg': 'PS256',
              },
            },
          ],
        },
        { dryRun: false },
      );
      const realmData = prisma.realm.create.mock.calls[0][0].data;
      expect(realmData.defaultSigningAlg).toBe('ES256');
      expect(
        realmData.signingKeys.create.map(
          (k: { algorithm: string }) => k.algorithm,
        ),
      ).toEqual(['RS256', 'ES256', 'EdDSA', 'PS256']);
      // Encrypted at rest, like every signing key.
      for (const key of realmData.signingKeys.create) {
        expect(key.privateKey).toMatch(/^sealed:/);
      }
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientId: 'my-app',
            idTokenSignedResponseAlg: 'EdDSA',
            accessTokenSignedResponseAlg: 'PS256',
          }),
        }),
      );
      expect(report.warnings).not.toContainEqual({
        entity: 'client',
        message: expect.stringMatching(/PS256/),
      });
    });

    it('maps Direct Access Grants (the password grant, removed in 1.0) to nothing, and reports it skipped', async () => {
      const report = await service.importRealm(
        {
          ...mockKeycloakExport,
          clients: [
            {
              clientId: 'legacy-app',
              publicClient: false,
              redirectUris: ['http://localhost:3000/callback'],
              standardFlowEnabled: true,
              directAccessGrantsEnabled: true,
            },
          ],
        },
        { dryRun: false },
      );

      const created = prisma.client.create.mock.calls.find(
        (c: any[]) => c[0].data.clientId === 'legacy-app',
      );
      expect(created[0].data.grantTypes).toEqual([
        'authorization_code',
        'refresh_token',
      ]);
      expect(report.warnings).toContainEqual({
        entity: 'client',
        message: expect.stringMatching(
          /Client 'legacy-app' has Direct Access Grants on: skipped, the password grant was removed/,
        ),
      });
    });

    it('reports nothing for a client without Direct Access Grants', async () => {
      const report = await service.importRealm(mockKeycloakExport, {
        dryRun: false,
      });
      expect(
        report.warnings.some((w) => w.message.includes('Direct Access Grants')),
      ).toBe(false);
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

    it('encrypts the SMTP password and reports what is missing', async () => {
      const smtpServer = {
        host: 'smtp.example.com',
        auth: 'true',
        user: 'mailer',
        password: 'kc-smtp-example',
      };
      await service.importRealm(
        { ...mockKeycloakExport, smtpServer },
        { dryRun: false },
      );
      const { data } = prisma.realm.create.mock.lastCall[0];
      expect(data.smtpUser).toBe('mailer');
      expect(data.smtpPassword).toBe('sealed:kc-smtp-example');

      const report = await service.importRealm(
        {
          ...mockKeycloakExport,
          smtpServer: { ...smtpServer, password: '**********' },
        },
        { dryRun: true },
      );
      expect(report.warnings).toContainEqual({
        entity: 'realm',
        message: expect.stringContaining('SMTP password is not in the export'),
      });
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

    it('maps the browser flow’s security key to passkeys as a second factor, with a warning', async () => {
      const report = await service.importRealm(
        {
          ...mockKeycloakExport,
          browserFlow: 'mfa',
          webAuthnPolicyUserVerificationRequirement: 'required',
          authenticationFlows: [
            {
              alias: 'mfa',
              authenticationExecutions: [
                {
                  authenticator: 'auth-username-password-form',
                  requirement: 'REQUIRED',
                },
                {
                  authenticator: 'webauthn-authenticator',
                  requirement: 'REQUIRED',
                },
              ],
            },
          ],
        },
        { dryRun: false },
      );
      expect(prisma.realm.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            webAuthnEnabled: true,
            webAuthnMfaEnabled: true,
            webAuthnUserVerificationRequired: true,
            emailMfaEnabled: false,
            mfaRequired: true,
          }),
        }),
      );
      expect(report.warnings).toContainEqual({
        entity: 'realm',
        message: expect.stringContaining('webAuthnMfaEnabled'),
      });
    });

    it('imports a realm without WebAuthn with passkeys not a second factor, as an existing realm', async () => {
      await service.importRealm(mockKeycloakExport, { dryRun: false });
      const data = (
        prisma.realm.create.mock.calls.at(-1) as [
          { data: Record<string, unknown> },
        ]
      )[0].data;
      expect(data).toEqual(
        expect.objectContaining({
          webAuthnMfaEnabled: false,
          emailMfaEnabled: false,
          mfaRequired: false,
        }),
      );
      expect(data).not.toHaveProperty('webAuthnEnabled');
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

    it('imports a SAML client as a SAML service provider, not as an OAuth client', async () => {
      const report = await service.importRealm(
        {
          ...mockKeycloakExport,
          clients: [
            {
              clientId: 'https://sp.example.test/metadata',
              protocol: 'saml',
              frontchannelLogout: true,
              attributes: {
                saml_assertion_consumer_url_post: 'https://sp.example.test/acs',
                saml_single_logout_service_url_post:
                  'https://sp.example.test/slo',
                saml_idp_initiated_sso_url_name: 'example',
              },
            },
          ],
        },
        { dryRun: false },
      );
      expect(prisma.client.create).not.toHaveBeenCalled();
      expect(prisma.samlServiceProvider.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          realmId: 'realm-1',
          entityId: 'https://sp.example.test/metadata',
          acsUrl: 'https://sp.example.test/acs',
          sloUrl: 'https://sp.example.test/slo',
          sloBinding: 'post',
          frontchannelLogout: true,
          idpInitiatedSsoEnabled: true,
          idpInitiatedSsoUrlName: 'example',
        }),
      });
      expect(report.summary.clients.created).toBe(1);
    });

    it.each([true, false])(
      'says that the roles of a SAML client are not imported (dry run: %s)',
      async (dryRun) => {
        const report = await service.importRealm(
          {
            ...mockKeycloakExport,
            roles: {
              ...mockKeycloakExport.roles,
              client: {
                'https://sp.example.test/metadata': [{ name: 'viewer' }],
              },
            },
            clients: [
              {
                clientId: 'https://sp.example.test/metadata',
                protocol: 'saml',
                attributes: {
                  saml_assertion_consumer_url_post:
                    'https://sp.example.test/acs',
                },
              },
            ],
          },
          { dryRun },
        );
        expect(report.warnings).toContainEqual({
          entity: 'role',
          message:
            "Roles of SAML client 'https://sp.example.test/metadata' were not imported: a SAML application has no client roles",
        });
        expect(prisma.role.create).not.toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ name: 'viewer' }),
          }),
        );
      },
    );

    it('skips a SAML client whose service provider exists', async () => {
      prisma.samlServiceProvider.findUnique.mockResolvedValue({ id: 'sp-1' });
      const report = await service.importRealm(
        {
          ...mockKeycloakExport,
          clients: [
            {
              clientId: 'https://sp.example.test/metadata',
              protocol: 'saml',
              attributes: {
                saml_assertion_consumer_url_post: 'https://sp.example.test/acs',
              },
            },
          ],
        },
        { dryRun: false },
      );
      expect(prisma.samlServiceProvider.create).not.toHaveBeenCalled();
      expect(report.summary.clients.skipped).toBe(1);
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

    it("maps a client's require.pushed.authorization.requests", async () => {
      await service.importRealm(
        {
          ...mockKeycloakExport,
          clients: [
            {
              clientId: 'par-app',
              enabled: true,
              publicClient: true,
              redirectUris: ['https://par-app.example.com/cb'],
              attributes: { 'require.pushed.authorization.requests': 'true' },
            },
            { clientId: 'plain-app', enabled: true, publicClient: true },
          ],
        },
        { dryRun: false },
      );
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientId: 'par-app',
            requirePushedAuthorizationRequests: true,
          }),
        }),
      );
      expect(prisma.client.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientId: 'plain-app',
            requirePushedAuthorizationRequests: false,
          }),
        }),
      );
    });

    it("maps the realm's parRequestUriLifespan, within 10 to 599 seconds", async () => {
      const imported = async (extra: object) => {
        await service.importRealm(
          { ...mockKeycloakExport, ...extra },
          { dryRun: false },
        );
        return (prisma.realm.create.mock.calls.at(-1)![0] as any).data;
      };
      expect(
        (await imported({ attributes: { parRequestUriLifespan: '90' } }))
          .parRequestUriLifespan,
      ).toBe(90);
      expect(
        (await imported({ parRequestUriLifespan: 3600 })).parRequestUriLifespan,
      ).toBe(599);
      expect(await imported({})).not.toHaveProperty('parRequestUriLifespan');
      expect(
        await imported({ attributes: { parRequestUriLifespan: 'soon' } }),
      ).not.toHaveProperty('parRequestUriLifespan');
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
      expect(prisma.user.createManyAndReturn).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            username: 'john',
            passwordAlgorithm: 'pbkdf2-sha256',
          }),
        }),
      );
    });

    it("keeps a user's language only when the realm offers it", async () => {
      const base = mockKeycloakExport.users![0];
      await service.importRealm(
        {
          ...mockKeycloakExport,
          internationalizationEnabled: true,
          supportedLocales: ['en', 'fr'],
          defaultLocale: 'en',
          users: [
            { ...base, username: 'fr-user', attributes: { locale: ['fr-CA'] } },
            {
              ...base,
              username: 'de-user',
              email: 'de@example.test',
              attributes: { locale: ['de'] },
            },
          ],
        },
        { dryRun: false },
      );
      const localeOf = (username: string) =>
        (
          prisma.user.createManyAndReturn.mock.calls.find(
            (c: any[]) => c[0].data.username === username,
          )![0].data as { locale: string | null }
        ).locale;
      expect(localeOf('fr-user')).toBe('fr');
      expect(localeOf('de-user')).toBeNull();
    });

    it('should import groups with hierarchy', async () => {
      const report = await service.importRealm(mockKeycloakExport, {
        dryRun: false,
      });
      expect(report.summary.groups.created).toBe(3);
      expect(prisma.group.create).toHaveBeenCalledTimes(3);
    });

    it('rolls back and reports an unexpected user write failure', async () => {
      prisma.user.createManyAndReturn.mockRejectedValueOnce(
        new Error('DB constraint'),
      );
      const report = await service.importRealm(mockKeycloakExport, {
        dryRun: false,
      });
      expect(report.summary.users.failed).toBe(1);
      expect(report.summary.users.created).toBe(0);
      expect(prisma.user.createManyAndReturn).toHaveBeenCalledTimes(1);
      expect(report.errors).toHaveLength(1);
    });

    it('stops at the same failing entity in the preview and the import', async () => {
      prisma.realm.findUnique.mockResolvedValue({ id: 'existing-realm' });
      prisma.user.findFirst.mockImplementation(async ({ where }: any) => {
        if (where.username === 'broken-user')
          throw new Error('user lookup failed');
        return null;
      });
      const data = {
        realm: 'exists',
        users: [
          { username: 'first-user' },
          { username: 'broken-user' },
          { username: 'later-user' },
        ],
      };
      const preview = await service.importRealm(data, { dryRun: true });
      const imported = await service.importRealm(data, { dryRun: false });
      expect(preview.summary).toEqual(imported.summary);
      expect(preview.summary.users).toEqual({
        created: 0,
        skipped: 0,
        failed: 1,
      });
      expect(preview.errors).toEqual([
        { entity: 'user', name: 'broken-user', error: 'user lookup failed' },
      ]);
      expect(imported.errors).toEqual(preview.errors);
      expect(preview.warnings).toContainEqual({
        entity: 'user',
        message:
          "Import would stop at user 'broken-user' and roll back all changes.",
      });
      expect(prisma.user.createManyAndReturn).toHaveBeenCalledTimes(1);
      expect(prisma.user.findFirst).not.toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ username: 'later-user' }),
        }),
      );
    });

    it('previews the same accounts skipped by a larger import', async () => {
      prisma.realm.findUnique.mockResolvedValue({ id: 'existing-realm' });
      prisma.user.findFirst.mockImplementation(async ({ where }: any) =>
        where.username === 'already-there' ? { id: 'existing-user' } : null,
      );
      prisma.user.findMany.mockResolvedValue([
        { username: 'already-there', email: 'Taken@example.test' },
      ]);
      const data = {
        realm: 'exists',
        users: [
          ...Array.from({ length: 20 }, (_, i) => ({
            username: `user-${i}`,
            email: `user-${i}@example.test`,
          })),
          { username: 'dup-email', email: 'USER-7@example.test' },
          { username: 'user-3', email: 'other@example.test' },
          { username: 'already-there' },
          { username: 'exists-email', email: 'TAKEN@example.test' },
        ],
      };
      const dry = await service.importRealm(data, { dryRun: true });
      expect(prisma.user.createManyAndReturn).not.toHaveBeenCalled();
      const real = await service.importRealm(data, { dryRun: false });
      expect(real.summary).toEqual(dry.summary);
      expect(real.warnings).toEqual(dry.warnings);
      expect(real.summary.users).toEqual({
        created: 20,
        skipped: 4,
        failed: 0,
      });
      expect(real.errors).toEqual([]);
      expect(real.warnings.map(({ message }) => message)).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/dup-email.*duplicate email/),
          expect.stringMatching(/user-3.*duplicate username/),
          expect.stringMatching(
            /1 user record.*already in the target realm.*already-there/,
          ),
          expect.stringMatching(/exists-email.*email already belongs/),
        ]),
      );
      expect(prisma.user.createManyAndReturn).toHaveBeenCalledTimes(20);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        timeout: 600_000,
        maxWait: 120_000,
      });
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

  describe('composite roles, client roles and group role mappings', () => {
    /** Just enough of a database, in memory, for these imports. */
    function memoryDb() {
      let n = 0;
      const id = (p: string) => `${p}-${++n}`;
      const t = {
        clients: [] as any[],
        roles: [] as any[],
        groups: [] as any[],
        users: [] as any[],
        roleComposites: [] as any[],
        groupRoles: [] as any[],
        userRoles: [] as any[],
        userGroups: [] as any[],
      };
      const match = (row: any, where: any) =>
        Object.entries(where ?? {}).every(([k, v]) =>
          v && typeof v === 'object' && 'in' in (v as any)
            ? (v as any).in.includes(row[k])
            : (row[k] ?? null) === v,
        );
      const table = (rows: any[], prefix: string) => ({
        findFirst: jest.fn(
          async ({ where }: any) => rows.find((r) => match(r, where)) ?? null,
        ),
        findUnique: jest.fn(
          async ({ where }: any) => rows.find((r) => match(r, where)) ?? null,
        ),
        findMany: jest.fn(async ({ where }: any) =>
          rows.filter((r) => match(r, where)),
        ),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: id(prefix), ...data };
          rows.push(row);
          return row;
        }),
        createManyAndReturn: jest.fn(async ({ data }: any) => {
          const row = { id: id(prefix), ...data };
          rows.push(row);
          return [row];
        }),
        createMany: jest.fn(async ({ data }: any) => {
          rows.push(...data);
          return { count: data.length };
        }),
      });
      const db: any = {
        t,
        realm: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 'realm-1' }),
        },
        client: table(t.clients, 'client'),
        role: table(t.roles, 'role'),
        group: table(t.groups, 'group'),
        user: table(t.users, 'user'),
        roleComposite: table(t.roleComposites, 'rc'),
        groupRole: table(t.groupRoles, 'gr'),
        userRole: table(t.userRoles, 'ur'),
        userGroup: table(t.userGroups, 'ug'),
        clientScope: table([], 'scope'),
        identityProvider: table([], 'idp'),
      };
      // The cycle check asks for the contained roles of a set of roles.
      db.roleComposite.findMany = jest.fn(async ({ where }: any) =>
        t.roleComposites
          .filter((rc) => where.parentRoleId.in.includes(rc.parentRoleId))
          .map((rc) => ({ childRoleId: rc.childRoleId })),
      );
      db.$transaction = jest.fn((cb: (tx: any) => unknown) => cb(db));
      return db;
    }

    const kcExport: KeycloakRealmExport = {
      realm: 'kc',
      clients: [
        { clientId: 'billing', enabled: true },
        { clientId: 'realm-management', enabled: true },
      ],
      roles: {
        realm: [
          {
            name: 'manager',
            composite: true,
            composites: {
              realm: ['viewer', 'offline_access'],
              client: {
                billing: ['invoice:approve'],
                'realm-management': ['view-users'],
              },
            },
          },
          { name: 'viewer', composite: false },
          {
            name: 'default-roles-kc',
            composite: true,
            composites: { realm: ['offline_access', 'viewer'] },
          },
          { name: 'offline_access' },
          // Keycloak lets this cycle exist; it is broken on import.
          {
            name: 'loop-a',
            composite: true,
            composites: { realm: ['loop-b'] },
          },
          {
            name: 'loop-b',
            composite: true,
            composites: { realm: ['loop-a'] },
          },
        ],
        client: {
          billing: [
            {
              name: 'invoice:approve',
              composite: true,
              composites: { client: { billing: ['invoice:read'] } },
            },
            { name: 'invoice:read' },
          ],
          'realm-management': [{ name: 'view-users' }],
          gone: [{ name: 'x' }],
        },
      },
      groups: [
        {
          name: 'finance',
          realmRoles: ['viewer'],
          clientRoles: { billing: ['invoice:read'] },
          subGroups: [
            {
              name: 'approvers',
              clientRoles: { billing: ['invoice:approve', 'ghost'] },
            },
          ],
        },
      ],
      users: [
        {
          username: 'ann',
          enabled: true,
          credentials: [],
          realmRoles: ['manager'],
          clientRoles: { billing: ['invoice:read'] },
          groups: ['/finance/approvers', '/nowhere'],
        },
      ],
    };

    async function run() {
      const db = memoryDb();
      const module = await Test.createTestingModule({
        providers: [
          KeycloakImporterService,
          { provide: PrismaService, useValue: db },
          {
            provide: CryptoService,
            useValue: {
              hashPassword: jest.fn(),
              hashSecret: jest.fn(),
              encryptSecret: jest.fn(),
            },
          },
        ],
      }).compile();
      const report = await module
        .get(KeycloakImporterService)
        .importRealm(kcExport, { dryRun: false });
      const role = (rid: string) => {
        const r = db.t.roles.find((x: any) => x.id === rid);
        const c = db.t.clients.find((x: any) => x.id === r.clientId);
        return c ? `${c.clientId}/${r.name}` : r.name;
      };
      return { db, report, role };
    }

    it('imports client roles of imported clients only', async () => {
      const { db, report } = await run();
      expect(
        db.t.roles
          .filter((r: any) => r.clientId)
          .map((r: any) => r.name)
          .sort(),
      ).toEqual(['invoice:approve', 'invoice:read']);
      expect(report.warnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringMatching(
              /Roles of client 'gone' were not imported/,
            ),
          }),
        ]),
      );
    });

    it('links composite roles, leaving out Keycloak built-ins and cycles', async () => {
      const { db, report, role } = await run();
      const links = db.t.roleComposites
        .map((rc: any) => `${role(rc.parentRoleId)} > ${role(rc.childRoleId)}`)
        .sort();
      expect(links).toEqual([
        'billing/invoice:approve > billing/invoice:read',
        'loop-a > loop-b',
        'manager > billing/invoice:approve',
        'manager > viewer',
      ]);
      expect(report.warnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringMatching(
              /'loop-a' is left out, it contains 'loop-b' \(a cycle\)/,
            ),
          }),
        ]),
      );
    });

    it('maps group realm and client roles, and user client roles and groups', async () => {
      const { db, report, role } = await run();
      const groupName = (gid: string) =>
        db.t.groups.find((g: any) => g.id === gid).name;
      expect(
        db.t.groupRoles
          .map((gr: any) => `${groupName(gr.groupId)}: ${role(gr.roleId)}`)
          .sort(),
      ).toEqual([
        'approvers: billing/invoice:approve',
        'finance: billing/invoice:read',
        'finance: viewer',
      ]);
      expect(db.t.userRoles.map((ur: any) => role(ur.roleId)).sort()).toEqual([
        'billing/invoice:read',
        'manager',
      ]);
      expect(db.t.userGroups.map((ug: any) => groupName(ug.groupId))).toEqual([
        'approvers',
      ]);
      expect(report.warnings.map((w) => w.message)).toEqual(
        expect.arrayContaining([
          "Group '/finance/approvers': role 'billing/ghost' was not imported, mapping left out",
          "User 'ann': group '/nowhere' was not imported, membership left out",
        ]),
      );
    });
  });

  describe('client scope mappers', () => {
    it('imports group membership and flat realm role mappers with their original switches', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      prisma.realm.create.mockResolvedValue({ id: 'realm-1' });
      prisma.role.findFirst.mockResolvedValue(null);
      prisma.group.findFirst.mockResolvedValue(null);
      prisma.group.create.mockResolvedValue({ id: 'group-1' });
      prisma.clientScope.findFirst.mockResolvedValue(null);
      prisma.clientScope.create.mockResolvedValue({ id: 'scope-1' });
      prisma.client.findFirst.mockResolvedValue(null);
      prisma.client.create.mockResolvedValue({ id: 'client-1' });
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.user.createManyAndReturn.mockResolvedValue([{ id: 'user-1' }]);
      prisma.identityProvider.findFirst.mockResolvedValue(null);
      prisma.identityProvider.create.mockResolvedValue({ id: 'idp-1' });

      const groupsConfig = {
        'full.path': 'false',
        'claim.name': 'groups',
        'id.token.claim': 'true',
        'access.token.claim': 'true',
        'userinfo.token.claim': 'false',
        'introspection.token.claim': 'true',
      };
      const rolesConfig = {
        'claim.name': 'role_names',
        multivalued: 'true',
        'id.token.claim': 'false',
        'userinfo.token.claim': 'true',
      };
      const roleMapper = {
        name: 'role names',
        protocol: 'openid-connect',
        protocolMapper: 'oidc-usermodel-realm-role-mapper',
        config: rolesConfig,
      };
      await service.importRealm(
        {
          ...mockKeycloakExport,
          clientScopes: [
            {
              name: 'groups',
              protocol: 'openid-connect',
              protocolMappers: [
                {
                  name: 'group membership',
                  protocol: 'openid-connect',
                  protocolMapper: 'oidc-group-membership-mapper',
                  config: groupsConfig,
                },
                roleMapper,
                {
                  ...roleMapper,
                  name: 'nested realm roles',
                  config: { 'claim.name': 'realm_access.roles' },
                },
                {
                  ...roleMapper,
                  name: 'prefixed roles',
                  config: {
                    ...rolesConfig,
                    'usermodel.realmRoleMapping.rolePrefix': 'example-',
                  },
                },
                {
                  ...roleMapper,
                  name: 'single role',
                  config: { ...rolesConfig, multivalued: 'false' },
                },
                {
                  name: 'department',
                  protocol: 'openid-connect',
                  protocolMapper: 'oidc-usermodel-attribute-mapper',
                  config: { 'user.attribute': 'department' },
                },
              ],
            },
            { name: 'plain', protocol: 'openid-connect' },
          ],
        },
        {},
      );

      const created = prisma.clientScope.create.mock.calls.map(
        ([arg]: [{ data: Record<string, unknown> }]) => arg.data,
      );
      expect(created).toEqual([
        {
          realmId: 'realm-1',
          name: 'groups',
          description: undefined,
          protocol: 'openid-connect',
          protocolMappers: {
            create: [
              {
                name: 'group membership',
                protocol: 'openid-connect',
                mapperType: 'oidc-group-membership-mapper',
                config: groupsConfig,
              },
              {
                name: 'role names',
                protocol: 'openid-connect',
                mapperType: 'oidc-usermodel-realm-role-mapper',
                config: rolesConfig,
              },
            ],
          },
        },
        {
          realmId: 'realm-1',
          name: 'plain',
          description: undefined,
          protocol: 'openid-connect',
        },
      ]);
    });
  });

  describe('client scope assignments', () => {
    it("assigns a client the realm's client scopes it has in Keycloak, as default or optional", async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      prisma.realm.create.mockResolvedValue({ id: 'realm-1' });
      prisma.role.findFirst.mockResolvedValue(null);
      prisma.group.findFirst.mockResolvedValue(null);
      prisma.group.create.mockResolvedValue({ id: 'group-1' });
      prisma.clientScope.findFirst.mockResolvedValue(null);
      prisma.clientScope.create.mockResolvedValue({ id: 'scope-1' });
      prisma.clientScope.findMany = jest.fn().mockResolvedValue([
        { id: 'scope-groups', name: 'groups' },
        { id: 'scope-custom', name: 'custom-scope' },
      ]);
      prisma.clientDefaultScope = { createMany: jest.fn() };
      prisma.clientOptionalScope = { createMany: jest.fn() };
      prisma.client.findFirst.mockResolvedValue(null);
      prisma.client.create.mockResolvedValue({ id: 'client-1' });
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.user.createManyAndReturn.mockResolvedValue([{ id: 'user-1' }]);
      prisma.identityProvider.findFirst.mockResolvedValue(null);
      prisma.identityProvider.create.mockResolvedValue({ id: 'idp-1' });

      const report = await service.importRealm(
        {
          ...mockKeycloakExport,
          clientScopes: [
            { name: 'groups', protocol: 'openid-connect' },
            { name: 'custom-scope', protocol: 'openid-connect' },
          ],
          clients: [
            {
              clientId: 'app',
              enabled: true,
              // Keycloak's own scopes: the built-in ones need no assignment,
              // and the realm has no `web-origins` scope.
              defaultClientScopes: [
                'web-origins',
                'profile',
                'roles',
                'groups',
              ],
              optionalClientScopes: [
                'offline_access',
                'custom-scope',
                'groups',
              ],
            },
          ],
        },
        {},
      );

      expect(report.errors).toEqual([]);
      expect(prisma.clientScope.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          name: { in: ['web-origins', 'groups', 'custom-scope'] },
        },
        select: { id: true, name: true },
      });
      expect(prisma.clientDefaultScope.createMany).toHaveBeenCalledWith({
        data: [{ clientId: 'client-1', clientScopeId: 'scope-groups' }],
        skipDuplicates: true,
      });
      expect(prisma.clientOptionalScope.createMany).toHaveBeenCalledWith({
        data: [{ clientId: 'client-1', clientScopeId: 'scope-custom' }],
        skipDuplicates: true,
      });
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
