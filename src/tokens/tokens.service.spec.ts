import { lookupsBackedBy } from '../cache/cached-lookups.mock.js';
import {
  UnauthorizedException,
  BadRequestException,
  Logger,
} from '@nestjs/common';

// Mock JwkService and ScopesService modules to avoid importing jose (ESM-only)
jest.mock('../crypto/jwk.service.js', () => ({
  JwkService: jest.fn(),
}));
jest.mock('../scopes/scopes.service.js', () => ({
  ScopesService: jest.fn(),
}));

import { OAuthTokenError } from '../auth/oauth-token-error.js';
import { TokensService } from './tokens.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';
import { CertificateBindingError } from '../mtls/certificate-binding.js';
import { DpopTokenError } from '../dpop/dpop-binding.js';
import { DpopProofError } from '../dpop/dpop-proof.js';
import { ProtocolMapperExecutor } from '../scopes/protocol-mapper.executor.js';

/**
 * The real JwkService returns what was signed; every access token is signed
 * with typ "Bearer". The mocks below give only the claims a test is about, so
 * the access-token type is filled in unless the test sets its own.
 */
const asAccessToken = (verify: jest.Mock) =>
  jest.fn(async (...args: unknown[]) => {
    const payload = (await verify(...args)) as object | undefined;
    return payload && { typ: 'Bearer', ...payload };
  });

describe('TokensService', () => {
  let service: TokensService;
  let prisma: MockPrismaService;
  let recordLoginEvent: jest.Mock;
  let cryptoService: {
    sha256: jest.Mock;
    hashPassword: jest.Mock;
    verifyPassword: jest.Mock;
    generateSecret: jest.Mock;
  };
  let jwkService: {
    verifyJwt: jest.Mock;
    verifyLogoutHint: jest.Mock;
    signJwt: jest.Mock;
  };
  let scopesService: {
    parseAndValidate: jest.Mock;
    getClaimsForScopes: jest.Mock;
    getScopeMappers: jest.Mock;
    groupsForClaim: jest.Mock;
  };
  let customAttributesService: { getOidcClaimsForUser: jest.Mock };
  let certificateResolvers: { bindingActive: jest.Mock };
  let backchannelLogoutService: {
    endedSessions: jest.Mock;
    notifySessionsEnded: jest.Mock;
  };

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

  const mockSigningKey = {
    id: 'key-1',
    realmId: 'realm-1',
    kid: 'kid-1',
    algorithm: 'RS256',
    publicKey: 'public-key-pem',
    privateKey: 'private-key-pem',
    active: true,
    createdAt: new Date(),
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    cryptoService = {
      sha256: jest.fn(),
      hashPassword: jest.fn(),
      verifyPassword: jest.fn(),
      generateSecret: jest.fn(),
    };
    jwkService = {
      verifyJwt: jest.fn(),
      verifyLogoutHint: jest.fn(),
      signJwt: jest.fn(),
    };
    scopesService = {
      parseAndValidate: jest.fn(),
      getClaimsForScopes: jest.fn(),
      getScopeMappers: jest.fn().mockResolvedValue([]),
      groupsForClaim: jest.fn().mockResolvedValue([]),
    };
    const blacklistService = {
      isBlacklisted: jest.fn().mockReturnValue(false),
      blacklistToken: jest.fn(),
    };
    backchannelLogoutService = {
      endedSessions: jest.fn().mockResolvedValue([]),
      notifySessionsEnded: jest.fn(),
    };
    recordLoginEvent = jest.fn().mockResolvedValue(undefined);
    const eventsService = {
      recordLoginEvent,
      recordAdminEvent: jest.fn().mockResolvedValue(undefined),
    };
    customAttributesService = {
      getOidcClaimsForUser: jest.fn().mockResolvedValue({}),
    };

    certificateResolvers = {
      bindingActive: jest.fn().mockResolvedValue(null),
    };
    service = new TokensService(
      lookupsBackedBy(prisma as any) as any,
      prisma as any,
      cryptoService as any,
      { ...jwkService, verifyJwt: asAccessToken(jwkService.verifyJwt) } as any,
      scopesService as any,
      blacklistService as any,
      backchannelLogoutService as any,
      eventsService as any,
      customAttributesService as any,
      certificateResolvers as any,
      new ProtocolMapperExecutor(),
    );
  });

  describe('introspect', () => {
    it('reports an ID token as inactive: it is not an access token', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      prisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'testuser',
        enabled: true,
      });
      jwkService.verifyJwt.mockResolvedValue({
        sub: 'user-1',
        typ: 'ID',
        exp: Math.floor(Date.now() / 1000) + 300,
      });

      await expect(
        service.introspect(mockRealm, 'demo.id.token'),
      ).resolves.toEqual({ active: false });
    });

    it('should return active=true with claims for a valid token', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      prisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'testuser',
        enabled: true,
      });
      jwkService.verifyJwt.mockResolvedValue({
        sub: 'user-1',
        iss: 'https://idenplane/realm-1',
        aud: 'my-app',
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        scope: 'openid profile',
        preferred_username: 'testuser',
        email: 'test@example.com',
        realm_access: { roles: ['admin'] },
        resource_access: {},
      });

      const result = await service.introspect(mockRealm, 'valid-jwt-token');

      expect(result.active).toBe(true);
      expect(result.sub).toBe('user-1');
      expect(result.iss).toBe('https://idenplane/realm-1');
      expect(result.aud).toBe('my-app');
      expect(result.scope).toBe('openid profile');
      expect(result.preferred_username).toBe('testuser');
      expect(result.email).toBe('test@example.com');
      expect(result.realm_access).toEqual({ roles: ['admin'] });
    });

    describe('the groups claim of a group membership mapper', () => {
      const groupMapper = (config: Record<string, unknown> = {}) => ({
        id: 'mapper-groups',
        clientScopeId: 'scope-groups',
        name: 'groups',
        protocol: 'openid-connect',
        mapperType: 'oidc-group-membership-mapper',
        config: { 'claim.name': 'groups', 'full.path': 'true', ...config },
      });

      beforeEach(() => {
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        prisma.user.findUnique.mockResolvedValue({
          id: 'user-1',
          username: 'testuser',
          enabled: true,
        });
        jwkService.verifyJwt.mockResolvedValue({
          sub: 'user-1',
          azp: 'my-app',
          exp: Math.floor(Date.now() / 1000) + 300,
          scope: 'openid groups',
        });
        scopesService.groupsForClaim.mockResolvedValue([
          { name: 'backend', path: '/engineering/backend' },
        ]);
      });

      it("adds the user's current groups for a mapper of the token's scopes", async () => {
        scopesService.getScopeMappers.mockResolvedValue([
          groupMapper(),
          {
            ...groupMapper({ 'claim.name': 'hardcoded' }),
            mapperType: 'oidc-hardcoded-claim-mapper',
            config: { 'claim.name': 'tenant', 'claim.value': 'acme' },
          },
        ]);
        const result = await service.introspect(mockRealm, 'valid-jwt-token');
        expect(result).toMatchObject({
          active: true,
          sub: 'user-1',
          groups: ['/engineering/backend'],
        });
        // Only the group membership mapper adds a claim to introspection.
        expect(result).not.toHaveProperty('tenant');
        expect(scopesService.getScopeMappers).toHaveBeenCalledWith(
          ['openid', 'groups'],
          'realm-1',
        );
        expect(scopesService.groupsForClaim).toHaveBeenCalledWith(
          'realm-1',
          'user-1',
        );
      });

      it('adds nothing with introspection.token.claim off, and does not read the groups', async () => {
        scopesService.getScopeMappers.mockResolvedValue([
          groupMapper({ 'introspection.token.claim': 'false' }),
        ]);
        const result = await service.introspect(mockRealm, 'valid-jwt-token');
        expect(result.active).toBe(true);
        expect(result).not.toHaveProperty('groups');
        expect(scopesService.groupsForClaim).not.toHaveBeenCalled();
      });

      it('never replaces a member of the response, whatever the claim name', async () => {
        scopesService.getScopeMappers.mockResolvedValue([
          groupMapper({ 'claim.name': 'active' }),
          { ...groupMapper({ 'claim.name': 'username' }), name: 'g2' },
          { ...groupMapper({ 'claim.name': 'sub' }), name: 'g3' },
        ]);
        const result = await service.introspect(mockRealm, 'valid-jwt-token');
        expect(result.active).toBe(true);
        expect(result.username).toBe('testuser');
        expect(result.sub).toBe('user-1');
      });

      it('answers without the claim when the mappers cannot be loaded', async () => {
        scopesService.getScopeMappers.mockRejectedValue(new Error('db down'));
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        try {
          const result = await service.introspect(mockRealm, 'valid-jwt-token');
          expect(result.active).toBe(true);
          expect(result).not.toHaveProperty('groups');
        } finally {
          warn.mockRestore();
        }
      });
    });

    it('reports token_type and cnf.jkt for a DPoP-bound token (RFC 9449 §6.2)', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      prisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'testuser',
        enabled: true,
      });
      jwkService.verifyJwt.mockResolvedValue({
        sub: 'user-1',
        exp: Math.floor(Date.now() / 1000) + 300,
        cnf: { jkt: 'jkt-1' },
      });

      const result = await service.introspect(mockRealm, 'bound-token');

      expect(result).toMatchObject({
        active: true,
        token_type: 'DPoP',
        cnf: { jkt: 'jkt-1' },
      });
    });

    it('reports token_type Bearer for an unbound token', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      prisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'testuser',
        enabled: true,
      });
      jwkService.verifyJwt.mockResolvedValue({
        sub: 'user-1',
        exp: Math.floor(Date.now() / 1000) + 300,
      });

      const result = await service.introspect(mockRealm, 'plain-token');

      expect(result).toMatchObject({ active: true, token_type: 'Bearer' });
      expect(result).not.toHaveProperty('cnf', expect.anything());
    });

    describe('client_credentials token of a client without a service account', () => {
      const clientToken = () => ({
        sub: 'client-db-id',
        azp: 'backend',
        aud: 'backend',
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
      });

      beforeEach(() => {
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        prisma.user.findUnique.mockResolvedValue(null);
        jwkService.verifyJwt.mockResolvedValue(clientToken());
      });

      it.each([undefined, ''])(
        'is active without returning an empty scope (scope: %s)',
        async (scope) => {
          jwkService.verifyJwt.mockResolvedValue({ ...clientToken(), scope });
          prisma.client.findUnique.mockResolvedValue({
            id: 'client-db-id',
            clientId: 'backend',
            enabled: true,
          });

          const result = await service.introspect(mockRealm, 'client-token');

          expect(result).toMatchObject({
            active: true,
            client_id: 'backend',
          });
          expect(result).not.toHaveProperty('scope');
        },
      );

      it('is inactive once the client is disabled', async () => {
        prisma.client.findUnique.mockResolvedValue({
          id: 'client-db-id',
          clientId: 'backend',
          enabled: false,
        });

        await expect(
          service.introspect(mockRealm, 'client-token'),
        ).resolves.toEqual({ active: false });
      });

      it('is inactive when the subject is neither a user nor that client', async () => {
        prisma.client.findUnique.mockResolvedValue({
          id: 'another-client',
          clientId: 'backend',
          enabled: true,
        });

        await expect(
          service.introspect(mockRealm, 'client-token'),
        ).resolves.toEqual({ active: false });
      });
    });

    describe('token of an NHI identity (API_KEY, JWT or OAUTH credential)', () => {
      const token = (over: Record<string, unknown> = {}) => ({
        sub: 'nhi:nhi-1',
        azp: 'nhi:nhi-1',
        client_id: 'nhi:nhi-1',
        aud: 'nhi:nhi-1',
        scope: 'orders:read',
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        nhi_cid: 'cred-1',
        ...over,
      });
      const liveCredential = (over: Record<string, unknown> = {}) => ({
        enabled: true,
        revoked: false,
        expiresAt: null,
        certNotBefore: null,
        certNotAfter: null,
        supersededById: null,
        rotationGraceUntil: null,
        nhiIdentity: { enabled: true, lifecycleStatus: 'ACTIVE' },
        ...over,
      });

      beforeEach(() => {
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        prisma.client.findUnique.mockResolvedValue(null);
      });

      it('is active while its credential authenticates, without a user lookup', async () => {
        jwkService.verifyJwt.mockResolvedValue(token());
        prisma.nhiCredential.findFirst.mockResolvedValue(liveCredential());

        const result = await service.introspect(mockRealm, 'nhi-token');

        expect(result).toMatchObject({
          active: true,
          sub: 'nhi:nhi-1',
          client_id: 'nhi:nhi-1',
          scope: 'orders:read',
        });
        expect(prisma.nhiCredential.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              id: 'cred-1',
              realmId: mockRealm.id,
              nhiIdentityId: 'nhi-1',
            },
          }),
        );
        expect(prisma.user.findUnique).not.toHaveBeenCalled();
      });

      it.each([
        ['the credential is revoked', liveCredential({ revoked: true })],
        ['the credential is disabled', liveCredential({ enabled: false })],
        [
          'the credential has expired',
          liveCredential({ expiresAt: new Date(Date.now() - 1000) }),
        ],
        [
          'the identity is suspended',
          liveCredential({
            nhiIdentity: { enabled: true, lifecycleStatus: 'SUSPENDED' },
          }),
        ],
        ['the credential is gone', null],
      ])('is inactive once %s', async (_n, row) => {
        jwkService.verifyJwt.mockResolvedValue(token());
        prisma.nhiCredential.findFirst.mockResolvedValue(row);
        await expect(
          service.introspect(mockRealm, 'nhi-token'),
        ).resolves.toEqual({ active: false });
      });

      it('is inactive without nhi_cid', async () => {
        jwkService.verifyJwt.mockResolvedValue(token({ nhi_cid: undefined }));
        await expect(
          service.introspect(mockRealm, 'nhi-token'),
        ).resolves.toEqual({ active: false });
        expect(prisma.nhiCredential.findFirst).not.toHaveBeenCalled();
      });

      it("an OAUTH token is active while the identity's client is enabled", async () => {
        jwkService.verifyJwt.mockResolvedValue(
          token({
            azp: 'nhi-worker',
            client_id: 'nhi-worker',
            aud: 'nhi-worker',
          }),
        );
        prisma.nhiCredential.findFirst.mockResolvedValue(liveCredential());
        prisma.client.findUnique.mockResolvedValue({
          id: 'c-1',
          clientId: 'nhi-worker',
          enabled: true,
          nhiIdentityId: 'nhi-1',
        });
        await expect(
          service.introspect(mockRealm, 'nhi-token'),
        ).resolves.toMatchObject({ active: true, client_id: 'nhi-worker' });

        prisma.client.findUnique.mockResolvedValue({
          id: 'c-1',
          clientId: 'nhi-worker',
          enabled: false,
          nhiIdentityId: 'nhi-1',
        });
        await expect(
          service.introspect(mockRealm, 'nhi-token'),
        ).resolves.toEqual({ active: false });
      });

      it('is inactive when azp names a client of another identity', async () => {
        jwkService.verifyJwt.mockResolvedValue(token({ azp: 'nhi-other' }));
        prisma.nhiCredential.findFirst.mockResolvedValue(liveCredential());
        prisma.client.findUnique.mockResolvedValue({
          id: 'c-2',
          clientId: 'nhi-other',
          enabled: true,
          nhiIdentityId: 'nhi-2',
        });
        await expect(
          service.introspect(mockRealm, 'nhi-token'),
        ).resolves.toEqual({ active: false });
      });

      it('reports the resource servers it was issued for as aud', async () => {
        jwkService.verifyJwt.mockResolvedValue(
          token({ aud: 'https://api.example.com' }),
        );
        prisma.nhiCredential.findFirst.mockResolvedValue(liveCredential());
        await expect(
          service.introspect(mockRealm, 'nhi-token'),
        ).resolves.toMatchObject({
          active: true,
          aud: 'https://api.example.com',
          client_id: 'nhi:nhi-1',
        });
      });
    });

    describe('token of a service account API key', () => {
      const token = (over: Record<string, unknown> = {}) => ({
        sub: 'service-account:sa-1',
        azp: 'service-account:sa-1',
        client_id: 'service-account:sa-1',
        aud: 'https://api.example.com',
        scope: 'orders:read',
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        api_key_id: 'key-1',
        ...over,
      });
      const liveKey = (over: Record<string, unknown> = {}) => ({
        revoked: false,
        expiresAt: null,
        serviceAccount: { enabled: true },
        ...over,
      });

      beforeEach(() => {
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        prisma.client.findUnique.mockResolvedValue(null);
      });

      it('is active while its key works, without a user lookup', async () => {
        jwkService.verifyJwt.mockResolvedValue(token());
        prisma.apiKey.findFirst.mockResolvedValue(liveKey());

        await expect(
          service.introspect(mockRealm, 'sa-token'),
        ).resolves.toMatchObject({
          active: true,
          sub: 'service-account:sa-1',
          client_id: 'service-account:sa-1',
          aud: 'https://api.example.com',
          scope: 'orders:read',
        });
        expect(prisma.apiKey.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              id: 'key-1',
              serviceAccountId: 'sa-1',
              serviceAccount: { realmId: mockRealm.id },
            },
          }),
        );
        expect(prisma.user.findUnique).not.toHaveBeenCalled();
      });

      it.each([
        ['the key is revoked', liveKey({ revoked: true })],
        [
          'the key has expired',
          liveKey({ expiresAt: new Date(Date.now() - 1000) }),
        ],
        [
          'the service account is disabled',
          liveKey({ serviceAccount: { enabled: false } }),
        ],
        ['the key is gone (or of another realm)', null],
      ])('is inactive once %s', async (_n, row) => {
        jwkService.verifyJwt.mockResolvedValue(token());
        prisma.apiKey.findFirst.mockResolvedValue(row);
        await expect(
          service.introspect(mockRealm, 'sa-token'),
        ).resolves.toEqual({ active: false });
      });

      it('is inactive without api_key_id, or with an azp that is not the service account', async () => {
        jwkService.verifyJwt.mockResolvedValue(
          token({ api_key_id: undefined }),
        );
        await expect(
          service.introspect(mockRealm, 'sa-token'),
        ).resolves.toEqual({ active: false });
        expect(prisma.apiKey.findFirst).not.toHaveBeenCalled();

        prisma.apiKey.findFirst.mockResolvedValue(liveKey());
        jwkService.verifyJwt.mockResolvedValue(token({ azp: 'some-client' }));
        await expect(
          service.introspect(mockRealm, 'sa-token'),
        ).resolves.toEqual({ active: false });
      });
    });

    describe('token of an NHI-backed client (RFC 8705 NHI binding)', () => {
      const nhiToken = (cnf: unknown = { 'x5t#S256': 'thumb' }) => ({
        sub: 'client-db-id',
        azp: 'device',
        aud: 'device',
        scope: 'openid',
        exp: Math.floor(Date.now() / 1000) + 300,
        iat: Math.floor(Date.now() / 1000),
        ...(cnf ? { cnf } : {}),
        nhi_cid: 'cred-1',
        nhi_crt: { iss: '2.5.4.3=ca', sn: '1a' },
      });
      const nhiClient = {
        id: 'client-db-id',
        clientId: 'device',
        enabled: true,
        nhiIdentityId: 'nhi-1',
      };

      beforeEach(() => {
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        prisma.client.findUnique.mockResolvedValue(nhiClient);
      });

      it('skips the user lookup and is active while the binding holds', async () => {
        jwkService.verifyJwt.mockResolvedValue(nhiToken());
        certificateResolvers.bindingActive.mockResolvedValue(true);

        const result = await service.introspect(mockRealm, 'nhi-token');

        expect(result).toMatchObject({
          active: true,
          client_id: 'device',
          cnf: { 'x5t#S256': 'thumb' },
        });
        expect(prisma.user.findUnique).not.toHaveBeenCalled();
        expect(certificateResolvers.bindingActive).toHaveBeenCalledWith({
          realm: mockRealm,
          client: nhiClient,
          x5tS256: 'thumb',
          claims: {
            nhi_cid: 'cred-1',
            nhi_crt: { iss: '2.5.4.3=ca', sn: '1a' },
          },
        });
      });

      it.each([
        ['the binding no longer holds', false],
        ['no resolver knows the client (fail closed)', null],
      ])('is inactive when %s', async (_n, answer) => {
        jwkService.verifyJwt.mockResolvedValue(nhiToken());
        certificateResolvers.bindingActive.mockResolvedValue(answer);
        await expect(
          service.introspect(mockRealm, 'nhi-token'),
        ).resolves.toEqual({ active: false });
      });

      it('asks with no thumbprint for a token without cnf', async () => {
        jwkService.verifyJwt.mockResolvedValue(nhiToken(null));
        certificateResolvers.bindingActive.mockResolvedValue(false);
        await service.introspect(mockRealm, 'nhi-token');
        expect(
          certificateResolvers.bindingActive.mock.calls[0][0].x5tS256,
        ).toBeNull();
      });

      it('is inactive once the client is disabled or the subject is not the client', async () => {
        certificateResolvers.bindingActive.mockResolvedValue(true);
        jwkService.verifyJwt.mockResolvedValue(nhiToken());
        prisma.client.findUnique.mockResolvedValue({
          ...nhiClient,
          enabled: false,
        });
        await expect(
          service.introspect(mockRealm, 'nhi-token'),
        ).resolves.toEqual({ active: false });
        prisma.client.findUnique.mockResolvedValue({
          ...nhiClient,
          id: 'other',
        });
        await expect(
          service.introspect(mockRealm, 'nhi-token'),
        ).resolves.toEqual({ active: false });
        expect(certificateResolvers.bindingActive).not.toHaveBeenCalled();
      });
    });

    it('should return active=false when no signing key exists', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(null);

      const result = await service.introspect(mockRealm, 'some-token');

      expect(result).toEqual({ active: false });
    });

    it('should return active=false for an expired or invalid token', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockRejectedValue(new Error('Token expired'));

      const result = await service.introspect(mockRealm, 'expired-token');

      expect(result).toEqual({ active: false });
    });

    it('should return active=false when verification throws (revoked/tampered)', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockRejectedValue(new Error('Invalid signature'));

      const result = await service.introspect(mockRealm, 'tampered-token');

      expect(result).toEqual({ active: false });
    });

    it('should return active=true for a valid opaque refresh token (RFC 7662)', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockRejectedValue(new Error('not a JWT'));
      cryptoService.sha256.mockReturnValue('rt-hash');
      prisma.refreshToken.findUnique.mockResolvedValue({
        tokenHash: 'rt-hash',
        revoked: false,
        expiresAt: new Date(Date.now() + 1_800_000),
        createdAt: new Date(Date.now() - 1_000),
        scope: 'openid profile',
        clientId: 'my-app',
        session: {
          user: {
            id: 'user-1',
            username: 'testuser',
            enabled: true,
            realmId: 'realm-1',
          },
        },
      });

      const result = await service.introspect(
        mockRealm,
        'opaque-refresh-token',
      );

      expect(result.active).toBe(true);
      expect((result as Record<string, unknown>).token_type).toBe(
        'refresh_token',
      );
      expect(result.sub).toBe('user-1');
      expect((result as Record<string, unknown>).client_id).toBe('my-app');
      expect((result as Record<string, unknown>).azp).toBe('my-app');
      expect(result.scope).toBe('openid profile');
      expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: 'rt-hash' },
        include: { session: { include: { user: true } } },
      });
    });

    it('omits the empty scope of an active refresh token', async () => {
      jwkService.verifyJwt.mockRejectedValue(new Error('not a JWT'));
      prisma.refreshToken.findUnique.mockResolvedValue({
        expiresAt: new Date(Date.now() + 1_800_000),
        createdAt: new Date(),
        scope: '',
        clientId: 'my-app',
        session: {
          user: { id: 'user-1', enabled: true, realmId: mockRealm.id },
        },
      });

      const result = await service.introspect(
        mockRealm,
        'opaque-refresh-token',
      );
      expect(result).toMatchObject({
        active: true,
        token_type: 'refresh_token',
      });
      expect(result).not.toHaveProperty('scope');
    });

    it('should return active=false for a revoked refresh token', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockRejectedValue(new Error('not a JWT'));
      cryptoService.sha256.mockReturnValue('rt-hash');
      prisma.refreshToken.findUnique.mockResolvedValue({
        revoked: true,
        expiresAt: new Date(Date.now() + 1_800_000),
        createdAt: new Date(),
        session: {
          user: {
            id: 'user-1',
            username: 'u',
            enabled: true,
            realmId: 'realm-1',
          },
        },
      });

      const result = await service.introspect(mockRealm, 'revoked-rt');

      expect(result).toEqual({ active: false });
    });
  });

  describe('validatePostLogoutRedirectUri', () => {
    const registeredUri = 'https://app.example.com/after-logout';

    beforeEach(() => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyLogoutHint.mockResolvedValue({
        typ: 'ID',
        azp: 'my-app',
        exp: 1,
      });
      prisma.client.findUnique.mockResolvedValue({
        enabled: true,
        redirectUris: ['https://app.example.com/callback'],
        postLogoutRedirectUris: [registeredUri],
      });
    });

    it('allows the issuer with a legacy trailing BASE_URL slash for an ID token hint', async () => {
      await service.validatePostLogoutRedirectUri(
        mockRealm,
        registeredUri,
        'id-token-hint',
      );

      const baseUrl = process.env['BASE_URL'] ?? 'http://localhost:3000';
      expect(jwkService.verifyLogoutHint).toHaveBeenCalledWith(
        'id-token-hint',
        mockSigningKey.publicKey,
        mockSigningKey.algorithm,
        [
          `${baseUrl}/realms/${mockRealm.name}`,
          `${baseUrl}//realms/${mockRealm.name}`,
        ],
      );
    });

    it('refuses an access token as a logout hint', async () => {
      jwkService.verifyLogoutHint.mockResolvedValue({
        typ: 'Bearer',
        azp: 'my-app',
      });

      await expect(
        service.validatePostLogoutRedirectUri(
          mockRealm,
          registeredUri,
          'access-token',
        ),
      ).rejects.toThrow('id_token_hint or client_id is required');
      expect(prisma.client.findUnique).not.toHaveBeenCalled();
    });

    it('accepts a registered URI with only client_id', async () => {
      await expect(
        service.validatePostLogoutRedirectUri(
          mockRealm,
          registeredUri,
          undefined,
          'my-app',
        ),
      ).resolves.toBeUndefined();
      expect(prisma.client.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            realmId_clientId: { realmId: mockRealm.id, clientId: 'my-app' },
          },
        }),
      );
    });

    it('rejects an unregistered URI with only client_id', async () => {
      await expect(
        service.validatePostLogoutRedirectUri(
          mockRealm,
          'https://app.example.com/unregistered',
          undefined,
          'my-app',
        ),
      ).rejects.toThrow(
        'post_logout_redirect_uri is not valid for this client',
      );
    });

    it('rejects an unknown client_id', async () => {
      prisma.client.findUnique.mockResolvedValue(null);

      await expect(
        service.validatePostLogoutRedirectUri(
          mockRealm,
          registeredUri,
          undefined,
          'unknown-app',
        ),
      ).rejects.toThrow('Invalid logout request');
    });

    it('rejects a disabled client_id', async () => {
      prisma.client.findUnique.mockResolvedValue({ enabled: false });

      await expect(
        service.validatePostLogoutRedirectUri(
          mockRealm,
          registeredUri,
          undefined,
          'my-app',
        ),
      ).rejects.toThrow('Invalid logout request');
    });

    it('requires id_token_hint or client_id', async () => {
      await expect(
        service.validatePostLogoutRedirectUri(mockRealm, registeredUri),
      ).rejects.toThrow(
        'id_token_hint or client_id is required when post_logout_redirect_uri is specified',
      );
    });

    it('accepts a client_id matching the verified hint', async () => {
      await expect(
        service.validatePostLogoutRedirectUri(
          mockRealm,
          registeredUri,
          'id-token-hint',
          'my-app',
        ),
      ).resolves.toBeUndefined();
    });

    it('rejects a client_id differing from the verified hint', async () => {
      await expect(
        service.validatePostLogoutRedirectUri(
          mockRealm,
          registeredUri,
          'id-token-hint',
          'other-app',
        ),
      ).rejects.toThrow('Invalid logout request');
      expect(prisma.client.findUnique).not.toHaveBeenCalled();
    });

    it('uses client_id when the hint cannot be verified', async () => {
      jwkService.verifyLogoutHint.mockRejectedValue(new Error('Invalid token'));

      await expect(
        service.validatePostLogoutRedirectUri(
          mockRealm,
          registeredUri,
          'id-token-hint',
          'my-app',
        ),
      ).resolves.toBeUndefined();
    });

    it('validates against the client postLogoutRedirectUris when present', async () => {
      await expect(
        service.validatePostLogoutRedirectUri(
          mockRealm,
          'https://app.example.com/after-logout',
          'id-token-hint',
        ),
      ).resolves.toBeUndefined();
    });

    it('does not accept an auth redirectUri as post-logout when the dedicated list is set', async () => {
      await expect(
        service.validatePostLogoutRedirectUri(
          mockRealm,
          'https://app.example.com/callback',
          'id-token-hint',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('falls back to redirectUris when postLogoutRedirectUris is empty', async () => {
      prisma.client.findUnique.mockResolvedValue({
        enabled: true,
        redirectUris: ['https://app.example.com/callback'],
        postLogoutRedirectUris: [],
      });

      await expect(
        service.validatePostLogoutRedirectUri(
          mockRealm,
          'https://app.example.com/callback',
          'id-token-hint',
        ),
      ).resolves.toBeUndefined();
    });

    it('rejects a uri that matches neither list', async () => {
      await expect(
        service.validatePostLogoutRedirectUri(
          mockRealm,
          'https://evil.example.com/steal',
          'id-token-hint',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('revoke', () => {
    it('should revoke an existing refresh token', async () => {
      const tokenHash = 'hashed-token';
      cryptoService.sha256.mockReturnValue(tokenHash);
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-1',
        sessionId: 'session-1',
        tokenHash,
        revoked: false,
      });
      prisma.refreshToken.update.mockResolvedValue({});

      await service.revoke(mockRealm, 'refresh-token-value', 'refresh_token');

      expect(cryptoService.sha256).toHaveBeenCalledWith('refresh-token-value');
      expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash },
      });
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { sessionId: 'session-1', rotatedAt: { not: null } },
        data: { rotatedAt: null },
      });
      expect(prisma.refreshToken.update).toHaveBeenCalledWith({
        where: { id: 'rt-1' },
        data: { revoked: true, rotatedAt: null },
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('should be a no-op when the refresh token does not exist', async () => {
      cryptoService.sha256.mockReturnValue('nonexistent-hash');
      prisma.refreshToken.findUnique.mockResolvedValue(null);

      await service.revoke(mockRealm, 'unknown-token', 'refresh_token');

      expect(prisma.refreshToken.update).not.toHaveBeenCalled();
    });

    it('should attempt refresh token revocation when tokenTypeHint is not provided', async () => {
      cryptoService.sha256.mockReturnValue('some-hash');
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-2',
        tokenHash: 'some-hash',
        revoked: false,
      });
      prisma.refreshToken.update.mockResolvedValue({});

      await service.revoke(mockRealm, 'some-token');

      expect(prisma.refreshToken.update).toHaveBeenCalledWith({
        where: { id: 'rt-2' },
        data: { revoked: true, rotatedAt: null },
      });
    });

    it('should attempt to blacklist an access token by jti', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue({
        jti: 'token-jti-1',
        exp: Math.floor(Date.now() / 1000) + 300,
      });

      await service.revoke(mockRealm, 'access-token', 'access_token');

      expect(prisma.refreshToken.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('userinfo', () => {
    it.each([
      ['an ID token', 'ID'],
      ['an admin token', 'admin'],
      ['a token with no typ', undefined],
    ])('refuses %s: only an access token reads userinfo', async (_, typ) => {
      jwkService.verifyJwt.mockResolvedValue({ sub: 'user-1', typ });
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      prisma.user.findUnique.mockResolvedValue(mockUser);
      await expect(
        service.userinfo(mockRealm as any, 'demo.jwt.token'),
      ).rejects.toThrow('Invalid access token');
    });

    const mockUser = {
      id: 'user-1',
      username: 'testuser',
      email: 'test@example.com',
      emailVerified: true,
      firstName: 'Test',
      lastName: 'User',
      enabled: true,
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    };

    beforeEach(() => {
      // The user's grants are read along with the attribute claims.
      prisma.userRole.findMany.mockResolvedValue([]);
      prisma.userGroup.findMany.mockResolvedValue([]);
    });

    it('should return scope-filtered claims for a valid token', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue({
        sub: 'user-1',
        scope: 'openid profile email',
      });
      prisma.user.findUnique.mockResolvedValue(mockUser);
      scopesService.parseAndValidate.mockReturnValue([
        'openid',
        'profile',
        'email',
      ]);
      scopesService.getClaimsForScopes.mockReturnValue(
        new Set([
          'sub',
          'preferred_username',
          'given_name',
          'family_name',
          'name',
          'email',
          'email_verified',
        ]),
      );

      const result = await service.userinfo(mockRealm, 'valid-access-token');

      expect(result).toBeDefined();
      expect(prisma.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'user-1' } }),
      );
      expect(scopesService.getClaimsForScopes).toHaveBeenCalledWith([
        'openid',
        'profile',
        'email',
      ]);
    });

    describe('DPoP-bound tokens (RFC 9449 §7)', () => {
      const JKT = '0ZcOCORZNYy-DWpqq30jZyJGHTN0d2HglBV3uiguA4I';
      let dpop: { verify: jest.Mock };
      const presentation = (scheme: 'Bearer' | 'DPoP') => ({
        scheme,
        proof: 'eyJ.proof.sig',
        method: 'GET',
      });

      beforeEach(() => {
        dpop = { verify: jest.fn().mockResolvedValue({ jkt: JKT }) };
        (service as any).dpop = dpop;
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        prisma.user.findUnique.mockResolvedValue(mockUser);
        scopesService.getClaimsForScopes.mockReturnValue(new Set(['sub']));
      });

      const bound = () =>
        jwkService.verifyJwt.mockResolvedValue({
          sub: 'user-1',
          scope: 'openid',
          cnf: { jkt: JKT },
        });

      it('answers a bound token sent with the DPoP scheme and a proof of its key', async () => {
        bound();
        await expect(
          service.userinfo(mockRealm, 'tok', null, presentation('DPoP')),
        ).resolves.toMatchObject({ sub: 'user-1' });
        expect(dpop.verify).toHaveBeenCalledWith(
          mockRealm,
          presentation('DPoP'),
          {
            path: '/realms/test-realm/protocol/openid-connect/userinfo',
            accessToken: 'tok',
          },
        );
      });

      it('refuses a bound token sent as Bearer, with a DPoP challenge', async () => {
        bound();
        const err = await service
          .userinfo(mockRealm, 'tok', null, presentation('Bearer'))
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(DpopTokenError);
        expect((err as DpopTokenError).wwwAuthenticate).toMatch(
          /^DPoP error="invalid_token"/,
        );
        expect(dpop.verify).not.toHaveBeenCalled();
      });

      it('refuses a proof signed with another key', async () => {
        bound();
        dpop.verify.mockResolvedValue({ jkt: 'another-key' });
        const err = await service
          .userinfo(mockRealm, 'tok', null, presentation('DPoP'))
          .catch((e: unknown) => e);
        expect((err as DpopTokenError).error).toBe('invalid_dpop_proof');
      });

      it('refuses an invalid proof (wrong ath, replay, ...) as invalid_dpop_proof', async () => {
        bound();
        dpop.verify.mockRejectedValue(new DpopProofError('ath'));
        const err = await service
          .userinfo(mockRealm, 'tok', null, presentation('DPoP'))
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(DpopTokenError);
        expect((err as DpopTokenError).getStatus()).toBe(401);
        expect((err as DpopTokenError).error).toBe('invalid_dpop_proof');
      });

      it('refuses an unbound token sent with the DPoP scheme', async () => {
        jwkService.verifyJwt.mockResolvedValue({ sub: 'user-1' });
        const err = await service
          .userinfo(mockRealm, 'tok', null, presentation('DPoP'))
          .catch((e: unknown) => e);
        expect((err as DpopTokenError).error).toBe('invalid_token');
      });
    });

    it("runs the UserInfo mappers of the token's own client scopes too", async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue({
        sub: 'user-1',
        scope: 'openid orders:read',
      });
      prisma.user.findUnique.mockResolvedValue(mockUser);
      scopesService.getClaimsForScopes.mockReturnValue(new Set(['sub']));

      await service.userinfo(mockRealm, 'valid-access-token');

      expect(scopesService.getScopeMappers).toHaveBeenCalledWith(
        ['openid', 'orders:read'],
        mockRealm.id,
      );
    });

    it.each([undefined, '', 'leave.read'])(
      'returns the service account subject without adding openid (scope: %s)',
      async (scope) => {
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        jwkService.verifyJwt.mockResolvedValue({ sub: mockUser.id, scope });
        prisma.user.findUnique.mockResolvedValue(mockUser);
        scopesService.getClaimsForScopes.mockReturnValue(new Set());

        await expect(service.userinfo(mockRealm, 'token')).resolves.toEqual({
          sub: mockUser.id,
        });
        expect(scopesService.getScopeMappers).toHaveBeenCalledWith(
          scope ? [scope] : [],
          mockRealm.id,
        );
      },
    );

    it.each([undefined, ''])(
      'keeps the openid fallback for a user session (scope: %s)',
      async (scope) => {
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        prisma.session.findUnique = jest
          .fn()
          .mockResolvedValue({ id: 'session-1' });
        jwkService.verifyJwt.mockResolvedValue({
          sub: 'user-1',
          sid: 'session-1',
          scope,
        });
        prisma.user.findUnique.mockResolvedValue(mockUser);
        scopesService.parseAndValidate.mockReturnValue([]);
        scopesService.getClaimsForScopes.mockReturnValue(
          new Set(['sub', 'preferred_username']),
        );

        await service.userinfo(mockRealm, 'token-no-scopes');

        expect(scopesService.getClaimsForScopes).toHaveBeenCalledWith([
          'openid',
        ]);
      },
    );

    it('should throw OAuthTokenError when no signing key exists', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(null);

      await expect(service.userinfo(mockRealm, 'some-token')).rejects.toThrow(
        OAuthTokenError,
      );
    });

    it.each(['Bearer', 'DPoP'] as const)(
      'challenges an expired %s token with invalid_token',
      async (scheme) => {
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        jwkService.verifyJwt.mockRejectedValue(new Error('Token expired'));

        await expect(
          service.userinfo(mockRealm, 'expired-token', null, {
            scheme,
            method: 'GET',
          }),
        ).rejects.toMatchObject({
          wwwAuthenticate: `${scheme} error="invalid_token", error_description="Invalid access token"`,
          response: {
            error: 'invalid_token',
            error_description: 'Invalid access token',
          },
          status: 401,
        });
      },
    );

    it('should throw OAuthTokenError when user is not found', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue({ sub: 'deleted-user' });
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.userinfo(mockRealm, 'valid-token')).rejects.toThrow(
        OAuthTokenError,
      );
    });

    describe('protocol mappers', () => {
      const claim = (name: string, value: string, targets = {}) => ({
        id: `mapper-${name}`,
        clientScopeId: 'scope-profile',
        protocol: 'openid-connect',
        mapperType: 'oidc-hardcoded-claim-mapper',
        name,
        config: { 'claim.name': name, 'claim.value': value, ...targets },
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      beforeEach(() => {
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        jwkService.verifyJwt.mockResolvedValue({
          sub: 'user-1',
          azp: 'web-app',
          scope: 'openid profile',
        });
        prisma.user.findUnique.mockResolvedValue(mockUser);
        scopesService.parseAndValidate.mockReturnValue(['openid', 'profile']);
        scopesService.getClaimsForScopes.mockReturnValue(
          new Set(['sub', 'preferred_username']),
        );
      });

      it('adds the claims of the mappers that go to UserInfo, and only those', async () => {
        scopesService.getScopeMappers.mockResolvedValue([
          claim('legacy', 'l'),
          claim('everywhere', 'e', {
            'access.token.claim': 'true',
            'id.token.claim': 'true',
            'userinfo.token.claim': 'true',
          }),
          // As in Keycloak: a missing userinfo switch follows the ID token's.
          claim('via_id', 'v', { 'id.token.claim': 'true' }),
          claim('id_not_userinfo', 'x', {
            'id.token.claim': 'true',
            'userinfo.token.claim': 'false',
          }),
        ]);

        const result = await service.userinfo(mockRealm, 'valid-token');

        expect(scopesService.getScopeMappers).toHaveBeenCalledWith(
          ['openid', 'profile'],
          'realm-1',
        );
        expect(result).toEqual({
          sub: 'user-1',
          preferred_username: 'testuser',
          everywhere: 'e',
          via_id: 'v',
        });
      });

      it('copies only the verified token authentication claims even after a session step-up', async () => {
        const token = {
          sub: 'user-1',
          sid: 'session-1',
          scope: 'openid profile',
          acr: 'urn:idenplane:acr:password',
          amr: ['pwd'],
        };
        jwkService.verifyJwt.mockResolvedValue(token);
        prisma.session.findUnique = jest.fn().mockResolvedValue({
          id: token.sid,
          satisfiedAcr: 'urn:idenplane:acr:mfa',
          amr: ['pwd', 'otp'],
        });
        const mapper = {
          mapperType: 'oidc-acr-amr-mapper',
          config: { 'userinfo.token.claim': true },
        };
        scopesService.getScopeMappers.mockResolvedValue([
          mapper,
          claim('acr', 'forged', mapper.config),
          claim('amr', 'forged', mapper.config),
        ]);

        expect(await service.userinfo(mockRealm, 'valid-token')).toEqual({
          sub: 'user-1',
          preferred_username: 'testuser',
          acr: token.acr,
          amr: token.amr,
        });
      });

      it('keeps authentication claims out by default and when UserInfo is off', async () => {
        jwkService.verifyJwt.mockResolvedValue({
          sub: 'user-1',
          scope: 'openid profile',
          acr: 'urn:idenplane:acr:mfa',
          amr: ['pwd', 'otp'],
        });
        const disabled = {
          mapperType: 'oidc-acr-amr-mapper',
          config: { 'id.token.claim': 'true', 'userinfo.token.claim': 'false' },
        };
        for (const mappers of [[], [disabled]]) {
          scopesService.getScopeMappers.mockResolvedValue(mappers);
          const info = await service.userinfo(mockRealm, 'valid-token');
          expect(info).not.toHaveProperty('acr');
          expect(info).not.toHaveProperty('amr');
        }
      });

      it('omits absent or malformed authentication claims independently', async () => {
        customAttributesService.getOidcClaimsForUser.mockResolvedValue({
          acr: 'from-profile',
          amr: 'from-profile',
        });
        scopesService.getScopeMappers.mockResolvedValue([
          {
            mapperType: 'oidc-acr-amr-mapper',
            config: { 'userinfo.token.claim': 'true' },
          },
        ]);
        const base = { sub: 'user-1', scope: 'openid profile' };
        const expected = { sub: 'user-1', preferred_username: 'testuser' };
        for (const [claims, copied] of [
          [{}, {}],
          [{ acr: 'level', amr: ['pwd', 42] }, { acr: 'level' }],
          [{ acr: false, amr: ['hwk'] }, { amr: ['hwk'] }],
        ]) {
          jwkService.verifyJwt.mockResolvedValue({ ...base, ...claims });
          expect(await service.userinfo(mockRealm, 'valid-token')).toEqual({
            ...expected,
            ...copied,
          });
        }
      });

      it('never lets a mapper replace sub or add a claim only the server sets', async () => {
        scopesService.getScopeMappers.mockResolvedValue(
          ['sub', 'iss', 'aud', 'exp', 'nonce', 'acr'].map((name) =>
            claim(name, 'forged', { 'userinfo.token.claim': 'true' }),
          ),
        );

        const result = await service.userinfo(mockRealm, 'valid-token');

        expect(result).toEqual({
          sub: 'user-1',
          preferred_username: 'testuser',
        });
      });

      it('answers without a mapper that fails, logging the mapper and client', async () => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => {});
        const executeMapper = jest
          .spyOn(ProtocolMapperExecutor.prototype as any, 'executeMapper')
          .mockImplementationOnce(() => {
            throw new Error('claim-value');
          });
        scopesService.getScopeMappers.mockResolvedValue([
          claim('broken', 'b', { 'userinfo.token.claim': 'true' }),
          claim('working', 'w', { 'userinfo.token.claim': 'true' }),
        ]);

        try {
          const result = await service.userinfo(mockRealm, 'valid-token');

          expect(result).toEqual({
            sub: 'user-1',
            preferred_username: 'testuser',
            working: 'w',
          });
          expect(warn).toHaveBeenCalledWith(
            expect.stringContaining(
              "Protocol mapper 'broken' (oidc-hardcoded-claim-mapper) failed for the userinfo claims of client 'web-app' in realm 'test-realm'",
            ),
          );
          expect(String(warn.mock.calls[0][0])).not.toContain('claim-value');
        } finally {
          warn.mockRestore();
          executeMapper.mockRestore();
        }
      });
    });

    it('rejects a session-less token whose user has been disabled', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue({ sub: 'user-1' });
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, enabled: false });

      await expect(service.userinfo(mockRealm, 'valid-token')).rejects.toThrow(
        OAuthTokenError,
      );
    });
  });

  describe('RP-initiated logout', () => {
    const ip = '127.0.0.1';
    const rejectedRedirectUri = 'https://app.example.com/unregistered';
    let warn: jest.SpyInstance;

    beforeEach(() => {
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    });

    afterEach(() => {
      warn.mockRestore();
    });

    it('bounds and redacts the URI even without a session', async () => {
      const controls = '\r\n\t\u007f\u0085\u2028';
      const uri = `${rejectedRedirectUri}${controls}?code=hidden&other=${'x'.repeat(600)}`;
      await service.logoutByIdToken(mockRealm, ip, undefined, {
        clientId: 'my-\r\napp',
        rejectedRedirectUri: uri,
      });

      expect(recordLoginEvent).toHaveBeenCalledTimes(1);
      const [event] = recordLoginEvent.mock.calls[0];
      expect(event).toMatchObject({
        type: 'LOGOUT_ERROR',
        realmId: mockRealm.id,
        ipAddress: ip,
        clientId: 'my-app',
        error: 'invalid_post_logout_redirect_uri',
      });
      const logged = event.details.post_logout_redirect_uri as string;
      expect(logged).toBe(
        `${rejectedRedirectUri}?code=[REDACTED]&other=`.padEnd(512, 'x'),
      );
      expect(warn).toHaveBeenCalledWith(
        `Rejected post_logout_redirect_uri="${logged}" for client_id="my-app" in realm test-realm`,
      );
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('redacts userinfo and fragments and handles repeated URIs', async () => {
      await service.logoutByIdToken(mockRealm, ip, undefined, {
        rejectedRedirectUri: 'https://user@app.example.com/out#fragment',
      });
      await service.logoutByIdToken(mockRealm, ip, undefined, {
        rejectedRedirectUri: ['one', 'two'] as never,
      });

      expect(
        recordLoginEvent.mock.calls.map(
          ([event]) => event.details.post_logout_redirect_uri,
        ),
      ).toEqual([
        'https://[REDACTED]@app.example.com/out#[REDACTED]',
        '[invalid]',
      ]);
    });

    it('omits claims from an unverifiable hint', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyLogoutHint.mockRejectedValue(new Error('bad signature'));
      await service.logoutByIdToken(mockRealm, ip, 'unverified-hint', {
        rejectedRedirectUri,
      });

      expect(recordLoginEvent).toHaveBeenCalledTimes(1);
      expect(recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'LOGOUT_ERROR',
          clientId: undefined,
          userId: undefined,
          sessionId: undefined,
        }),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain('unverified-hint');
    });

    it('attributes the rejection and logout to the verified audience', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyLogoutHint.mockResolvedValue({
        typ: 'ID',
        aud: ['my-app'],
        sid: 'session-1',
        sub: 'user-1',
      });
      prisma.session.delete.mockResolvedValue({});
      await service.logoutByIdToken(mockRealm, ip, 'id-token', {
        rejectedRedirectUri,
      });

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('my-app'));
      const context = {
        clientId: 'my-app',
        userId: 'user-1',
        sessionId: 'session-1',
      };
      expect(recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({ ...context, type: 'LOGOUT_ERROR' }),
      );
      expect(recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({ ...context, type: 'LOGOUT' }),
      );
      expect(prisma.session.delete).toHaveBeenCalledWith({
        where: { id: 'session-1' },
      });
    });

    it('prefers client_id and ends the session even if the audit fails', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyLogoutHint.mockResolvedValue({
        typ: 'ID',
        aud: 'hint-client',
        sid: 'session-1',
      });
      recordLoginEvent.mockRejectedValueOnce(new Error('unavailable'));
      prisma.session.delete.mockResolvedValue({});
      await service.logoutByIdToken(mockRealm, ip, 'id-token', {
        clientId: 'requested-client',
        rejectedRedirectUri,
      });

      expect(recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'LOGOUT_ERROR',
          clientId: 'requested-client',
        }),
      );
      expect(prisma.session.delete).toHaveBeenCalledWith({
        where: { id: 'session-1' },
      });
    });

    it('warns when the hint is malformed and leaves token sessions alone', async () => {
      await service.logoutByIdToken(mockRealm, ip, 'not-a-valid-jwt');

      expect(warn).toHaveBeenCalledWith(
        'logoutByIdToken failed: invalid ID token hint',
      );
      expect(prisma.session.findMany).not.toHaveBeenCalled();
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('logout naming only the user (sub, no sid)', () => {
    const onlineOnly = {
      where: {
        userId: 'user-1',
        user: { realmId: mockRealm.id },
        refreshTokens: { none: { isOffline: true } },
      },
      select: { id: true },
    };

    beforeEach(() => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      prisma.session.findMany.mockResolvedValue([{ id: 'normal-1' }]);
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      prisma.session.delete.mockResolvedValue({});
    });

    it("RP-initiated logout ends the user's sessions but not their offline sessions", async () => {
      jwkService.verifyLogoutHint.mockResolvedValue({
        typ: 'ID',
        sub: 'user-1',
        aud: 'my-app',
      });

      await service.logoutByIdToken(mockRealm, '127.0.0.1', 'id-token');

      expect(prisma.session.findMany).toHaveBeenCalledWith(onlineOnly);
      expect(recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'LOGOUT', clientId: 'my-app' }),
      );
      expect(prisma.session.delete).toHaveBeenCalledWith({
        where: { id: 'normal-1' },
      });
    });

    it('an inbound logout token with sub only spares offline sessions too', async () => {
      const claims = { ...validLogoutClaims(), sub: 'user-1' };
      delete claims['sid'];
      jwkService.verifyJwt.mockResolvedValue(claims);
      prisma.client.findFirst.mockResolvedValue({ clientId: 'my-app' });

      await service.handleBackchannelLogout(mockRealm, logoutJwt());

      expect(prisma.session.findMany).toHaveBeenCalledWith(onlineOnly);
      expect(recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'LOGOUT', clientId: 'my-app' }),
      );
    });
  });

  describe('handleBackchannelLogout: what an inbound logout token must be', () => {
    beforeEach(() => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      prisma.client.findFirst.mockResolvedValue({ clientId: 'my-app' });
      jest.spyOn(service as any, 'endSession').mockResolvedValue(undefined);
    });

    it('accepts a logout token of this realm, for one of its clients, once', async () => {
      jwkService.verifyJwt.mockResolvedValue(validLogoutClaims());
      await service.handleBackchannelLogout(mockRealm, logoutJwt());
      expect(prisma.client.findFirst).toHaveBeenCalledWith({
        where: { realmId: mockRealm.id, clientId: { in: ['my-app'] } },
        select: { clientId: true },
      });
      expect((service as any).blacklist.blacklistToken).toHaveBeenCalledWith(
        'backchannel-logout:jti-1',
        expect.any(Number),
      );
    });

    it.each([
      ['no typ', { alg: 'RS256' }],
      ['an access token', { alg: 'RS256', typ: 'at+jwt' }],
      ['an ID token', { alg: 'RS256', typ: 'JWT' }],
    ])('refuses %s before verifying anything', async (_l, header) => {
      await expect(
        service.handleBackchannelLogout(mockRealm, logoutJwt(header)),
      ).rejects.toThrow('typ must be logout+jwt');
      expect(jwkService.verifyJwt).not.toHaveBeenCalled();
    });

    it('refuses a string that is not a JWT', async () => {
      await expect(
        service.handleBackchannelLogout(mockRealm, 'logout-token'),
      ).rejects.toThrow('Invalid logout token');
    });

    it.each([
      [
        'another issuer',
        { iss: 'https://evil.example/realms/test-realm' },
        'wrong issuer',
      ],
      ['a nonce', { nonce: 'n' }, 'nonce present'],
      ['no jti', { jti: undefined }, 'jti and exp required'],
    ])('refuses a token with %s', async (_l, override, message) => {
      jwkService.verifyJwt.mockResolvedValue({
        ...validLogoutClaims(),
        ...override,
      });
      await expect(
        service.handleBackchannelLogout(mockRealm, logoutJwt()),
      ).rejects.toThrow(message);
    });

    it('refuses an audience that is not a client of the realm', async () => {
      jwkService.verifyJwt.mockResolvedValue({
        ...validLogoutClaims(),
        aud: 'stranger',
      });
      prisma.client.findFirst.mockResolvedValue(null);
      await expect(
        service.handleBackchannelLogout(mockRealm, logoutJwt()),
      ).rejects.toThrow('aud is not a client of this realm');
    });

    it('refuses a replayed jti', async () => {
      jwkService.verifyJwt.mockResolvedValue(validLogoutClaims());
      (service as any).blacklist.isBlacklisted.mockResolvedValueOnce(true);
      await expect(
        service.handleBackchannelLogout(mockRealm, logoutJwt()),
      ).rejects.toThrow('already used');
      expect((service as any).endSession).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it.each([
      ['token-client', 'session-client', 'token-client'],
      [null, 'session-client', 'session-client'],
      [null, null, 'requested-client'],
    ])(
      'attributes refresh logout with token client %s and session client %s',
      async (clientId, sessionClientId, expected) => {
        prisma.refreshToken.findUnique.mockResolvedValue({
          clientId,
          sessionId: 'session-1',
          session: { userId: 'user-1', clientId: sessionClientId },
        });
        prisma.session.delete.mockResolvedValue({});

        await service.logout(
          mockRealm,
          '127.0.0.1',
          'refresh-token',
          'requested-client',
        );

        expect(recordLoginEvent).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'LOGOUT', clientId: expected }),
        );
      },
    );

    it('should revoke all session tokens and delete the session', async () => {
      const tokenHash = 'hashed-refresh';
      cryptoService.sha256.mockReturnValue(tokenHash);
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-1',
        tokenHash,
        sessionId: 'session-1',
        revoked: false,
        session: { id: 'session-1', userId: 'user-1' },
      });
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 2 });
      prisma.session.delete.mockResolvedValue({});
      const ended = [
        { id: 'session-1', userId: 'user-1', clientIds: ['my-app'] },
      ];
      backchannelLogoutService.endedSessions.mockResolvedValue(ended);

      await service.logout(mockRealm, '127.0.0.1', 'refresh-token-value');

      expect(cryptoService.sha256).toHaveBeenCalledWith('refresh-token-value');
      expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash },
        include: { session: true },
      });
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { sessionId: 'session-1', isOffline: false },
        data: { revoked: true },
      });
      expect(prisma.session.delete).toHaveBeenCalledWith({
        where: { id: 'session-1' },
      });
      // Only the clients this session was used with are told, once it is gone.
      expect(backchannelLogoutService.endedSessions).toHaveBeenCalledWith([
        'session-1',
      ]);
      expect(backchannelLogoutService.notifySessionsEnded).toHaveBeenCalledWith(
        mockRealm,
        ended,
      );
      expect(
        backchannelLogoutService.notifySessionsEnded.mock
          .invocationCallOrder[0],
      ).toBeGreaterThan(prisma.session.delete.mock.invocationCallOrder[0]);
    });

    it('does not announce a session another logout already deleted', async () => {
      cryptoService.sha256.mockReturnValue('hashed-refresh');
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-1',
        sessionId: 'session-1',
        revoked: false,
        session: { id: 'session-1', userId: 'user-1' },
      });
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });
      prisma.session.delete.mockRejectedValue(new Error('P2025'));

      await service.logout(mockRealm, '127.0.0.1', 'refresh-token-value');

      expect(
        backchannelLogoutService.notifySessionsEnded,
      ).not.toHaveBeenCalled();
    });

    it('should throw UnauthorizedException when refresh token is not found', async () => {
      cryptoService.sha256.mockReturnValue('nonexistent-hash');
      prisma.refreshToken.findUnique.mockResolvedValue(null);

      await expect(
        service.logout(mockRealm, '127.0.0.1', 'invalid-refresh'),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('certificate-bound tokens (RFC 8705 §3)', () => {
    const X5T = 'n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg';
    const cnf = { 'x5t#S256': X5T };

    beforeEach(() => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      prisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        username: 'testuser',
        enabled: true,
        updatedAt: new Date('2026-01-01'),
      });
      prisma.userRole.findMany.mockResolvedValue([]);
      prisma.userGroup.findMany.mockResolvedValue([]);
      scopesService.parseAndValidate.mockReturnValue(['openid']);
      scopesService.getClaimsForScopes.mockReturnValue(new Set(['sub']));
    });

    it('introspection returns cnf for a bound access token', async () => {
      jwkService.verifyJwt.mockResolvedValue({ sub: 'user-1', cnf });

      const result = await service.introspect(mockRealm, 'bound-token');

      expect(result).toMatchObject({ active: true, cnf });
    });

    it('introspection has no cnf for an unbound access token', async () => {
      jwkService.verifyJwt.mockResolvedValue({ sub: 'user-1' });

      const result = await service.introspect(mockRealm, 'token');

      expect(JSON.parse(JSON.stringify(result))).not.toHaveProperty('cnf');
    });

    it('introspection returns cnf for a bound refresh token', async () => {
      jwkService.verifyJwt.mockRejectedValue(new Error('not a JWT'));
      cryptoService.sha256.mockReturnValue('rt-hash');
      prisma.refreshToken.findUnique.mockResolvedValue({
        revoked: false,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        clientId: 'public-app',
        cnfX5tS256: X5T,
        session: {
          user: {
            id: 'user-1',
            username: 'u',
            enabled: true,
            realmId: 'realm-1',
          },
        },
      });

      const result = await service.introspect(mockRealm, 'opaque');

      expect(result).toMatchObject({ active: true, cnf });
    });

    it('userinfo answers a bound token presented with its certificate', async () => {
      jwkService.verifyJwt.mockResolvedValue({ sub: 'user-1', cnf });

      await expect(
        service.userinfo(mockRealm, 'bound-token', () => ({ x5tS256: X5T })),
      ).resolves.toBeDefined();
    });

    it.each([
      ['no certificate', () => null, 'missing'],
      [
        'another certificate',
        () => ({ x5tS256: `x${X5T.slice(1)}` }),
        'mismatch',
      ],
    ])(
      'userinfo refuses a bound token with %s: 401 invalid_token',
      async (_label, presented, reason) => {
        jwkService.verifyJwt.mockResolvedValue({ sub: 'user-1', cnf });

        const err = await service
          .userinfo(mockRealm, 'bound-token', presented)
          .catch((e: unknown) => e);

        expect(err).toBeInstanceOf(CertificateBindingError);
        expect((err as CertificateBindingError).reason).toBe(reason);
        expect((err as CertificateBindingError).getStatus()).toBe(401);
        expect(prisma.user.findUnique).not.toHaveBeenCalled();
      },
    );

    it('userinfo never reads the certificate for an unbound token', async () => {
      jwkService.verifyJwt.mockResolvedValue({ sub: 'user-1' });
      const read = jest.fn(() => {
        throw new Error('malformed header');
      });

      await expect(
        service.userinfo(mockRealm, 'token', read),
      ).resolves.toBeDefined();
      expect(read).not.toHaveBeenCalled();
    });
  });
});

// A JWT-shaped string with the given protected header; the signature is not
// checked here (verifyJwt is mocked), only the header is decoded.
function logoutJwt(
  header: Record<string, unknown> = { alg: 'RS256', typ: 'logout+jwt' },
): string {
  const b64 = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64(header)}.${b64({})}.sig`;
}

function validLogoutClaims(): Record<string, unknown> {
  return {
    iss: `${process.env['BASE_URL'] ?? 'http://localhost:3000'}/realms/test-realm`,
    aud: 'my-app',
    jti: 'jti-1',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 120,
    sid: 'session-1',
    events: { 'http://schemas.openid.net/event/backchannel-logout': {} },
  };
}
