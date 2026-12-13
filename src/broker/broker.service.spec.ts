import { lookupsBackedBy } from '../cache/cached-lookups.mock.js';
jest.mock('../crypto/jwk.service.js', () => ({ JwkService: jest.fn() }));
// Provider calls go through the SSRF-safe client. These tests describe the
// provider's answers as fetch-like mocks on global.fetch, so the client is
// bridged to it; the SSRF policy itself is tested in safe-http-client.spec.
jest.mock('../common/security/safe-http-client.js', () => {
  const actual = jest.requireActual('../common/security/safe-http-client.js');
  const viaFetch = async (url: string, init: Record<string, unknown>) => {
    const r = await (global.fetch as unknown as jest.Mock)(url, init);
    const statusCode =
      typeof r.status === 'number' ? r.status : r.ok ? 200 : 500;
    const body =
      typeof r.json === 'function' ? JSON.stringify(await r.json()) : '';
    return { statusCode, body };
  };
  return {
    ...actual,
    safePost: jest.fn((url: string, body: string, headers: unknown) =>
      viaFetch(url, { method: 'POST', headers, body }),
    ),
    safeGet: jest.fn((url: string, headers: unknown) =>
      viaFetch(url, { headers }),
    ),
  };
});
import {
  safeGet,
  safePost,
  SsrfBlockedError,
} from '../common/security/safe-http-client.js';

import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import {
  BrokerService,
  BrokeredUserNotCreatedException,
  FEDERATED_LINK_CONFLICT,
  FederatedLinkConflictException,
  type BrokerState,
} from './broker.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm, User } from '@prisma/client';
import { CryptoService } from '../crypto/crypto.service.js';
import { clearUpstreamJwksCache } from './upstream-oidc.js';
import { LdapOperationError } from '../user-federation/ldap.client.js';
import { BrokeredProfileNotSavedException } from './broker-mappers.service.js';
import { serverText } from '../theme/server-messages.js';

describe('BrokerService', () => {
  let service: BrokerService;
  let prisma: MockPrismaService;
  let jwkService: {
    signJwt: jest.Mock;
    verifyJwt: jest.Mock;
  };
  let idpService: {
    findByAlias: jest.Mock;
  };
  let samlBroker: { createStart: jest.Mock };
  let events: { recordLoginEvent: jest.Mock };

  let originalFetch: typeof global.fetch;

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

  const mockIdp = {
    id: 'idp-1',
    realmId: 'realm-1',
    alias: 'google',
    displayName: 'Google',
    enabled: true,
    providerType: 'oidc',
    samlConfig: null,
    clientId: 'google-client-id',
    clientSecret: 'google-client-secret',
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    userinfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
    jwksUrl: null,
    issuer: null,
    defaultScopes: 'openid email profile',
    trustEmail: false,
    linkOnly: false,
    syncUserProfile: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockClient = {
    id: 'client-uuid-1',
    realmId: 'realm-1',
    clientId: 'my-app',
    clientType: 'CONFIDENTIAL',
    name: 'My App',
    enabled: true,
    redirectUris: ['https://example.com/callback'],
    webOrigins: [],
    grantTypes: ['authorization_code'],
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockSigningKey = {
    id: 'key-1',
    realmId: 'realm-1',
    kid: 'kid-1',
    publicKey: 'public-key-pem',
    privateKey: 'private-key-pem',
    algorithm: 'RS256',
    active: true,
    createdAt: new Date(),
  };

  const mockUser = {
    id: 'user-1',
    realmId: 'realm-1',
    username: 'testuser',
    email: 'test@example.com',
    emailVerified: true,
    firstName: 'Test',
    lastName: 'User',
    enabled: true,
  } as User;

  beforeEach(() => {
    originalFetch = global.fetch;

    prisma = createMockPrismaService();
    prisma.user.findMany.mockResolvedValue([]);
    jwkService = {
      signJwt: jest.fn(),
      verifyJwt: jest.fn(),
    };
    idpService = {
      findByAlias: jest.fn(),
    };
    samlBroker = {
      createStart: jest.fn(),
    };
    events = { recordLoginEvent: jest.fn().mockResolvedValue(undefined) };

    service = new BrokerService(
      lookupsBackedBy(prisma as any) as any,
      prisma as any,
      jwkService as any,
      idpService as any,
      new CryptoService(),
      samlBroker as any,
      events as any,
    );

    global.fetch = jest.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  async function handleCallback(
    realm: Realm,
    alias: string,
    code: string,
    stateJwt: string,
  ) {
    const state = await service.readState(realm, alias, stateJwt);
    return service.handleCallback(realm, alias, code, state);
  }

  describe('initiateLogin', () => {
    const params = {
      client_id: 'my-app',
      redirect_uri: 'https://example.com/callback',
      scope: 'openid',
      state: 'client-state',
      nonce: 'client-nonce',
    };

    it('should build an external authorization URL with correct parameters', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.signJwt.mockResolvedValue('signed-state-jwt');

      const result = await service.initiateLogin(mockRealm, 'google', params);
      const url = new URL(result.redirectUrl);

      expect(url.origin + url.pathname).toBe(
        'https://accounts.google.com/o/oauth2/v2/auth',
      );
      expect(url.searchParams.get('client_id')).toBe('google-client-id');
      expect(url.searchParams.get('response_type')).toBe('code');
      expect(url.searchParams.get('scope')).toBe('openid email profile');
      expect(url.searchParams.get('state')).toBe('signed-state-jwt');
      expect(url.searchParams.get('redirect_uri')).toContain(
        '/realms/test-realm/broker/google/callback',
      );
    });

    it('binds signed state to a random cookie value kept out of the redirect', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.signJwt.mockResolvedValue('signed-state-jwt');

      const first = await service.initiateLogin(mockRealm, 'google', params);
      const second = await service.initiateLogin(mockRealm, 'google', params);
      const sameBrowser = await service.initiateLogin(
        mockRealm,
        'google',
        params,
        first.browserCookie,
      );
      const malformed = await service.initiateLogin(
        mockRealm,
        'google',
        params,
        'not-a-browser-handle',
      );
      const state = jwkService.signJwt.mock.calls[0][0] as BrokerState;

      expect(first.browserCookie).toMatch(/^[\w-]{43}$/);
      expect(first.browserCookie).not.toBe(second.browserCookie);
      expect(sameBrowser.browserCookie).toBe(first.browserCookie);
      expect(jwkService.signJwt.mock.calls[2][0].browserHash).toBe(
        state.browserHash,
      );
      expect(malformed.browserCookie).toMatch(/^[\w-]{43}$/);
      expect(first.redirectUrl).not.toContain(first.browserCookie);
      expect(state.browserHash).not.toBe(first.browserCookie);
      expect(() =>
        service.assertLoginBrowser(state, first.browserCookie),
      ).not.toThrow();
      for (const cookie of [second.browserCookie, undefined]) {
        expect(() => service.assertLoginBrowser(state, cookie)).toThrow(
          serverText('msgBrokerOtherBrowser'),
        );
      }
      expect(() =>
        service.assertLoginBrowser(
          { ...state, browserHash: undefined },
          first.browserCookie,
        ),
      ).toThrow(serverText('msgBrokerOtherBrowser'));
    });

    it('should call signJwt with broker state payload', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.signJwt.mockResolvedValue('signed-state-jwt');

      await service.initiateLogin(mockRealm, 'google', params);

      expect(jwkService.signJwt).toHaveBeenCalledWith(
        expect.objectContaining({
          realmId: 'realm-1',
          realmName: 'test-realm',
          alias: 'google',
          clientId: 'my-app',
          redirectUri: 'https://example.com/callback',
          scope: 'openid',
          state: 'client-state',
          nonce: 'client-nonce',
          typ: 'broker_state',
        }),
        'private-key-pem',
        'kid-1',
        600,
        undefined,
        mockSigningKey.algorithm,
      );
    });

    it('should throw BadRequestException when identity provider is disabled', async () => {
      idpService.findByAlias.mockResolvedValue({ ...mockIdp, enabled: false });

      await expect(
        service.initiateLogin(mockRealm, 'google', params),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when client_id is invalid', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      prisma.client.findUnique.mockResolvedValue(null);

      await expect(
        service.initiateLogin(mockRealm, 'google', params),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when client is disabled', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      prisma.client.findUnique.mockResolvedValue({
        ...mockClient,
        enabled: false,
      });

      await expect(
        service.initiateLogin(mockRealm, 'google', params),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when redirect_uri is not registered', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      prisma.client.findUnique.mockResolvedValue(mockClient);

      await expect(
        service.initiateLogin(mockRealm, 'google', {
          ...params,
          redirect_uri: 'https://evil.com/callback',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('starts a sign-in for no client (the login page opened on its own)', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.signJwt.mockResolvedValue('signed-state-jwt');

      const result = await service.initiateLogin(mockRealm, 'google', {
        client_id: '',
        redirect_uri: '',
      });

      expect(new URL(result.redirectUrl).searchParams.get('state')).toBe(
        'signed-state-jwt',
      );
      expect(prisma.client.findUnique).not.toHaveBeenCalled();
      const state = jwkService.signJwt.mock.calls[0][0] as Record<
        string,
        unknown
      >;
      expect(state).toMatchObject({ noClient: true, typ: 'broker_state' });
      expect(state).not.toHaveProperty('clientId');
      // It continues without an OAuth request (to the account page, or a
      // SAML request or device verification waiting in the browser).
      expect(service.oauthParamsOf(state as unknown as BrokerState)).toEqual(
        {},
      );
    });

    it.each([
      [{ client_id: 'my-app', redirect_uri: '' }],
      [{ client_id: '', redirect_uri: 'https://example.com/callback' }],
    ])(
      'still requires both client_id and redirect_uri when one is given: %p',
      async (partial) => {
        idpService.findByAlias.mockResolvedValue(mockIdp);
        await expect(
          service.initiateLogin(mockRealm, 'google', partial),
        ).rejects.toThrow(BadRequestException);
      },
    );

    it('should throw Error when no active signing key exists', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.realmSigningKey.findFirst.mockResolvedValue(null);

      await expect(
        service.initiateLogin(mockRealm, 'google', params),
      ).rejects.toThrow('No active signing key found for realm');
    });
  });

  describe('handleCallback', () => {
    const brokerState = {
      realmId: 'realm-1',
      realmName: 'test-realm',
      alias: 'google',
      clientId: 'my-app',
      redirectUri: 'https://example.com/callback',
      scope: 'openid',
      state: 'client-state',
      nonce: 'client-nonce',
      codeChallenge: 'challenge-abc',
      codeChallengeMethod: 'S256',
    };

    const githubIdp = {
      ...mockIdp,
      alias: 'github',
      displayName: 'GitHub',
      userinfoUrl: 'https://api.github.com/user',
      defaultScopes: 'read:user user:email',
    };

    const externalUserInfo = {
      sub: 'ext-user-123',
      email: 'test@example.com',
      email_verified: true,
      name: 'Test User',
      given_name: 'Test',
      family_name: 'User',
      preferred_username: 'testuser',
    };

    function setupFetchMocks() {
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({
            access_token: 'ext-access-token',
            id_token: 'ext-id-token',
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(externalUserInfo),
        });
    }

    it('should handle callback with existing federated identity', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue(mockIdp);
      setupFetchMocks();

      // Existing federated identity
      prisma.federatedIdentity.findUnique.mockResolvedValue({
        userId: 'user-1',
        identityProviderId: 'idp-1',
        externalUserId: 'ext-user-123',
        user: mockUser,
      });
      prisma.user.update.mockResolvedValue(mockUser);
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      const result = await handleCallback(
        mockRealm,
        'google',
        'auth-code',
        'state-jwt',
      );

      expect(jwkService.verifyJwt).toHaveBeenCalledWith(
        'state-jwt',
        mockSigningKey.publicKey,
        mockSigningKey.algorithm,
      );
      // The broker no longer mints a code itself: it hands the user and the
      // original OAuth request to the shared login flow, which applies the
      // realm's MFA policy, consent and session like any other sign-in.
      expect(result).toEqual({
        user: mockUser,
        oauthParams: {
          response_type: 'code',
          client_id: 'my-app',
          redirect_uri: 'https://example.com/callback',
          scope: 'openid',
          state: 'client-state',
          nonce: 'client-nonce',
          // Finding #15: PKCE carried through the broker so the code→token
          // exchange can enforce it for public clients.
          code_challenge: 'challenge-abc',
          code_challenge_method: 'S256',
        },
      });
      expect(prisma.authorizationCode.create).not.toHaveBeenCalled();
    });

    it('should sync user profile when syncUserProfile is enabled', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue({
        ...mockIdp,
        syncUserProfile: true,
      });
      setupFetchMocks();

      prisma.federatedIdentity.findUnique.mockResolvedValue({
        userId: 'user-1',
        identityProviderId: 'idp-1',
        externalUserId: 'ext-user-123',
        user: mockUser,
      });
      prisma.user.update.mockResolvedValue(mockUser);
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      await handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt');

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: expect.objectContaining({
          email: 'test@example.com',
          firstName: 'Test',
          lastName: 'User',
        }),
      });
    });

    it('should create new user when no federated identity or email match exists', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue(mockIdp);
      setupFetchMocks();

      // No existing federated identity
      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ ...mockUser, id: 'new-user-1' });
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      const result = await handleCallback(
        mockRealm,
        'google',
        'auth-code',
        'state-jwt',
      );

      expect(result.user.id).toBe('new-user-1');
      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          realmId: 'realm-1',
          username: 'testuser',
          email: 'test@example.com',
          enabled: true,
          federatedIdentities: {
            create: expect.objectContaining({
              identityProviderId: 'idp-1',
              externalUserId: 'ext-user-123',
            }),
          },
        }),
      });
    });

    it('links one verified local account regardless of email case when trustEmail is true', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue({
        ...mockIdp,
        trustEmail: true,
      });
      setupFetchMocks();

      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      const localUser = { ...mockUser, email: 'Test@Example.com' };
      prisma.user.findMany.mockResolvedValue([localUser]);
      prisma.federatedIdentity.create.mockResolvedValue({});
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      const result = await handleCallback(
        mockRealm,
        'google',
        'auth-code',
        'state-jwt',
      );

      expect(result.user).toBe(localUser);
      expect(prisma.user.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          email: { equals: 'test@example.com', mode: 'insensitive' },
        },
        take: 2,
      });
      expect(prisma.federatedIdentity.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user-1',
          identityProviderId: 'idp-1',
          externalUserId: 'ext-user-123',
        }),
      });
      // Should NOT create a new user
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('should throw UnauthorizedException for link-only IdP with no matching user', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue({
        ...mockIdp,
        trustEmail: true,
        linkOnly: true,
      });
      setupFetchMocks();

      prisma.federatedIdentity.findUnique.mockResolvedValue(null);

      await expect(
        handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException for link-only IdP with no email and no match', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue({
        ...mockIdp,
        trustEmail: false,
        linkOnly: true,
      });

      // External user with no email match path (trustEmail is false)
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({
            access_token: 'ext-access-token',
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({
            sub: 'ext-user-123',
            preferred_username: 'testuser',
          }),
        });

      prisma.federatedIdentity.findUnique.mockResolvedValue(null);

      await expect(
        handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException when broker state JWT is invalid', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockRejectedValue(new Error('Invalid JWT'));

      await expect(
        handleCallback(mockRealm, 'google', 'auth-code', 'bad-jwt'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw BadRequestException when broker state alias does not match', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue({
        ...brokerState,
        alias: 'github',
      });

      await expect(
        handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when broker state realmId does not match', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue({
        ...brokerState,
        realmId: 'other-realm',
      });

      await expect(
        handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses a duplicate email when the provider did not verify it', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue({
        ...mockIdp,
        trustEmail: true,
      });
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest
            .fn()
            .mockResolvedValue({ access_token: 'ext-access-token' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest
            .fn()
            .mockResolvedValue({ ...externalUserInfo, email_verified: false }),
        });

      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findMany.mockResolvedValue([mockUser]);

      await expect(
        handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
      ).rejects.toThrow(serverText('msgBrokerEmailExists'));
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
    });

    it.each([
      [
        'two local accounts match',
        [mockUser, { ...mockUser, id: 'other', email: 'TEST@example.com' }],
        true,
      ],
      ['the provider is not trusted for email', [mockUser], false],
    ])(
      'refuses automatic linking when %s',
      async (_reason, users, trustEmail) => {
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        jwkService.verifyJwt.mockResolvedValue(brokerState);
        idpService.findByAlias.mockResolvedValue({ ...mockIdp, trustEmail });
        setupFetchMocks();
        prisma.federatedIdentity.findUnique.mockResolvedValue(null);
        prisma.user.findMany.mockResolvedValue(users);

        await expect(
          handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
        ).rejects.toThrow(serverText('msgBrokerEmailExists'));
        expect(prisma.user.create).not.toHaveBeenCalled();
        expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
      },
    );

    it('refuses an unverified local account that already has a password', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue({
        ...mockIdp,
        trustEmail: true,
      });
      setupFetchMocks();
      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findMany.mockResolvedValue([
        {
          ...mockUser,
          emailVerified: false,
          passwordHash: 'local-password-hash',
        },
      ]);
      prisma.user.update.mockRejectedValue({ code: 'P2025' });

      await expect(
        handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
      ).rejects.toThrow(serverText('msgBrokerEmailExists'));
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ passwordHash: null }),
        }),
      );
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
    });

    it('links and verifies a provisioned account only while it still has no sign-in credential', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue({
        ...mockIdp,
        trustEmail: true,
      });
      setupFetchMocks();
      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findMany.mockResolvedValue([
        { ...mockUser, emailVerified: false, passwordHash: null },
      ]);
      prisma.user.update.mockResolvedValue(mockUser);

      const result = await handleCallback(
        mockRealm,
        'google',
        'auth-code',
        'state-jwt',
      );

      expect(result.user.emailVerified).toBe(true);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: {
          id: mockUser.id,
          email: mockUser.email,
          emailVerified: false,
          passwordHash: null,
          federationLink: null,
          webAuthnCredentials: { none: {} },
          userCredentials: { none: { type: 'totp', verified: true } },
          federatedIdentities: { none: {} },
        },
        data: {
          emailVerified: true,
          federatedIdentities: {
            create: expect.objectContaining({
              identityProviderId: 'idp-1',
              externalUserId: 'ext-user-123',
            }),
          },
        },
      });
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('skips occupied usernames and retries if another signup takes the selected username', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue(mockIdp);
      setupFetchMocks();
      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findUnique
        .mockResolvedValueOnce({ id: 'base-name-owner' })
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'suffix-one-owner' })
        .mockResolvedValueOnce(null);
      prisma.user.create
        .mockRejectedValueOnce({ code: 'P2002' })
        .mockResolvedValueOnce({ ...mockUser, username: 'testuser-2' });

      const result = await handleCallback(
        mockRealm,
        'google',
        'auth-code',
        'state-jwt',
      );

      expect(result.user.username).toBe('testuser-2');
      expect(
        prisma.user.create.mock.calls.map(([args]) => args.data.username),
      ).toEqual(['testuser-1', 'testuser-2']);
    });

    it.each([false, true])(
      'stops at the subject fallback after 20 occupied usernames (fallback occupied: %s)',
      async (taken) => {
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        jwkService.verifyJwt.mockResolvedValue(brokerState);
        idpService.findByAlias.mockResolvedValue(mockIdp);
        setupFetchMocks();
        prisma.federatedIdentity.findUnique.mockResolvedValue(null);
        prisma.user.findUnique.mockImplementation(async ({ where }) => {
          const { username } = where.realmId_username;
          return username === 'testuser-20' ||
            (username === 'google-ext-user-123' && !taken)
            ? null
            : { id: 'owner' };
        });
        prisma.user.create.mockResolvedValue({
          ...mockUser,
          username: 'google-ext-user-123',
        });

        const callback = handleCallback(
          mockRealm,
          'google',
          'auth-code',
          'state-jwt',
        );
        if (taken) {
          await expect(callback).rejects.toThrow(
            serverText('msgSignInNotCompleted'),
          );
          expect(prisma.user.create).not.toHaveBeenCalled();
        } else {
          await expect(callback).resolves.toMatchObject({
            user: { username: 'google-ext-user-123' },
          });
          expect(prisma.user.create).toHaveBeenCalledTimes(1);
        }
        expect(
          prisma.user.findUnique.mock.calls.map(
            ([{ where }]) => where.realmId_username.username,
          ),
        ).toEqual([
          'testuser',
          ...Array.from({ length: 19 }, (_, index) => `testuser-${index + 1}`),
          'google-ext-user-123',
        ]);
      },
    );

    it('refuses with the email message when registration wins the create race', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue(mockIdp);
      setupFetchMocks();
      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([mockUser]);
      prisma.user.create.mockRejectedValueOnce({ code: 'P2002' });

      await expect(
        handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
      ).rejects.toThrow(serverText('msgBrokerEmailExists'));
      expect(prisma.user.create).toHaveBeenCalledTimes(1);
      expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
    });

    it('should not carry a state param when broker state has no state', async () => {
      const stateWithoutClientState = { ...brokerState, state: undefined };
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(stateWithoutClientState);
      idpService.findByAlias.mockResolvedValue(mockIdp);
      setupFetchMocks();

      prisma.federatedIdentity.findUnique.mockResolvedValue({
        userId: 'user-1',
        identityProviderId: 'idp-1',
        externalUserId: 'ext-user-123',
        user: mockUser,
      });
      prisma.user.update.mockResolvedValue(mockUser);
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      const result = await handleCallback(
        mockRealm,
        'google',
        'auth-code',
        'state-jwt',
      );

      expect(result.oauthParams).not.toHaveProperty('state');
      expect(result.oauthParams['client_id']).toBe('my-app');
    });

    it('should use fallback username when preferredUsername and email are absent', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue(mockIdp);

      // External user with no email and no preferredUsername
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({
            access_token: 'ext-access-token',
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({
            sub: 'ext-user-456',
          }),
        });

      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ ...mockUser, id: 'new-user-2' });
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      await handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt');

      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          username: 'google-ext-user-456',
        }),
      });
    });

    it('should use email prefix as username when preferredUsername is absent', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue(mockIdp);

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({
            access_token: 'ext-access-token',
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({
            sub: 'ext-user-789',
            email: 'john@example.com',
          }),
        });

      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ ...mockUser, id: 'new-user-3' });
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      await handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt');

      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          username: 'john',
        }),
      });
    });

    it('should throw UnauthorizedException when token exchange fails', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue(mockIdp);

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: false,
        status: 400,
      });

      await expect(
        handleCallback(mockRealm, 'google', 'bad-code', 'state-jwt'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException when userinfo fetch fails', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(brokerState);
      idpService.findByAlias.mockResolvedValue(mockIdp);

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({
            access_token: 'ext-access-token',
          }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 401,
        });

      await expect(
        handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
      ).rejects.toThrow(UnauthorizedException);
    });

    // The token and userinfo URLs are set by a realm admin: both go through
    // the SSRF-safe client, and a refused target fails the login cleanly.
    describe('outbound calls to the provider', () => {
      beforeEach(() => {
        (safePost as jest.Mock).mockClear();
        (safeGet as jest.Mock).mockClear();
        prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
        jwkService.verifyJwt.mockResolvedValue(brokerState);
      });

      it('sends the token exchange and userinfo through the SSRF-safe client', async () => {
        idpService.findByAlias.mockResolvedValue(mockIdp);
        (global.fetch as jest.Mock)
          .mockResolvedValueOnce({
            ok: true,
            json: jest
              .fn()
              .mockResolvedValue({ access_token: 'ext-access-token' }),
          })
          .mockResolvedValueOnce({ ok: false, status: 401 });

        await expect(
          handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
        ).rejects.toThrow(UnauthorizedException);

        expect(safePost).toHaveBeenCalledWith(
          mockIdp.tokenUrl,
          expect.stringContaining('grant_type=authorization_code'),
          expect.objectContaining({
            'Content-Type': 'application/x-www-form-urlencoded',
          }),
          expect.anything(),
        );
        expect(safeGet).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ Authorization: 'Bearer ext-access-token' }),
          expect.objectContaining({ maxBytes: expect.any(Number) }),
        );
      });

      it('fails the login when the token URL points at a private or metadata address', async () => {
        idpService.findByAlias.mockResolvedValue({
          ...mockIdp,
          tokenUrl: 'http://169.254.169.254/latest/meta-data/iam',
        });
        (safePost as jest.Mock).mockRejectedValueOnce(
          new SsrfBlockedError(
            'Delivery blocked: target address is not publicly routable',
          ),
        );

        await expect(
          handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
        ).rejects.toThrow('Failed to exchange code with external provider');
        expect(safeGet).not.toHaveBeenCalled();
      });

      it('fails the login when the userinfo URL is refused', async () => {
        idpService.findByAlias.mockResolvedValue({
          ...mockIdp,
          userinfoUrl: 'http://10.0.0.5/admin',
        });
        (global.fetch as jest.Mock).mockResolvedValueOnce({
          ok: true,
          json: jest
            .fn()
            .mockResolvedValue({ access_token: 'ext-access-token' }),
        });
        (safeGet as jest.Mock).mockRejectedValueOnce(
          new SsrfBlockedError(
            'Delivery blocked: target address is not publicly routable',
          ),
        );

        await expect(
          handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
        ).rejects.toThrow('Failed to fetch user info from external provider');
      });

      it('fails the login when the provider does not answer JSON', async () => {
        idpService.findByAlias.mockResolvedValue(mockIdp);
        (safePost as jest.Mock).mockResolvedValueOnce({
          statusCode: 200,
          body: '<html>not json</html>',
        });

        await expect(
          handleCallback(mockRealm, 'google', 'auth-code', 'state-jwt'),
        ).rejects.toThrow(UnauthorizedException);
      });
    });

    // Finding #16: GitHub returns email=null for private emails; fall back to
    // /user/emails and pick the primary verified address.
    it('should resolve a GitHub private email via /user/emails and send a User-Agent', async () => {
      const githubState = { ...brokerState, alias: 'github' };
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(githubState);
      idpService.findByAlias.mockResolvedValue({
        ...githubIdp,
        trustEmail: true,
      });

      (global.fetch as jest.Mock)
        // 1. token exchange
        .mockResolvedValueOnce({
          ok: true,
          json: jest
            .fn()
            .mockResolvedValue({ access_token: 'gh-access-token' }),
        })
        // 2. /user (private email → null)
        .mockResolvedValueOnce({
          ok: true,
          json: jest
            .fn()
            .mockResolvedValue({ id: 4242, login: 'octocat', email: null }),
        })
        // 3. /user/emails
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue([
            { email: 'public@x.com', primary: false, verified: true },
            { email: 'x@y.com', primary: true, verified: true },
          ]),
        });

      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ ...mockUser, id: 'gh-user-1' });
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      await handleCallback(mockRealm, 'github', 'auth-code', 'state-jwt');

      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          email: 'x@y.com',
          emailVerified: true,
        }),
      });

      // The userinfo request (2nd fetch) must carry a User-Agent header.
      const userinfoCall = (global.fetch as jest.Mock).mock.calls[1];
      expect(userinfoCall[0]).toBe('https://api.github.com/user');
      expect(userinfoCall[1].headers['User-Agent']).toBe('Idenplane');

      // The /user/emails request (3rd fetch) must be made with GitHub headers.
      const emailsCall = (global.fetch as jest.Mock).mock.calls[2];
      expect(emailsCall[0]).toBe('https://api.github.com/user/emails');
      expect(emailsCall[1].headers['User-Agent']).toBe('Idenplane');
      expect(emailsCall[1].headers.Accept).toBe('application/vnd.github+json');
    });

    it('should leave email empty when GitHub /user/emails fails', async () => {
      const githubState = { ...brokerState, alias: 'github' };
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(githubState);
      idpService.findByAlias.mockResolvedValue(githubIdp);

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest
            .fn()
            .mockResolvedValue({ access_token: 'gh-access-token' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest
            .fn()
            .mockResolvedValue({ id: 4242, login: 'octocat', email: null }),
        })
        // /user/emails returns 403 (e.g. missing scope) — must not crash login
        .mockResolvedValueOnce({ ok: false, status: 403 });

      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ ...mockUser, id: 'gh-user-2' });
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      await handleCallback(mockRealm, 'github', 'auth-code', 'state-jwt');

      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ email: undefined }),
      });
    });

    // Finding #17: GitHub returns a single full `name`; split into first/last.
    it('should split a full name into firstName/lastName when given/family absent', async () => {
      const githubState = { ...brokerState, alias: 'github' };
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue(githubState);
      idpService.findByAlias.mockResolvedValue(githubIdp);

      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest
            .fn()
            .mockResolvedValue({ access_token: 'gh-access-token' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({
            id: 4242,
            login: 'islam',
            email: 'islam@x.com',
            name: 'Islam Awad',
          }),
        });

      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ ...mockUser, id: 'gh-user-3' });
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.authorizationCode.create.mockResolvedValue({});

      await handleCallback(mockRealm, 'github', 'auth-code', 'state-jwt');

      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          firstName: 'Islam',
          lastName: 'Awad',
          username: 'islam',
        }),
      });
    });
  });

  // ─── Custom-flow social steps ─────────────────────────────────

  describe('PKCE, nonce and the ID token at the external provider', () => {
    const ISSUER = 'https://idp.example.com';
    const oidcIdp = {
      ...mockIdp,
      jwksUrl: 'https://idp.example.com/keys',
      issuer: ISSUER,
    };
    let keys: { privateKey: CryptoKey; jwk: Record<string, unknown> };

    beforeAll(async () => {
      const { generateKeyPair, exportJWK } = await import('jose');
      const pair = await generateKeyPair('RS256', { extractable: true });
      keys = {
        privateKey: pair.privateKey,
        jwk: { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' },
      };
    });

    beforeEach(() => clearUpstreamJwksCache());

    const idToken = async (claims: Record<string, unknown> = {}) => {
      const { SignJWT } = await import('jose');
      return new SignJWT({ nonce: 'nonce-1', ...claims })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience(oidcIdp.clientId)
        .setSubject((claims['sub'] as string) ?? 'ext-user-123')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(keys.privateKey);
    };

    it('sends an S256 code challenge and a nonce, and keeps the verifier encrypted in the state', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.signJwt.mockResolvedValue('signed-state-jwt');

      const url = new URL(
        (
          await service.initiateLogin(mockRealm, 'google', {
            client_id: 'my-app',
            redirect_uri: 'https://example.com/callback',
          })
        ).redirectUrl,
      );

      const state = jwkService.signJwt.mock.calls[0][0];
      const verifier = (service as any).crypto.decrypt(state.upstream.v);
      const { createHash } = await import('node:crypto');
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.get('code_challenge')).toBe(
        createHash('sha256').update(verifier).digest('base64url'),
      );
      expect(url.searchParams.get('nonce')).toBe(state.upstream.n);
      expect(url.toString()).not.toContain(verifier);
    });

    function setupCallback(
      tokenAnswer: Record<string, unknown>,
      userinfo = { sub: 'ext-user-123', email: 'test@example.com' } as Record<
        string,
        unknown
      >,
    ) {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue({
        realmId: 'realm-1',
        realmName: 'test-realm',
        alias: 'google',
        clientId: 'my-app',
        redirectUri: 'https://example.com/callback',
        upstream: {
          v: (service as any).crypto.encrypt('verifier-1'),
          n: 'nonce-1',
        },
      });
      idpService.findByAlias.mockResolvedValue(oidcIdp);
      (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
        if (url === oidcIdp.tokenUrl) {
          return { ok: true, json: async () => tokenAnswer };
        }
        if (url === oidcIdp.jwksUrl) {
          return { ok: true, json: async () => ({ keys: [keys.jwk] }) };
        }
        return {
          ok: true,
          json: async () => userinfo,
        };
      });
      prisma.federatedIdentity.findUnique.mockResolvedValue({
        userId: 'user-1',
        identityProviderId: 'idp-1',
        externalUserId: 'ext-user-123',
        user: mockUser,
      });
      prisma.user.update.mockResolvedValue(mockUser);
    }

    it('redeems the code with the verifier and accepts a valid ID token', async () => {
      setupCallback({ access_token: 'at', id_token: await idToken() });

      const result = await handleCallback(
        mockRealm,
        'google',
        'code-1',
        'state-jwt',
      );

      expect(result.user).toEqual(mockUser);
      const tokenCall = (global.fetch as jest.Mock).mock.calls.find(
        ([url]) => url === oidcIdp.tokenUrl,
      );
      expect(new URLSearchParams(tokenCall[1].body).get('code_verifier')).toBe(
        'verifier-1',
      );
    });

    it.each<
      [Record<string, unknown>, boolean | undefined, boolean | undefined]
    >([
      [{}, true, true],
      [{ email: 'TEST@example.com' }, true, true],
      [{ email: 'different@example.com' }, true, undefined],
      [{ email: 'test@example.com', email_verified: false }, true, false],
      [{}, undefined, undefined],
    ])(
      'uses verified ID-token profile claims with userinfo %j',
      async (userinfo, emailVerified, expected) => {
        setupCallback(
          {
            access_token: 'at',
            id_token: await idToken({
              email: 'test@example.com',
              email_verified: emailVerified,
              preferred_username: 'token-user',
              name: 'Token User',
            }),
          },
          { sub: 'ext-user-123', ...userinfo },
        );

        const { external } = await service.fetchExternalIdentity(
          mockRealm,
          'google',
          'code-1',
          { v: (service as any).crypto.encrypt('verifier-1'), n: 'nonce-1' },
        );
        expect(external).toMatchObject({
          email: userinfo.email ?? 'test@example.com',
          emailVerified: expected,
          preferredUsername: 'token-user',
          name: 'Token User',
          givenName: 'Token',
          familyName: 'User',
        });
      },
    );

    it("hands the provider's mappers the ID token's claims overlaid with the userinfo answer", async () => {
      const mappers = { apply: jest.fn().mockResolvedValue(undefined) };
      service = new BrokerService(
        lookupsBackedBy(prisma as any) as any,
        prisma as any,
        jwkService as any,
        idpService as any,
        new CryptoService(),
        samlBroker as any,
        events as any,
        undefined,
        mappers as any,
      );
      setupCallback({
        access_token: 'at',
        id_token: await idToken({
          groups: ['engineering', 'admins'],
          email: 'old@example.com',
        }),
      });

      await handleCallback(mockRealm, 'google', 'code-1', 'state-jwt');

      expect(mappers.apply).toHaveBeenCalledTimes(1);
      const [idp, claims, userId, firstLogin] = mappers.apply.mock.calls[0];
      expect(idp).toMatchObject({ id: 'idp-1', alias: 'google' });
      expect(claims).toMatchObject({
        sub: 'ext-user-123',
        groups: ['engineering', 'admins'],
        // The userinfo answer wins for a claim in both.
        email: 'test@example.com',
      });
      expect(userId).toBe('user-1');
      expect(firstLogin).toBe(false);
    });

    it.each([
      ['an ID token for another nonce', { nonce: 'nonce-2' }],
      ['an ID token from another issuer', { iss: 'https://evil.example.com' }],
    ])('refuses %s', async (_l, claims) => {
      const { SignJWT } = await import('jose');
      const token =
        'iss' in claims
          ? await new SignJWT({ nonce: 'nonce-1' })
              .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
              .setIssuer(claims.iss as string)
              .setAudience(oidcIdp.clientId)
              .setSubject('ext-user-123')
              .setIssuedAt()
              .setExpirationTime('5m')
              .sign(keys.privateKey)
          : await idToken(claims);
      setupCallback({ access_token: 'at', id_token: token });
      await expect(
        handleCallback(mockRealm, 'google', 'code-1', 'state-jwt'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('refuses a userinfo answer about another user than the ID token', async () => {
      setupCallback(
        { access_token: 'at', id_token: await idToken() },
        { sub: 'someone-else', email: 'test@example.com' },
      );
      await expect(
        handleCallback(mockRealm, 'google', 'code-1', 'state-jwt'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('refuses an openid answer without an ID token from a provider set up to verify one', async () => {
      setupCallback({ access_token: 'at' });
      await expect(
        handleCallback(mockRealm, 'google', 'code-1', 'state-jwt'),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('flow social steps', () => {
    const identity = (external: Record<string, unknown>, idp = mockIdp) => ({
      idp: idp as any,
      external: { sub: 'ext-1', ...external } as any,
    });

    it('initiateFlowLogin signs a state naming the transaction, step and nonce only', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.signJwt.mockResolvedValue('state-jwt');
      const url = new URL(
        await service.initiateFlowLogin(mockRealm, 'google', {
          txn: 'txn-1',
          step: 'social',
          nonce: 'n-1',
        }),
      );
      expect(url.searchParams.get('state')).toBe('state-jwt');
      const [payload] = jwkService.signJwt.mock.calls[0];
      expect(payload).toMatchObject({
        typ: 'broker_state',
        realmId: 'realm-1',
        alias: 'google',
        flow: { txn: 'txn-1', step: 'social', nonce: 'n-1' },
      });
      expect(payload.clientId).toBeUndefined();
    });

    it('fetchExternalIdentity refuses an answer without a subject', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ access_token: 'at' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ email: 'x@example.com' }),
        });
      await expect(
        service.fetchExternalIdentity(mockRealm, 'google', 'code'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('fetchExternalIdentity refuses a provider disabled since the redirect', async () => {
      idpService.findByAlias.mockResolvedValue({ ...mockIdp, enabled: false });
      await expect(
        service.fetchExternalIdentity(mockRealm, 'google', 'code'),
      ).rejects.toThrow(BadRequestException);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('belongsToUser: an identity linked to the user', async () => {
      prisma.federatedIdentity.findUnique.mockResolvedValue({
        userId: 'user-1',
      });
      expect(await service.belongsToUser(identity({}), mockUser as any)).toBe(
        'linked',
      );
      expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
    });

    it('belongsToUser: an identity linked to someone else', async () => {
      prisma.federatedIdentity.findUnique.mockResolvedValue({
        userId: 'other',
      });
      expect(
        await service.belongsToUser(
          identity(
            { email: 'test@example.com', emailVerified: true },
            {
              ...mockIdp,
              trustEmail: true,
            },
          ),
          mockUser as any,
        ),
      ).toBe('other_user');
      expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
    });

    it('belongsToUser: links through a verified email of a provider trusted for email', async () => {
      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      expect(
        await service.belongsToUser(
          identity(
            { email: 'TEST@example.com', emailVerified: true },
            {
              ...mockIdp,
              trustEmail: true,
            },
          ),
          mockUser as any,
        ),
      ).toBe('linked');
      expect(prisma.federatedIdentity.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user-1',
          identityProviderId: 'idp-1',
          externalUserId: 'ext-1',
        }),
      });
    });

    it.each([
      [
        'an untrusted provider',
        { email: 'test@example.com', emailVerified: true },
        false,
      ],
      [
        'an unverified email',
        { email: 'test@example.com', emailVerified: false },
        true,
      ],
      [
        'another email',
        { email: 'other@example.com', emailVerified: true },
        true,
      ],
    ])(
      'belongsToUser: not linked for %s, and nothing is created',
      async (_n, ext, trust) => {
        prisma.federatedIdentity.findUnique.mockResolvedValue(null);
        expect(
          await service.belongsToUser(
            identity(ext, { ...mockIdp, trustEmail: trust }),
            mockUser as any,
          ),
        ).toBe('not_linked');
        expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
        expect(prisma.user.create).not.toHaveBeenCalled();
      },
    );
  });

  describe('an account already linked to the provider with another subject', () => {
    const conflictSetup = (idp: Record<string, unknown>) => {
      // No link for this external account; the user found by email already
      // has a link to the provider, for another external account.
      prisma.federatedIdentity.findUnique.mockImplementation(
        async (args: any) =>
          args.where.identityProviderId_externalUserId
            ? null
            : { externalUserId: 'old-subject' },
      );
      prisma.user.findMany.mockResolvedValue([mockUser]);
      return { ...mockIdp, trustEmail: true, ...idp } as any;
    };

    it.each([
      ['OIDC', { providerType: 'oidc' }],
      ['SAML', { providerType: 'saml', alias: 'okta', displayName: 'Okta' }],
    ])(
      '%s: refuses with a clear error and an event, and never relinks',
      async (_name, over) => {
        const idp = conflictSetup(over);
        await expect(
          service.resolveFederatedUser(mockRealm, {
            idp,
            external: {
              sub: 'new-subject',
              email: 'test@example.com',
              emailVerified: true,
            },
          }),
        ).rejects.toThrow(FederatedLinkConflictException);
        await expect(
          service.resolveFederatedUser(mockRealm, {
            idp,
            external: {
              sub: 'new-subject',
              email: 'test@example.com',
              emailVerified: true,
            },
          }),
        ).rejects.toThrow(/already linked to .* through a different/);
        expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
        expect(prisma.user.create).not.toHaveBeenCalled();
        expect(events.recordLoginEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            realmId: idp.realmId,
            userId: 'user-1',
            type: 'LOGIN_ERROR',
            error: FEDERATED_LINK_CONFLICT,
            details: expect.objectContaining({
              identityProvider: idp.alias,
              providerType: idp.providerType,
              externalUserId: 'new-subject',
              linkedExternalUserId: 'old-subject',
            }),
          }),
        );
      },
    );

    it('OIDC callback: the conflict is a 409, not a 500', async () => {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue({
        realmId: 'realm-1',
        realmName: 'test-realm',
        alias: 'google',
        clientId: 'my-app',
        redirectUri: 'https://example.com/callback',
      });
      idpService.findByAlias.mockResolvedValue(conflictSetup({}));
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({ access_token: 'at' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({
            sub: 'new-subject',
            email: 'test@example.com',
            email_verified: true,
          }),
        });
      const err = await handleCallback(
        mockRealm,
        'google',
        'auth-code',
        'state-jwt',
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(FederatedLinkConflictException);
      expect((err as FederatedLinkConflictException).getStatus()).toBe(409);
    });

    it('belongsToUser (a pinned user) refuses the same way', async () => {
      const idp = conflictSetup({});
      await expect(
        service.belongsToUser(
          {
            idp,
            external: {
              sub: 'new-subject',
              email: 'test@example.com',
              emailVerified: true,
            },
          },
          mockUser as any,
        ),
      ).rejects.toThrow(FederatedLinkConflictException);
      expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
    });

    it('a concurrent link of the same external account is not a conflict', async () => {
      const idp = { ...mockIdp, trustEmail: true } as any;
      let linked = false;
      prisma.federatedIdentity.findUnique.mockImplementation(
        async (args: any) =>
          args.where.userId_identityProviderId && linked
            ? { externalUserId: 'same-subject' }
            : null,
      );
      prisma.user.findMany.mockResolvedValue([mockUser]);
      prisma.federatedIdentity.create.mockImplementation(async () => {
        linked = true;
        throw Object.assign(new Error('unique'), { code: 'P2002' });
      });
      await expect(
        service.resolveFederatedUser(mockRealm, {
          idp,
          external: {
            sub: 'same-subject',
            email: 'test@example.com',
            emailVerified: true,
          },
        }),
      ).resolves.toBe(mockUser);
      expect(events.recordLoginEvent).not.toHaveBeenCalled();
    });
  });

  describe('a WRITABLE LDAP provider that syncs registrations', () => {
    let ldapWrite: { createEntry: jest.Mock };
    const external = {
      sub: 'ext-42',
      email: 'new@example.com',
      emailVerified: true,
      givenName: 'New',
      familyName: 'Person',
      preferredUsername: 'new.person',
    };

    beforeEach(() => {
      ldapWrite = { createEntry: jest.fn() };
      service = new BrokerService(
        lookupsBackedBy(prisma as any) as any,
        prisma as any,
        jwkService as any,
        idpService as any,
        new CryptoService(),
        samlBroker as any,
        events as any,
        undefined,
        undefined,
        ldapWrite as any,
      );
      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ ...mockUser, id: 'new-user' });
    });

    it('creates the entry first (no password) and links the new user to it', async () => {
      ldapWrite.createEntry.mockResolvedValue({
        federationId: 'fed-1',
        externalId: 'uuid-new',
        dn: 'uid=new.person,ou=people',
        undo: jest.fn(),
      });
      await service.resolveFederatedUser(mockRealm, {
        idp: mockIdp as any,
        external,
      });
      expect(ldapWrite.createEntry).toHaveBeenCalledWith('realm-1', {
        username: 'new.person',
        email: 'new@example.com',
        firstName: 'New',
        lastName: 'Person',
      });
      expect(ldapWrite.createEntry.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.user.create.mock.invocationCallOrder[0],
      );
      expect(prisma.user.create.mock.calls[0][0].data).toMatchObject({
        username: 'new.person',
        federationLink: 'fed-1',
        federationExternalId: 'uuid-new',
      });
    });

    it('deletes the account and its entry when LDAP refuses the profile the mappers change', async () => {
      const undo = jest.fn().mockResolvedValue(undefined);
      ldapWrite.createEntry.mockResolvedValue({
        federationId: 'fed-1',
        externalId: 'uuid-new',
        dn: 'uid=new.person,ou=people',
        undo,
      });
      const mappers = {
        apply: jest
          .fn()
          .mockRejectedValue(new BrokeredProfileNotSavedException()),
      };
      service = new BrokerService(
        lookupsBackedBy(prisma as any) as any,
        prisma as any,
        jwkService as any,
        idpService as any,
        new CryptoService(),
        samlBroker as any,
        events as any,
        undefined,
        mappers as any,
        ldapWrite as any,
      );
      prisma.user.delete.mockResolvedValue({});

      await expect(
        service.resolveFederatedUser(mockRealm, {
          idp: mockIdp as any,
          external,
        }),
      ).rejects.toBeInstanceOf(BrokeredProfileNotSavedException);
      expect(prisma.user.delete).toHaveBeenCalledWith({
        where: { id: 'new-user' },
      });
      expect(undo).toHaveBeenCalledTimes(1);
      expect(prisma.user.delete.mock.invocationCallOrder[0]).toBeLessThan(
        undo.mock.invocationCallOrder[0],
      );
    });

    it('creates a local user, as before, when no provider syncs registrations', async () => {
      ldapWrite.createEntry.mockResolvedValue(null);
      await service.resolveFederatedUser(mockRealm, {
        idp: mockIdp as any,
        external,
      });
      expect(prisma.user.create.mock.calls[0][0].data).not.toHaveProperty(
        'federationLink',
      );
    });

    it.each([
      [68, 409, /already exists/],
      [50, 502, /directory/],
    ])(
      'creates no account when LDAP refuses (LDAP %s: %s)',
      async (code, status, message) => {
        ldapWrite.createEntry.mockRejectedValue(
          new LdapOperationError('write', 'refused', code),
        );
        const err = await service
          .resolveFederatedUser(mockRealm, { idp: mockIdp as any, external })
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(BrokeredUserNotCreatedException);
        expect((err as BrokeredUserNotCreatedException).getStatus()).toBe(
          status,
        );
        expect((err as Error).message).toMatch(message);
        expect(prisma.user.create).not.toHaveBeenCalled();
        expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
      },
    );

    it('deletes the entry again when the local create fails', async () => {
      const undo = jest.fn().mockResolvedValue(undefined);
      ldapWrite.createEntry.mockResolvedValue({
        federationId: 'fed-1',
        externalId: 'uuid-new',
        dn: 'uid=new.person,ou=people',
        undo,
      });
      prisma.user.create.mockRejectedValue(new Error('db down'));
      await expect(
        service.resolveFederatedUser(mockRealm, {
          idp: mockIdp as any,
          external,
        }),
      ).rejects.toThrow('db down');
      expect(undo).toHaveBeenCalled();
    });
  });

  describe('organizations', () => {
    let organizations: {
      autoAssignUserByEmailDomain: jest.Mock;
      managedProviderVouchesFor: jest.Mock;
    };

    beforeEach(() => {
      organizations = {
        autoAssignUserByEmailDomain: jest.fn().mockResolvedValue([]),
        managedProviderVouchesFor: jest.fn().mockResolvedValue(false),
      };
      service = new BrokerService(
        lookupsBackedBy(prisma as any) as any,
        prisma as any,
        jwkService as any,
        idpService as any,
        new CryptoService(),
        samlBroker as any,
        events as any,
        organizations as any,
      );
    });

    it('hands the typed address to the provider as its login_hint', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      prisma.client.findUnique.mockResolvedValue(mockClient);
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.signJwt.mockResolvedValue('signed-state-jwt');

      const url = new URL(
        (
          await service.initiateLogin(mockRealm, 'google', {
            client_id: 'my-app',
            redirect_uri: 'https://example.com/callback',
            login_hint: ' bob@corp.example ',
          })
        ).redirectUrl,
      );
      expect(url.searchParams.get('login_hint')).toBe('bob@corp.example');
      // PKCE and the nonce towards the provider are still there.
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');

      const plain = new URL(
        (
          await service.initiateLogin(mockRealm, 'google', {
            client_id: 'my-app',
            redirect_uri: 'https://example.com/callback',
          })
        ).redirectUrl,
      );
      expect(plain.searchParams.has('login_hint')).toBe(false);
    });

    /** A callback for an already linked user, with `userinfo` from the provider. */
    async function callback(idp: typeof mockIdp, userinfo: object) {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue({
        realmId: 'realm-1',
        realmName: 'test-realm',
        alias: 'google',
        clientId: 'my-app',
        redirectUri: 'https://example.com/callback',
      });
      idpService.findByAlias.mockResolvedValue(idp);
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({ access_token: 'at' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(userinfo),
        });
      prisma.federatedIdentity.findUnique.mockResolvedValue({
        userId: 'user-1',
        user: mockUser,
      });
      prisma.user.update.mockResolvedValue(mockUser);
      await handleCallback(mockRealm, 'google', 'code', 'state');
    }

    it('offers the user to the organizations that auto-assign, with the address the provider verified', async () => {
      await callback(
        { ...mockIdp, trustEmail: true },
        { sub: 'ext-1', email: 'bob@corp.example', email_verified: true },
      );
      expect(organizations.autoAssignUserByEmailDomain).toHaveBeenCalledWith(
        'realm-1',
        { id: 'user-1', email: 'bob@corp.example', emailVerified: true },
        { viaIdentityProviderAlias: 'google' },
      );
    });

    it('counts the address as unverified unless the provider is trusted for email and verified it', async () => {
      await callback(mockIdp, {
        sub: 'ext-1',
        email: 'bob@corp.example',
        email_verified: true,
      });
      expect(
        organizations.autoAssignUserByEmailDomain,
      ).toHaveBeenLastCalledWith(
        'realm-1',
        expect.objectContaining({ emailVerified: false }),
        { viaIdentityProviderAlias: 'google' },
      );

      await callback(
        { ...mockIdp, trustEmail: true },
        { sub: 'ext-1', email: 'bob@corp.example' },
      );
      expect(
        organizations.autoAssignUserByEmailDomain,
      ).toHaveBeenLastCalledWith(
        'realm-1',
        expect.objectContaining({ emailVerified: false }),
        { viaIdentityProviderAlias: 'google' },
      );
    });

    it("trusts an organization's own provider for its verified domains only", async () => {
      organizations.managedProviderVouchesFor.mockResolvedValue(true);
      await callback(mockIdp, {
        sub: 'ext-1',
        email: 'bob@corp.example',
        email_verified: true,
      });
      expect(organizations.managedProviderVouchesFor).toHaveBeenCalledWith(
        'realm-1',
        'google',
        'bob@corp.example',
      );
      expect(
        organizations.autoAssignUserByEmailDomain,
      ).toHaveBeenLastCalledWith(
        'realm-1',
        expect.objectContaining({ emailVerified: true }),
        { viaIdentityProviderAlias: 'google' },
      );

      // An OIDC provider must still say it verified the address.
      await callback(mockIdp, { sub: 'ext-1', email: 'bob@corp.example' });
      expect(
        organizations.autoAssignUserByEmailDomain,
      ).toHaveBeenLastCalledWith(
        'realm-1',
        expect.objectContaining({ emailVerified: false }),
        { viaIdentityProviderAlias: 'google' },
      );

      // Outside the organization's domains: not trusted.
      organizations.managedProviderVouchesFor.mockResolvedValue(false);
      await callback(mockIdp, {
        sub: 'ext-1',
        email: 'ceo@elsewhere.example',
        email_verified: true,
      });
      expect(
        organizations.autoAssignUserByEmailDomain,
      ).toHaveBeenLastCalledWith(
        'realm-1',
        expect.objectContaining({ emailVerified: false }),
        { viaIdentityProviderAlias: 'google' },
      );
    });

    it('does not link an existing account by email through an organization provider outside its domains', async () => {
      organizations.managedProviderVouchesFor.mockResolvedValue(false);
      const user = { ...mockUser, email: 'ceo@elsewhere.example' };
      await expect(
        service.belongsToUser(
          {
            idp: mockIdp,
            external: {
              sub: 'ext-9',
              email: 'ceo@elsewhere.example',
              emailVerified: true,
            },
          },
          user,
        ),
      ).resolves.toBe('not_linked');

      organizations.managedProviderVouchesFor.mockResolvedValue(true);
      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.federatedIdentity.create.mockResolvedValue({});
      await expect(
        service.belongsToUser(
          {
            idp: mockIdp,
            external: {
              sub: 'ext-9',
              email: 'ceo@elsewhere.example',
              emailVerified: true,
            },
          },
          user,
        ),
      ).resolves.toBe('linked');
    });
  });

  describe('identity provider mappers', () => {
    let mappers: { apply: jest.Mock };

    beforeEach(() => {
      mappers = { apply: jest.fn().mockResolvedValue(undefined) };
      service = new BrokerService(
        lookupsBackedBy(prisma as any) as any,
        prisma as any,
        jwkService as any,
        idpService as any,
        new CryptoService(),
        samlBroker as any,
        events as any,
        undefined,
        mappers as any,
      );
    });

    const userinfo = {
      sub: 'ext-user-123',
      email: 'test@example.com',
      email_verified: true,
      groups: ['engineering'],
    };

    async function callback(idp: object) {
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.verifyJwt.mockResolvedValue({
        realmId: 'realm-1',
        realmName: 'test-realm',
        alias: 'google',
        clientId: 'my-app',
        redirectUri: 'https://example.com/callback',
      });
      idpService.findByAlias.mockResolvedValue(idp);
      (global.fetch as jest.Mock)
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({ access_token: 'at' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue(userinfo),
        });
      return handleCallback(mockRealm, 'google', 'code', 'state');
    }

    it('runs them at a later sign-in of a linked account (not the first)', async () => {
      prisma.federatedIdentity.findUnique.mockResolvedValue({
        userId: 'user-1',
        user: mockUser,
      });
      prisma.user.update.mockResolvedValue(mockUser);

      await callback(mockIdp);

      // syncUserProfile: the values go to the mappers, which save them
      // (after writing them to a WRITABLE LDAP provider).
      expect(mappers.apply).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'idp-1' }),
        expect.objectContaining({ groups: ['engineering'] }),
        'user-1',
        false,
        expect.objectContaining({ email: 'test@example.com' }),
      );
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('hands the mappers no profile values without syncUserProfile', async () => {
      prisma.federatedIdentity.findUnique.mockResolvedValue({
        userId: 'user-1',
        user: mockUser,
      });

      await callback({ ...mockIdp, syncUserProfile: false });

      expect(mappers.apply).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'user-1',
        false,
        undefined,
      );
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('fails the sign-in when the directory refuses the profile change', async () => {
      prisma.federatedIdentity.findUnique.mockResolvedValue({
        userId: 'user-1',
        user: mockUser,
      });
      mappers.apply.mockRejectedValueOnce(
        new BrokeredProfileNotSavedException(),
      );

      await expect(callback(mockIdp)).rejects.toMatchObject({
        status: 502,
        message: serverText('msgDirectoryUpdateFailed'),
      });
      expect(prisma.authorizationCode.create).not.toHaveBeenCalled();
    });

    it('runs them as the first sign-in for an account it creates', async () => {
      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ ...mockUser, id: 'new-user' });

      await callback(mockIdp);

      expect(mappers.apply).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ groups: ['engineering'] }),
        'new-user',
        true,
        undefined,
      );
    });

    it('runs them as the first sign-in for an account it links by email', async () => {
      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findMany.mockResolvedValue([mockUser]);
      prisma.federatedIdentity.create.mockResolvedValue({});

      await callback({ ...mockIdp, trustEmail: true });

      expect(mappers.apply).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        'user-1',
        true,
        undefined,
      );
    });

    describe('when LDAP refuses the profile a first sign-in changes', () => {
      let deleteLink: jest.Mock;

      beforeEach(() => {
        mappers.apply.mockRejectedValue(new BrokeredProfileNotSavedException());
        deleteLink = jest.fn().mockResolvedValue({ count: 1 });
        (prisma.federatedIdentity as any).deleteMany = deleteLink;
        prisma.user.delete.mockResolvedValue({});
      });

      const refused = (p: Promise<unknown>) =>
        expect(p).rejects.toBeInstanceOf(BrokeredProfileNotSavedException);

      it('takes back the link it made by email', async () => {
        prisma.federatedIdentity.findUnique.mockResolvedValue(null);
        prisma.user.findMany.mockResolvedValue([mockUser]);
        prisma.federatedIdentity.create.mockResolvedValue({});

        await refused(callback({ ...mockIdp, trustEmail: true }));

        expect(deleteLink).toHaveBeenCalledWith({
          where: {
            identityProviderId: 'idp-1',
            externalUserId: 'ext-user-123',
            userId: 'user-1',
          },
        });
        expect(deleteLink.mock.invocationCallOrder[0]).toBeGreaterThan(
          mappers.apply.mock.invocationCallOrder[0],
        );
        expect(prisma.user.delete).not.toHaveBeenCalled();
        expect(prisma.authorizationCode.create).not.toHaveBeenCalled();
      });

      it('deletes the account it created (its link goes with it)', async () => {
        prisma.federatedIdentity.findUnique.mockResolvedValue(null);
        prisma.user.create.mockResolvedValue({ ...mockUser, id: 'new-user' });

        await refused(callback(mockIdp));

        expect(prisma.user.delete).toHaveBeenCalledWith({
          where: { id: 'new-user' },
        });
      });

      it('leaves an existing link alone', async () => {
        prisma.federatedIdentity.findUnique.mockResolvedValue({
          userId: 'user-1',
          user: mockUser,
        });

        await refused(callback(mockIdp));

        expect(deleteLink).not.toHaveBeenCalled();
        expect(prisma.user.delete).not.toHaveBeenCalled();
      });

      it('leaves a link a concurrent sign-in made', async () => {
        prisma.federatedIdentity.findUnique
          .mockResolvedValueOnce(null) // no link by subject
          .mockResolvedValueOnce(null) // the user has none for the provider
          .mockResolvedValueOnce({ externalUserId: 'ext-user-123' });
        prisma.user.findMany.mockResolvedValue([mockUser]);
        prisma.federatedIdentity.create.mockRejectedValue({ code: 'P2002' });

        await refused(callback({ ...mockIdp, trustEmail: true }));

        expect(deleteLink).not.toHaveBeenCalled();
      });

      it('takes nothing back for any other failure', async () => {
        mappers.apply.mockRejectedValue(new Error('database down'));
        prisma.federatedIdentity.findUnique.mockResolvedValue(null);
        prisma.user.findMany.mockResolvedValue([mockUser]);
        prisma.federatedIdentity.create.mockResolvedValue({});

        await expect(
          callback({ ...mockIdp, trustEmail: true }),
        ).rejects.toThrow('database down');
        expect(deleteLink).not.toHaveBeenCalled();
      });

      it('takes back the link it made for a pinned user', async () => {
        prisma.federatedIdentity.findUnique.mockResolvedValue(null);
        prisma.federatedIdentity.create.mockResolvedValue({});
        const identity = {
          idp: { ...mockIdp, trustEmail: true } as any,
          external: {
            sub: 'ext-user-123',
            email: 'test@example.com',
            emailVerified: true,
          },
        };

        await refused(service.belongsToUser(identity, mockUser as any));

        expect(deleteLink).toHaveBeenCalledWith({
          where: {
            identityProviderId: 'idp-1',
            externalUserId: 'ext-user-123',
            userId: 'user-1',
          },
        });
      });
    });

    it('does not run them when the sign-in is refused', async () => {
      prisma.federatedIdentity.findUnique.mockResolvedValue(null);

      await expect(callback({ ...mockIdp, linkOnly: true })).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mappers.apply).not.toHaveBeenCalled();
    });

    it('runs them for a pinned user the identity belongs to, never for another', async () => {
      const identity = {
        idp: mockIdp as any,
        external: { sub: 'ext-user-123', claims: { groups: ['x'] } },
      };
      prisma.federatedIdentity.findUnique.mockResolvedValueOnce({
        userId: 'user-1',
      });
      expect(await service.belongsToUser(identity, mockUser as any)).toBe(
        'linked',
      );
      expect(mappers.apply).toHaveBeenCalledWith(
        mockIdp,
        { groups: ['x'] },
        'user-1',
        false,
        undefined,
      );

      mappers.apply.mockClear();
      prisma.federatedIdentity.findUnique.mockResolvedValueOnce({
        userId: 'other',
      });
      expect(await service.belongsToUser(identity, mockUser as any)).toBe(
        'other_user',
      );
      expect(mappers.apply).not.toHaveBeenCalled();
    });
  });

  // ─── Account linking (account console) ─────────────────────

  describe('account linking', () => {
    const crypto = new CryptoService();
    const link = {
      userId: 'user-1',
      session: crypto.sha256('session-token'),
      nonce: crypto.sha256('link-nonce'),
    };
    const state: BrokerState = {
      realmId: 'realm-1',
      realmName: 'test-realm',
      alias: 'google',
      link,
    };
    const identity = {
      idp: mockIdp as never,
      external: {
        sub: 'google-sub-1',
        email: 'other@gmail.example',
        preferredUsername: 'jdoe',
      },
    };
    const activeSession = () => ({
      realmId: 'realm-1',
      userId: 'user-1',
      expiresAt: new Date(Date.now() + 3_600_000),
      lastActivityAt: new Date(),
      rememberMe: false,
      user: mockUser,
    });

    beforeEach(() => {
      prisma.loginSession.findUnique.mockResolvedValue(activeSession());
      prisma.federatedIdentity.findUnique.mockResolvedValue(null);
      prisma.federatedIdentity.create.mockResolvedValue({});
    });

    it('starts at the provider with the link in the signed state', async () => {
      idpService.findByAlias.mockResolvedValue(mockIdp);
      prisma.realmSigningKey.findFirst.mockResolvedValue(mockSigningKey);
      jwkService.signJwt.mockResolvedValue('signed-state-jwt');

      const url = new URL(
        await service.initiateAccountLink(mockRealm, 'google', link),
      );
      expect(url.searchParams.get('state')).toBe('signed-state-jwt');
      const payload = jwkService.signJwt.mock.calls[0][0];
      expect(payload).toMatchObject({ alias: 'google', link });
      expect(payload.browserHash).toBeUndefined();
      expect(payload.clientId).toBeUndefined();
      expect(payload.noClient).toBeUndefined();
    });

    it('refuses a disabled provider', async () => {
      idpService.findByAlias.mockResolvedValue({ ...mockIdp, enabled: false });
      await expect(
        service.initiateAccountLink(mockRealm, 'google', link),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('links the account to the user and records it', async () => {
      const result = await service.completeAccountLink(
        mockRealm,
        state,
        identity,
        'link-nonce',
        { ipAddress: '203.0.113.7' },
      );
      expect(result).toEqual({
        ok: true,
        provider: 'Google',
        alreadyLinked: false,
      });
      expect(prisma.federatedIdentity.create).toHaveBeenCalledWith({
        data: {
          userId: 'user-1',
          identityProviderId: 'idp-1',
          externalUserId: 'google-sub-1',
          externalUsername: 'jdoe',
          externalEmail: 'other@gmail.example',
        },
      });
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'FEDERATED_IDENTITY_LINK',
          userId: 'user-1',
          ipAddress: '203.0.113.7',
        }),
      );
    });

    it('takes the link back when LDAP refuses the profile the mappers change', async () => {
      const mappers = {
        apply: jest
          .fn()
          .mockRejectedValue(new BrokeredProfileNotSavedException()),
      };
      service = new BrokerService(
        lookupsBackedBy(prisma as any) as any,
        prisma as any,
        jwkService as any,
        idpService as any,
        new CryptoService(),
        samlBroker as any,
        events as any,
        undefined,
        mappers as any,
      );
      const deleteLink = jest.fn().mockResolvedValue({ count: 1 });
      (prisma.federatedIdentity as any).deleteMany = deleteLink;

      await expect(
        service.completeAccountLink(mockRealm, state, identity, 'link-nonce', {
          ipAddress: '203.0.113.7',
        }),
      ).rejects.toBeInstanceOf(BrokeredProfileNotSavedException);
      expect(deleteLink).toHaveBeenCalledWith({
        where: {
          identityProviderId: 'idp-1',
          externalUserId: 'google-sub-1',
          userId: 'user-1',
        },
      });
      expect(events.recordLoginEvent).not.toHaveBeenCalled();
    });

    it.each([
      ['no link cookie', undefined],
      ['another link cookie', 'other-nonce'],
    ])('refuses with %s (another browser)', async (_label, cookie) => {
      const result = await service.completeAccountLink(
        mockRealm,
        state,
        identity,
        cookie,
      );
      expect(result).toMatchObject({ ok: false, reason: 'browser' });
      expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
    });

    it.each([
      ['gone', null],
      [
        'expired',
        { ...activeSession(), expiresAt: new Date(Date.now() - 1000) },
      ],
      ["another user's", { ...activeSession(), userId: 'user-2' }],
      ['of another realm', { ...activeSession(), realmId: 'realm-2' }],
      [
        'of a disabled user',
        { ...activeSession(), user: { ...mockUser, enabled: false } },
      ],
    ])('refuses when the session is %s', async (_label, session) => {
      prisma.loginSession.findUnique.mockResolvedValue(session);
      const result = await service.completeAccountLink(
        mockRealm,
        state,
        identity,
        'link-nonce',
      );
      expect(result).toMatchObject({ ok: false, reason: 'session' });
      expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
    });

    it('never takes an account linked to another user', async () => {
      prisma.federatedIdentity.findUnique.mockResolvedValueOnce({
        userId: 'user-2',
      });
      const result = await service.completeAccountLink(
        mockRealm,
        state,
        identity,
        'link-nonce',
      );
      expect(result).toMatchObject({ ok: false, reason: 'other_user' });
      expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
    });

    it('says when the account is already linked to this user', async () => {
      prisma.federatedIdentity.findUnique.mockResolvedValueOnce({
        userId: 'user-1',
      });
      const result = await service.completeAccountLink(
        mockRealm,
        state,
        identity,
        'link-nonce',
      );
      expect(result).toEqual({
        ok: true,
        provider: 'Google',
        alreadyLinked: true,
      });
      expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
    });

    it("never replaces the user's link to the same provider", async () => {
      prisma.federatedIdentity.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'link-old' });
      const result = await service.completeAccountLink(
        mockRealm,
        state,
        identity,
        'link-nonce',
      );
      expect(result).toMatchObject({ ok: false, reason: 'provider_linked' });
      expect(prisma.federatedIdentity.create).not.toHaveBeenCalled();
    });

    it('reports a concurrent link of the same account to someone else', async () => {
      prisma.federatedIdentity.create.mockRejectedValue({ code: 'P2002' });
      prisma.federatedIdentity.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ userId: 'user-2' });
      const result = await service.completeAccountLink(
        mockRealm,
        state,
        identity,
        'link-nonce',
      );
      expect(result).toMatchObject({ ok: false, reason: 'other_user' });
    });
  });
});
