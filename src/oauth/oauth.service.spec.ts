import { BadRequestException, NotFoundException } from '@nestjs/common';
import { OAuthService, AuthorizeParams } from './oauth.service.js';
import { InvalidScopeError } from '../scopes/scope-names.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm, Client, User } from '@prisma/client';

describe('OAuthService', () => {
  let service: OAuthService;
  let prisma: MockPrismaService;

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

  const mockClient: Client = {
    id: 'client-uuid-1',
    realmId: 'realm-1',
    clientId: 'my-app',
    clientSecret: null,
    clientType: 'CONFIDENTIAL',
    name: 'My App',
    description: null,
    enabled: true,
    redirectUris: ['https://example.com/callback'],
    webOrigins: [] as string[],
    grantTypes: ['authorization_code'],
    requireConsent: false,
    resourceIdentifier: null,
    requireApiScope: false,
    backchannelLogoutUri: null,
    backchannelLogoutSessionRequired: true,
    serviceAccountUserId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as Client;

  const mockUser: User = {
    id: 'user-uuid-1',
    realmId: 'realm-1',
    username: 'testuser',
    email: 'test@example.com',
    emailVerified: false,
    firstName: 'Test',
    lastName: 'User',
    enabled: true,
    passwordHash: 'hashed',
    createdAt: new Date(),
    updatedAt: new Date(),
  } as User;

  const validParams: AuthorizeParams = {
    response_type: 'code',
    client_id: 'my-app',
    redirect_uri: 'https://example.com/callback',
    scope: 'openid',
    state: 'abc123',
  };

  const mockScopesService = {
    parseAndValidate: jest.fn((s?: string) =>
      s ? s.split(' ').filter(Boolean) : [],
    ),
    getClientEffectiveScopes: jest.fn(async () => ['openid']),
    getScopeMappers: jest.fn(async () => [] as unknown[]),
    clientScopeNames: jest.fn(async () => ({ defaults: [], optional: [] })),
    toString: jest.fn((scopes: string[]) => scopes.join(' ')),
    resolveClientScopes: jest.fn(async () => [] as string[]),
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    service = new OAuthService(prisma as any, mockScopesService as any);
  });

  describe('validateAuthRequest', () => {
    it('should return the client for valid parameters', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);

      const result = await service.validateAuthRequest(mockRealm, validParams);

      expect(result).toBe(mockClient);
      expect(prisma.client.findUnique).toHaveBeenCalledWith({
        where: {
          realmId_clientId: { realmId: 'realm-1', clientId: 'my-app' },
        },
      });
    });

    it('should throw BadRequestException for unsupported response_type', async () => {
      const params = { ...validParams, response_type: 'token' };

      await expect(
        service.validateAuthRequest(mockRealm, params),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when client_id is missing', async () => {
      const params = { ...validParams, client_id: '' };

      await expect(
        service.validateAuthRequest(mockRealm, params),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when redirect_uri is missing', async () => {
      const params = { ...validParams, redirect_uri: '' };

      await expect(
        service.validateAuthRequest(mockRealm, params),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw NotFoundException when client does not exist', async () => {
      prisma.client.findUnique.mockResolvedValue(null);

      await expect(
        service.validateAuthRequest(mockRealm, validParams),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when client is disabled', async () => {
      prisma.client.findUnique.mockResolvedValue({
        ...mockClient,
        enabled: false,
      });

      await expect(
        service.validateAuthRequest(mockRealm, validParams),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException when redirect_uri does not match', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      const params = {
        ...validParams,
        redirect_uri: 'https://evil.com/callback',
      };

      await expect(
        service.validateAuthRequest(mockRealm, params),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses a redirect_uri under a wildcard entry for a normal client (exact matching)', async () => {
      prisma.client.findUnique.mockResolvedValue({
        ...mockClient,
        redirectUris: ['http://localhost:4000/*'],
      });
      const params = {
        ...validParams,
        redirect_uri: 'http://localhost:4000/callback',
      };

      await expect(
        service.validateAuthRequest(mockRealm, params),
      ).rejects.toThrow(BadRequestException);
    });

    it('accepts a redirect_uri under a wildcard entry for a client with the insecure opt-in', async () => {
      prisma.client.findUnique.mockResolvedValue({
        ...mockClient,
        redirectUris: ['http://localhost:4000/*'],
        allowInsecureWildcardRedirectUris: true,
      });
      const params = {
        ...validParams,
        redirect_uri: 'http://localhost:4000/callback',
      };

      const result = await service.validateAuthRequest(mockRealm, params);
      expect(result.clientId).toBe('my-app');
    });

    it('should reject redirect_uri with different host even with wildcard', async () => {
      prisma.client.findUnique.mockResolvedValue({
        ...mockClient,
        redirectUris: ['http://localhost:4000/*'],
        allowInsecureWildcardRedirectUris: true,
      });
      const params = {
        ...validParams,
        redirect_uri: 'http://localhost:4001/callback',
      };

      await expect(
        service.validateAuthRequest(mockRealm, params),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when client does not support authorization_code grant', async () => {
      prisma.client.findUnique.mockResolvedValue({
        ...mockClient,
        grantTypes: ['client_credentials'],
      });

      await expect(
        service.validateAuthRequest(mockRealm, validParams),
      ).rejects.toThrow(BadRequestException);
    });

    it('requires S256 at authorize when a challenge omits its method', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      await expect(
        service.validateAuthRequest(mockRealm, {
          ...validParams,
          code_challenge: 'challenge',
        }),
      ).rejects.toMatchObject({
        oauthError: 'invalid_request',
        message: 'code_challenge_method=S256 is required',
      });
    });

    it('refuses an unknown code response mode', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      await expect(
        service.validateAuthRequest(mockRealm, {
          ...validParams,
          response_mode: 'unknown',
        }),
      ).rejects.toMatchObject({ oauthError: 'invalid_request' });
    });

    it('should throw BadRequestException for unsupported code_challenge_method', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      const params = {
        ...validParams,
        code_challenge: 'challenge',
        code_challenge_method: 'plain',
      };

      await expect(
        service.validateAuthRequest(mockRealm, params),
      ).rejects.toThrow(BadRequestException);
    });

    it('should accept S256 code_challenge_method', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      const params = {
        ...validParams,
        code_challenge: 'challenge',
        code_challenge_method: 'S256',
      };

      const result = await service.validateAuthRequest(mockRealm, params);
      expect(result).toBe(mockClient);
    });

    it('should throw BadRequestException when public client omits code_challenge', async () => {
      prisma.client.findUnique.mockResolvedValue({
        ...mockClient,
        clientType: 'PUBLIC',
      });

      await expect(
        service.validateAuthRequest(mockRealm, validParams),
      ).rejects.toThrow(BadRequestException);
    });

    it('should accept public client with code_challenge', async () => {
      const publicClient = { ...mockClient, clientType: 'PUBLIC' };
      prisma.client.findUnique.mockResolvedValue(publicClient);
      const params = {
        ...validParams,
        code_challenge: 'challenge',
        code_challenge_method: 'S256',
      };

      const result = await service.validateAuthRequest(mockRealm, params);
      expect(result).toEqual(publicClient);
    });

    it('should allow confidential client to omit code_challenge', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);

      const result = await service.validateAuthRequest(mockRealm, validParams);
      expect(result).toEqual(mockClient);
    });
  });

  describe('authorizeWithUser where PAR is required (RFC 9126)', () => {
    const parClient = {
      ...mockClient,
      requirePushedAuthorizationRequests: true,
    } as Client;

    it('issues a code only against the grant a used request_uri left', async () => {
      const par = { redeemGrant: jest.fn().mockResolvedValue(true) };
      service = new OAuthService(
        prisma as any,
        mockScopesService as any,
        undefined,
        par as any,
      );
      prisma.client.findUnique.mockResolvedValue(parClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      await service.authorizeWithUser(mockRealm, mockUser, validParams);

      expect(par.redeemGrant).toHaveBeenCalledWith(mockRealm, validParams, {
        pushed: true,
        signed: false,
      });
      expect(prisma.authorizationCode.create).toHaveBeenCalledTimes(1);
    });

    it('issues none without that grant', async () => {
      const par = { redeemGrant: jest.fn().mockResolvedValue(false) };
      service = new OAuthService(
        prisma as any,
        mockScopesService as any,
        undefined,
        par as any,
      );
      prisma.client.findUnique.mockResolvedValue(mockClient);

      await expect(
        service.authorizeWithUser(
          { ...mockRealm, requirePushedAuthorizationRequests: true },
          mockUser,
          validParams,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.authorizationCode.create).not.toHaveBeenCalled();
    });

    it('issues none when the PAR store is missing (fails closed)', async () => {
      prisma.client.findUnique.mockResolvedValue(parClient);

      await expect(
        service.authorizeWithUser(mockRealm, mockUser, validParams),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('validateAuthRequest error codes', () => {
    it.each([
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ redirect_uri: 'https://evil.example/cb' }, 'invalid_request'],
    ])('%p is %s', async (override, code) => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      await expect(
        service.validateAuthRequest(mockRealm, { ...validParams, ...override }),
      ).rejects.toMatchObject({ oauthError: code });
    });

    it('a client without the code grant is unauthorized_client', async () => {
      prisma.client.findUnique.mockResolvedValue({
        ...mockClient,
        grantTypes: ['client_credentials'],
      });
      await expect(
        service.validateAuthRequest(mockRealm, validParams),
      ).rejects.toMatchObject({ oauthError: 'unauthorized_client' });
    });
  });

  describe('authorizeWithUser', () => {
    it('does not fall back to the requested scope when no scope is granted', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      mockScopesService.getClientEffectiveScopes.mockResolvedValueOnce([]);

      await service.authorizeWithUser(mockRealm, mockUser, {
        ...validParams,
        scope: 'email',
      });

      expect(prisma.authorizationCode.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ scope: '' }),
        }),
      );
    });

    it('keeps the callback query and returns code and state in the fragment', async () => {
      const uri = 'https://example.com/callback?tenant=one';
      prisma.client.findUnique.mockResolvedValue({
        ...mockClient,
        redirectUris: [uri],
      });

      const result = await service.authorizeWithUser(mockRealm, mockUser, {
        ...validParams,
        redirect_uri: uri,
        response_mode: 'fragment',
      });

      const callback = new URL(result.redirectUrl!);
      expect(callback.search).toBe('?tenant=one');
      const fields = new URLSearchParams(callback.hash.slice(1));
      expect(fields.get('code')).toEqual(expect.any(String));
      expect(fields.get('state')).toBe(validParams.state);
    });

    it('returns code and state as form fields for form_post', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);

      const result = await service.authorizeWithUser(mockRealm, mockUser, {
        ...validParams,
        response_mode: 'form_post',
      });

      expect(result).toEqual({
        formPost: {
          url: validParams.redirect_uri,
          fields: { code: expect.any(String), state: validParams.state },
        },
      });
    });

    it('should generate an authorization code and return a redirect URL', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      const result = await service.authorizeWithUser(
        mockRealm,
        mockUser,
        validParams,
      );

      expect(result.redirectUrl).toBeDefined();
      const url = new URL(result.redirectUrl!);
      expect(url.origin + url.pathname).toBe('https://example.com/callback');
      expect(url.searchParams.get('code')).toBeTruthy();
      expect(url.searchParams.get('code')).toHaveLength(64); // 32 bytes hex
      expect(url.searchParams.get('state')).toBe('abc123');
    });

    it('should persist the authorization code with correct data', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      await service.authorizeWithUser(mockRealm, mockUser, validParams);

      expect(prisma.authorizationCode.create).toHaveBeenCalledTimes(1);
      const createCall = prisma.authorizationCode.create.mock.calls[0][0];
      expect(createCall.data.clientId).toBe('client-uuid-1');
      expect(createCall.data.userId).toBe('user-uuid-1');
      expect(createCall.data.redirectUri).toBe('https://example.com/callback');
      expect(createCall.data.scope).toBe('openid');
      expect(createCall.data.code).toHaveLength(64);
      expect(createCall.data.expiresAt).toBeInstanceOf(Date);
    });

    it('should persist the nonce when provided', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      const params = { ...validParams, nonce: 'my-nonce-value' };
      await service.authorizeWithUser(mockRealm, mockUser, params);

      const createCall = prisma.authorizationCode.create.mock.calls[0][0];
      expect(createCall.data.nonce).toBe('my-nonce-value');
    });

    it('should not include state in redirect URL when state is not provided', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      const params = { ...validParams, state: undefined };
      const result = await service.authorizeWithUser(
        mockRealm,
        mockUser,
        params,
      );

      const url = new URL(result.redirectUrl!);
      expect(url.searchParams.has('state')).toBe(false);
    });

    it('should persist code_challenge and code_challenge_method', async () => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      const params = {
        ...validParams,
        code_challenge: 'my-challenge',
        code_challenge_method: 'S256',
      };
      await service.authorizeWithUser(mockRealm, mockUser, params);

      const createCall = prisma.authorizationCode.create.mock.calls[0][0];
      expect(createCall.data.codeChallenge).toBe('my-challenge');
      expect(createCall.data.codeChallengeMethod).toBe('S256');
    });
  });

  describe('cleanupExpiredCodes', () => {
    it('should delete authorization codes whose expiresAt is in the past', async () => {
      prisma.authorizationCode.deleteMany.mockResolvedValue({ count: 3 });

      await service.cleanupExpiredCodes();

      expect(prisma.authorizationCode.deleteMany).toHaveBeenCalledTimes(1);
      const callArg = prisma.authorizationCode.deleteMany.mock.calls[0][0];
      expect(callArg.where.expiresAt.lt).toBeInstanceOf(Date);
    });

    it('should not throw when no expired codes exist', async () => {
      prisma.authorizationCode.deleteMany.mockResolvedValue({ count: 0 });

      await expect(service.cleanupExpiredCodes()).resolves.toBeUndefined();
    });
  });

  describe('resources and client scopes (RFC 8707, RFC 6749 §3.3)', () => {
    const API = 'https://api.example.com';

    beforeEach(() => {
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});
      prisma.client.findMany.mockResolvedValue([{ resourceIdentifier: API }]);
    });

    it('checks granted scopes before login and before issuing a code', async () => {
      prisma.client.findMany.mockResolvedValue([
        {
          resourceIdentifier: API,
          requireApiScope: true,
          apiScopes: [{ clientScope: { name: 'orders:read' } }],
        },
      ]);
      const params = { ...validParams, scope: 'profile', resource: API };
      mockScopesService.getClientEffectiveScopes.mockResolvedValueOnce([
        'profile',
      ]);
      await expect(
        service.checkTargets(mockRealm, mockClient, params),
      ).resolves.toMatchObject({
        error: 'invalid_scope',
        description: expect.stringContaining('API scope'),
      });
      await expect(
        service.authorizeWithUser(mockRealm, mockUser, params),
      ).rejects.toMatchObject({ oauthError: 'invalid_scope' });
      expect(prisma.authorizationCode.create).not.toHaveBeenCalled();
      mockScopesService.resolveClientScopes.mockResolvedValueOnce([
        'orders:read',
      ]);
      mockScopesService.getClientEffectiveScopes.mockResolvedValueOnce([
        'orders:read',
      ]);
      await expect(
        service.checkTargets(mockRealm, mockClient, params),
      ).resolves.toEqual({ resources: [API], scope: 'orders:read' });
    });

    it('checks the actual built-in assignments, including defaults, for a mapped API', async () => {
      prisma.client.findMany.mockResolvedValue([
        {
          resourceIdentifier: API,
          requireApiScope: true,
          apiScopes: [{ clientScope: { name: 'profile' } }],
        },
      ]);
      const mapper = {
        mapperType: 'oidc-audience-mapper',
        config: { 'included.custom.audience': API },
      };
      mockScopesService.getScopeMappers
        .mockResolvedValueOnce([mapper])
        .mockResolvedValueOnce([mapper]);
      mockScopesService.resolveClientScopes.mockResolvedValueOnce(['profile']);
      await expect(
        service.checkTargets(mockRealm, mockClient, { scope: 'profile' }),
      ).resolves.toMatchObject({ error: 'invalid_scope' });

      mockScopesService.getClientEffectiveScopes.mockResolvedValueOnce([
        'openid',
        'profile',
      ]);
      await service.authorizeWithUser(mockRealm, mockUser, validParams);
      expect(prisma.authorizationCode.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ scope: 'openid profile' }),
      });
    });

    it('does not count unassigned offline access for a legacy client', async () => {
      prisma.client.findMany.mockResolvedValue([
        {
          resourceIdentifier: API,
          requireApiScope: true,
          apiScopes: [{ clientScope: { name: 'offline_access' } }],
        },
      ]);
      mockScopesService.getClientEffectiveScopes.mockResolvedValueOnce([
        'offline_access',
      ]);
      await expect(
        service.checkTargets(mockRealm, mockClient, {
          resource: API,
          scope: 'offline_access',
        }),
      ).resolves.toMatchObject({ error: 'invalid_scope' });
    });

    it('still checks a URI client ID when audience mappers cannot be loaded', async () => {
      mockScopesService.getScopeMappers.mockRejectedValueOnce(
        new Error('unavailable'),
      );
      prisma.client.findMany.mockResolvedValue([
        {
          resourceIdentifier: API,
          requireApiScope: true,
          apiScopes: [{ clientScope: { name: 'orders:read' } }],
        },
      ]);
      await expect(
        service.checkTargets(
          mockRealm,
          { ...mockClient, clientId: API },
          validParams,
        ),
      ).resolves.toMatchObject({ error: 'invalid_scope' });
    });

    it('stores the requested resources on the code', async () => {
      await service.authorizeWithUser(mockRealm, mockUser, {
        ...validParams,
        resource: API,
      });

      const createCall = prisma.authorizationCode.create.mock.calls[0][0];
      expect(createCall.data.resource).toEqual([API]);
    });

    it('stores none when the request names none', async () => {
      await service.authorizeWithUser(mockRealm, mockUser, validParams);

      const createCall = prisma.authorizationCode.create.mock.calls[0][0];
      expect(createCall.data).not.toHaveProperty('resource');
      expect(prisma.client.findMany).not.toHaveBeenCalled();
    });

    it('passes every requested scope on to the client scope lookup', async () => {
      await service.authorizeWithUser(mockRealm, mockUser, {
        ...validParams,
        scope: 'openid orders:read',
      });

      expect(mockScopesService.getClientEffectiveScopes).toHaveBeenCalledWith(
        mockClient.id,
        mockRealm.id,
        ['openid', 'orders:read'],
      );
    });

    it('answers invalid_target for an unknown resource', async () => {
      prisma.client.findMany.mockResolvedValue([]);

      await expect(
        service.checkTargets(mockRealm, mockClient, {
          resource: 'https://unknown.example.com',
        }),
      ).resolves.toEqual({
        error: 'invalid_target',
        description: 'Unknown resource: https://unknown.example.com',
      });
    });

    it("answers invalid_scope for a client scope that is not the client's", async () => {
      mockScopesService.resolveClientScopes.mockRejectedValueOnce(
        new InvalidScopeError(['orders:write']),
      );

      await expect(
        service.checkTargets(mockRealm, mockClient, {
          scope: 'openid orders:write',
        }),
      ).resolves.toEqual({
        error: 'invalid_scope',
        description: 'The client may not request the scope: orders:write',
      });
      expect(mockScopesService.resolveClientScopes).toHaveBeenCalledWith(
        mockClient,
        'openid orders:write',
        { strict: true },
      );
    });

    it('refuses to issue a code for an unknown resource', async () => {
      prisma.client.findMany.mockResolvedValue([]);

      await expect(
        service.authorizeWithUser(mockRealm, mockUser, {
          ...validParams,
          resource: 'https://unknown.example.com',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.authorizationCode.create).not.toHaveBeenCalled();
    });
  });

  describe("the client's authorization policy", () => {
    const check = jest.fn();
    beforeEach(() => {
      check.mockReset();
      service = new OAuthService(
        prisma as any,
        mockScopesService as any,
        {
          check,
        } as any,
      );
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});
    });

    it('issues no code and redirects with access_denied when the policy refuses', async () => {
      check.mockResolvedValue({
        allowed: false,
        decision: 'DENY',
        policies: ['p1'],
      });

      const { redirectUrl } = await service.authorizeWithUser(
        mockRealm,
        mockUser,
        validParams,
      );

      const url = new URL(redirectUrl!);
      expect(url.origin + url.pathname).toBe('https://example.com/callback');
      expect(url.searchParams.get('error')).toBe('access_denied');
      expect(url.searchParams.get('state')).toBe('abc123');
      expect(url.searchParams.get('code')).toBeNull();
      expect(prisma.authorizationCode.create).not.toHaveBeenCalled();
      expect(check).toHaveBeenCalledWith(
        mockRealm,
        mockClient,
        mockUser.id,
        'authorize',
      );
    });

    it('issues the code when the policy allows', async () => {
      check.mockResolvedValue({
        allowed: true,
        decision: 'PERMIT',
        policies: ['p1'],
      });

      const { redirectUrl } = await service.authorizeWithUser(
        mockRealm,
        mockUser,
        validParams,
      );

      expect(new URL(redirectUrl!).searchParams.get('code')).toHaveLength(64);
      expect(prisma.authorizationCode.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('master realm connectors', () => {
    const env = process.env;
    const resource = 'https://auth.example.org/mcp';
    const master = { ...mockRealm, name: 'master' };
    const connector = (method = 'none') => ({
      ...mockClient,
      clientType: method === 'none' ? 'PUBLIC' : 'CONFIDENTIAL',
      tokenEndpointAuthMethod: method,
      registrationMetadata: {
        idenplaneMcp: 'connector',
        scope: 'idenplane-mcp:read',
      },
    });
    const request = (): AuthorizeParams => ({
      ...validParams,
      scope: undefined,
      code_challenge_method: 'S256',
      code_challenge: 'a'.repeat(43),
    });
    beforeEach(() => {
      process.env = {
        ...env,
        MCP_REMOTE_ENABLED: 'true',
        MCP_PUBLIC_URL: resource,
      };
      prisma.client.findUnique.mockResolvedValue(connector());
    });
    afterEach(() => {
      process.env = env;
    });

    it.each(['none', 'client_secret_post', 'client_secret_basic'])(
      'defaults the resource and read scope and requires S256 with %s',
      async (method) => {
        prisma.client.findUnique.mockResolvedValue(connector(method));
        const params = request();
        await service.validateAuthRequest(master, params);
        expect(params).toMatchObject({ resource, scope: 'idenplane-mcp:read' });
        for (const extra of [
          { code_challenge: undefined },
          { code_challenge_method: 'plain' },
        ]) {
          await expect(
            service.validateAuthRequest(master, { ...request(), ...extra }),
          ).rejects.toMatchObject({ oauthError: 'invalid_request' });
        }
      },
    );

    it.each([
      'openid',
      'offline_access',
      'openid profile email roles orders:read',
      'idenplane-mcp:read offline_access openid',
    ])('keeps only read for consent when asked for %s', async (scope) => {
      const params = { ...request(), scope };
      await service.validateAuthRequest(master, params);
      expect(params.scope).toBe('idenplane-mcp:read');
    });

    it('refuses a different or additional audience and unregistered MCP permissions', async () => {
      for (const other of [
        'https://other.org',
        [resource, 'https://other.org'],
      ]) {
        await expect(
          service.validateAuthRequest(master, {
            ...request(),
            resource: other,
          }),
        ).rejects.toMatchObject({ oauthError: 'invalid_target' });
      }
      for (const scope of [
        'idenplane-mcp:write',
        'openid idenplane-mcp:write offline_access',
      ]) {
        await expect(
          service.validateAuthRequest(master, { ...request(), scope }),
        ).rejects.toMatchObject({ oauthError: 'invalid_scope' });
      }
    });

    it('leaves ordinary requests alone and blocks old registrations when disabled', async () => {
      delete process.env['MCP_REMOTE_ENABLED'];
      await expect(
        service.validateAuthRequest(master, request()),
      ).rejects.toThrow(NotFoundException);
      prisma.client.findUnique.mockResolvedValue(mockClient);
      const params = request();
      await service.validateAuthRequest(master, params);
      expect(params).toEqual(request());
    });

    it('uses live admin roles, enrolment and the admin MFA requirement', async () => {
      const principals = {
        load: jest.fn(),
        adminMfaPolicy: jest.fn().mockResolvedValue({ required: true }),
      };
      const oauth = new OAuthService(
        prisma as never,
        mockScopesService as never,
        undefined,
        undefined,
        principals as never,
      );
      principals.load.mockResolvedValue({ kind: 'user', roles: [] });
      expect(await oauth.mcpAccess('user')).toBe('denied');
      const admin = { kind: 'user', roles: ['realm-admin'] };
      principals.load.mockResolvedValue(admin);
      expect(await oauth.mcpAccess('admin')).toBe('mfa');
      principals.adminMfaPolicy.mockResolvedValue({ required: false });
      expect(await oauth.mcpAccess('admin')).toBe('allowed');
      principals.load.mockResolvedValue({ ...admin, mfaEnrolled: true });
      expect(await oauth.mcpAccess('admin')).toBe('mfa');
      expect(await oauth.mcpAccess('admin', 'urn:idenplane:acr:mfa')).toBe(
        'allowed',
      );
    });
  });
});
