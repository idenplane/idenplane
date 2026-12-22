jest.mock('../crypto/jwk.service.js', () => ({ JwkService: jest.fn() }));

import { WellKnownController } from './well-known.controller.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';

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
  };
}

describe('WellKnownController', () => {
  let controller: WellKnownController;
  let prisma: MockPrismaService;
  let mockJwkService: { publicKeyToJwk: jest.Mock };
  let mockCacheService: ReturnType<typeof createMockCacheService>;

  const realm = {
    id: 'realm-1',
    name: 'test-realm',
    enabled: true,
  } as Realm;

  beforeEach(() => {
    prisma = createMockPrismaService();
    mockJwkService = {
      publicKeyToJwk: jest.fn(),
    };
    mockCacheService = createMockCacheService();
    prisma.realmSigningKey.findMany.mockResolvedValue([]);

    controller = new WellKnownController(
      prisma as any,
      mockJwkService as any,
      mockCacheService as any,
    );
    process.env['BASE_URL'] = 'https://auth.example.com';
  });

  afterEach(() => {
    delete process.env['BASE_URL'];
  });

  describe('discovery', () => {
    it('serves path-inserted metadata only while enabled and only extends master', async () => {
      const saved = process.env;
      const master = { ...realm, name: 'master' };
      try {
        process.env = { ...saved };
        delete process.env['MCP_REMOTE_ENABLED'];
        const off = await controller.discovery(master);
        expect(off.registration_endpoint).toBeUndefined();
        expect(off.scopes_supported).not.toContain('idenplane-mcp:read');
        expect(() => controller.oauthMetadata(master)).toThrow();
        const ordinary = await controller.discovery(realm);
        process.env['MCP_REMOTE_ENABLED'] = 'true';
        await expect(controller.oauthMetadata(realm)).resolves.toEqual(
          ordinary,
        );
        const enabled = await controller.oauthMetadata(master);
        expect(enabled.registration_endpoint).toBe(
          'https://auth.example.com/realms/master/clients-registrations/openid-connect',
        );
        expect(enabled.scopes_supported).toEqual([
          ...off.scopes_supported,
          'idenplane-mcp:read',
          'idenplane-mcp:write',
        ]);
        process.env['MCP_REMOTE_ENABLED'] = 'false';
        await expect(controller.discovery(master)).resolves.toEqual(off);
      } finally {
        process.env = saved;
      }
    });

    it('advertises the response modes supported by the authorization endpoint', async () => {
      const result = await controller.discovery(realm);
      expect(result.response_modes_supported).toEqual([
        'query',
        'fragment',
        'form_post',
      ]);
    });

    it('advertises PAR and signed request objects', async () => {
      const result = await controller.discovery(realm);

      expect(result.pushed_authorization_request_endpoint).toBe(
        'https://auth.example.com/realms/test-realm/protocol/openid-connect/ext/par/request',
      );
      expect(result.require_pushed_authorization_requests).toBe(false);
      expect(result.request_uri_parameter_supported).toBe(true);
      expect(result.request_parameter_supported).toBe(true);
      expect(result.require_signed_request_object).toBe(false);
      expect(result.request_object_signing_alg_values_supported).toEqual([
        'RS256',
        'PS256',
        'ES256',
        'PS384',
        'PS512',
      ]);
    });

    it('says when the realm requires pushed authorization requests', async () => {
      const result = await controller.discovery({
        ...realm,
        requirePushedAuthorizationRequests: true,
      } as Realm);

      expect(result.require_pushed_authorization_requests).toBe(true);
    });

    it('should return an OIDC discovery document with correct issuer', async () => {
      const result = await controller.discovery(realm);

      expect(result.issuer).toBe('https://auth.example.com/realms/test-realm');
    });

    it('should return correct endpoint URLs based on realm name', async () => {
      const result = await controller.discovery(realm);
      const protocolUrl =
        'https://auth.example.com/realms/test-realm/protocol/openid-connect';

      expect(result.token_endpoint).toBe(`${protocolUrl}/token`);
      expect(result.authorization_endpoint).toBe(`${protocolUrl}/auth`);
      expect(result.userinfo_endpoint).toBe(`${protocolUrl}/userinfo`);
      expect(result.jwks_uri).toBe(`${protocolUrl}/certs`);
      expect(result.introspection_endpoint).toBe(
        `${protocolUrl}/token/introspect`,
      );
      expect(result.revocation_endpoint).toBe(`${protocolUrl}/revoke`);
      expect(result.end_session_endpoint).toBe(`${protocolUrl}/logout`);
    });

    it('lists every bundled language in ui_locales_supported when the realm lists none', async () => {
      const result = await controller.discovery({
        ...realm,
        supportedLocales: [],
        defaultLocale: null,
      } as unknown as Realm);

      expect(result.ui_locales_supported).toEqual([
        'en',
        'es',
        'fr',
        'de',
        'pt',
        'zh',
        'ja',
        'ko',
        'ar',
        'ru',
      ]);
    });

    it("lists the realm's supported languages and its default in ui_locales_supported", async () => {
      const result = await controller.discovery({
        ...realm,
        supportedLocales: ['fr-FR', 'ar', 'xx'],
        defaultLocale: 'de',
      } as unknown as Realm);

      expect(result.ui_locales_supported).toEqual(['fr', 'de', 'ar']);
    });

    it('publishes registration_endpoint only where the realm turned registration on', async () => {
      const off = (await controller.discovery(realm)) as Record<
        string,
        unknown
      >;
      expect(off).not.toHaveProperty('registration_endpoint');
      const on = (await controller.discovery({
        ...realm,
        clientRegistrationEnabled: true,
      } as Realm)) as Record<string, unknown>;
      expect(on['registration_endpoint']).toBe(
        'https://auth.example.com/realms/test-realm/clients-registrations/openid-connect',
      );
    });

    it('does not advertise the password grant, removed in 1.0', async () => {
      const result = await controller.discovery(realm);
      expect(result.grant_types_supported).not.toContain('password');
      expect(result.grant_types_supported).not.toContain(
        'urn:ietf:params:oauth:grant-type:mfa-otp',
      );
    });

    it('advertises the token exchange grant', async () => {
      const result = await controller.discovery(realm);
      expect(result.grant_types_supported).toContain(
        'urn:ietf:params:oauth:grant-type:token-exchange',
      );
    });

    it('should include expected supported values', async () => {
      const result = await controller.discovery(realm);

      expect(result.response_types_supported).toEqual(['code']);
      expect(result.grant_types_supported).toContain('authorization_code');
      expect(result.grant_types_supported).toContain('client_credentials');
      expect(result.grant_types_supported).toContain(
        'urn:idenplane:params:oauth:grant-type:api-key',
      );
      expect(result.id_token_signing_alg_values_supported).toEqual(['RS256']);
    });

    it("lists the algorithms of the realm's active keys, RS256 first", async () => {
      prisma.realmSigningKey.findMany.mockResolvedValue([
        { algorithm: 'EdDSA' },
        { algorithm: 'RS256' },
        { algorithm: 'ES256' },
      ]);
      const result = await controller.discovery(realm);
      expect(result.id_token_signing_alg_values_supported).toEqual([
        'RS256',
        'ES256',
        'EdDSA',
      ]);
      expect(prisma.realmSigningKey.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', active: true },
        select: { algorithm: true },
        distinct: ['algorithm'],
      });
    });

    it('advertises private_key_jwt at every client-authenticating endpoint', async () => {
      const result = (await controller.discovery(realm)) as Record<
        string,
        unknown
      >;
      for (const endpoint of ['token', 'introspection', 'revocation']) {
        expect(result[`${endpoint}_endpoint_auth_methods_supported`]).toEqual([
          'client_secret_post',
          'client_secret_basic',
          'private_key_jwt',
          'none',
        ]);
        expect(
          result[`${endpoint}_endpoint_auth_signing_alg_values_supported`],
        ).toEqual(['RS256', 'PS256', 'ES256', 'PS384', 'PS512']);
      }
    });

    it('lists the token scopes of a new client without a scopes service', async () => {
      const result = await controller.discovery(realm);

      expect(result.scopes_supported).toEqual([
        'openid',
        'profile',
        'email',
        'roles',
        'offline_access',
        'groups',
      ]);
      expect(result.claims_supported).toContain('groups');
    });

    it("lists the realm's client scopes in scopes_supported", async () => {
      const scopes = {
        realmScopeNames: jest
          .fn()
          .mockResolvedValue(['openid', 'profile', 'groups', 'orders:read']),
      };
      const withScopes = new WellKnownController(
        prisma as any,
        mockJwkService as any,
        mockCacheService as any,
        undefined,
        scopes as any,
      );

      const result = await withScopes.discovery(realm);

      expect(scopes.realmScopeNames).toHaveBeenCalledWith('realm-1');
      expect(result.scopes_supported).toEqual([
        'openid',
        'profile',
        'groups',
        'orders:read',
      ]);
      expect(result.claims_supported).toContain('groups');
    });

    it('never lists a stored name that client scope names may no longer have', async () => {
      const scopes = {
        realmScopeNames: jest
          .fn()
          .mockResolvedValue([
            'openid',
            '<script>x</script>',
            'legacy name',
            'orders:read',
          ]),
      };
      const withScopes = new WellKnownController(
        prisma as any,
        mockJwkService as any,
        mockCacheService as any,
        undefined,
        scopes as any,
      );

      const result = await withScopes.discovery(realm);

      expect(result.scopes_supported).toEqual(['openid', 'orders:read']);
    });
  });

  describe('WebAuthn metadata', () => {
    it('advertises only WebAuthn endpoints that are served', async () => {
      const result = (await controller.discovery({
        ...realm,
        webAuthnEnabled: true,
      } as Realm)) as Record<string, unknown>;
      const realmUrl = 'https://auth.example.com/realms/test-realm';

      expect(result['webauthn_registration_endpoint']).toBe(
        `${realmUrl}/webauthn/register/options`,
      );
      expect(result['webauthn_authentication_endpoint']).toBe(
        `${realmUrl}/webauthn/authenticate/options`,
      );
      // No spec defines passkey_endpoint in OIDC discovery, and no route
      // served the URL it pointed to.
      expect(result).not.toHaveProperty('passkey_endpoint');
    });
  });

  describe('RFC 8705 metadata', () => {
    const mtlsRealm = { ...realm, mtlsClientAuthEnabled: true } as Realm;
    const make = (mtls: { enabled: boolean; baseUrl?: string } | undefined) =>
      new WellKnownController(
        prisma as any,
        mockJwkService as any,
        mockCacheService as any,
        mtls,
      );

    it('advertises the certificate methods and aliases when both switches are on', async () => {
      const result = (await make({
        enabled: true,
        baseUrl: 'https://mtls.example.com',
      }).discovery(mtlsRealm)) as Record<string, any>;
      expect(result.token_endpoint_auth_methods_supported).toEqual([
        'client_secret_post',
        'client_secret_basic',
        'private_key_jwt',
        'none',
        'tls_client_auth',
        'self_signed_tls_client_auth',
      ]);
      expect(result.mtls_endpoint_aliases).toEqual({
        token_endpoint:
          'https://mtls.example.com/realms/test-realm/protocol/openid-connect/token',
        introspection_endpoint:
          'https://mtls.example.com/realms/test-realm/protocol/openid-connect/token/introspect',
        revocation_endpoint:
          'https://mtls.example.com/realms/test-realm/protocol/openid-connect/revoke',
        userinfo_endpoint:
          'https://mtls.example.com/realms/test-realm/protocol/openid-connect/userinfo',
        device_authorization_endpoint:
          'https://mtls.example.com/realms/test-realm/protocol/openid-connect/auth/device',
        pushed_authorization_request_endpoint:
          'https://mtls.example.com/realms/test-realm/protocol/openid-connect/ext/par/request',
      });
      expect(result.tls_client_certificate_bound_access_tokens).toBe(true);
    });

    it('advertises the methods without aliases when MTLS_BASE_URL is unset', async () => {
      const result = (await make({ enabled: true }).discovery(
        mtlsRealm,
      )) as Record<string, any>;
      expect(result.token_endpoint_auth_methods_supported).toContain(
        'tls_client_auth',
      );
      expect(result).not.toHaveProperty('mtls_endpoint_aliases');
    });

    it.each([
      [
        'MTLS_ENABLED off',
        { enabled: false, baseUrl: 'https://m.example' },
        true,
      ],
      [
        'the realm flag off',
        { enabled: true, baseUrl: 'https://m.example' },
        false,
      ],
      ['no mTLS config', undefined, true],
    ])('advertises nothing with %s', async (_label, mtls, realmFlag) => {
      const result = (await make(mtls).discovery({
        ...realm,
        mtlsClientAuthEnabled: realmFlag,
      } as Realm)) as Record<string, any>;
      expect(result.token_endpoint_auth_methods_supported).toEqual([
        'client_secret_post',
        'client_secret_basic',
        'private_key_jwt',
        'none',
      ]);
      expect(result).not.toHaveProperty('mtls_endpoint_aliases');
      expect(result).not.toHaveProperty(
        'tls_client_certificate_bound_access_tokens',
      );
    });

    it('advertises bound tokens without aliases when MTLS_BASE_URL is unset', async () => {
      const result = (await make({ enabled: true }).discovery(
        mtlsRealm,
      )) as Record<string, any>;
      expect(result.tls_client_certificate_bound_access_tokens).toBe(true);
    });
  });

  describe('certs', () => {
    it('should query active signing keys and return them as JWKS', async () => {
      const signingKeys = [
        { publicKey: 'pk-1', kid: 'kid-1', realmId: 'realm-1', active: true },
        { publicKey: 'pk-2', kid: 'kid-2', realmId: 'realm-1', active: true },
      ];
      prisma.realmSigningKey.findMany.mockResolvedValue(signingKeys);
      mockJwkService.publicKeyToJwk
        .mockResolvedValueOnce({ kty: 'RSA', kid: 'kid-1', n: 'n1', e: 'AQAB' })
        .mockResolvedValueOnce({
          kty: 'RSA',
          kid: 'kid-2',
          n: 'n2',
          e: 'AQAB',
        });

      const result = await controller.certs(realm);

      // The active keys, then the one the rotation schedule published ahead.
      expect(prisma.realmSigningKey.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          OR: [{ active: true }, { activatesAt: { not: null } }],
        },
        orderBy: [{ active: 'desc' }, { createdAt: 'desc' }],
      });
      expect(mockJwkService.publicKeyToJwk).toHaveBeenCalledWith(
        'pk-1',
        'kid-1',
        undefined,
      );
      expect(mockJwkService.publicKeyToJwk).toHaveBeenCalledWith(
        'pk-2',
        'kid-2',
        undefined,
      );
      expect(result).toEqual({
        keys: [
          { kty: 'RSA', kid: 'kid-1', n: 'n1', e: 'AQAB' },
          { kty: 'RSA', kid: 'kid-2', n: 'n2', e: 'AQAB' },
        ],
      });
    });

    it("puts the realm default's current key first", async () => {
      prisma.realmSigningKey.findMany.mockResolvedValue([
        { publicKey: 'pk-ec', kid: 'ec', algorithm: 'ES256', active: true },
        { publicKey: 'pk-rsa', kid: 'rsa', algorithm: 'RS256', active: true },
      ]);
      mockJwkService.publicKeyToJwk.mockImplementation(
        async (_pem: string, kid: string) => ({ kid }),
      );
      expect(await controller.certs(realm)).toEqual({
        keys: [{ kid: 'rsa' }, { kid: 'ec' }],
      });
      mockCacheService.getCachedJWKS.mockResolvedValue(null);
      expect(
        await controller.certs({ ...realm, defaultSigningAlg: 'ES256' }),
      ).toEqual({ keys: [{ kid: 'ec' }, { kid: 'rsa' }] });
    });

    it('should return an empty keys array when no signing keys exist', async () => {
      prisma.realmSigningKey.findMany.mockResolvedValue([]);

      const result = await controller.certs(realm);

      expect(result).toEqual({ keys: [] });
    });
  });
});
