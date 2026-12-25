import { lookupsBackedBy } from '../cache/cached-lookups.mock.js';
// Mock modules that transitively import jose (ESM-only) to avoid parse errors
jest.mock('../crypto/jwk.service.js', () => ({
  JwkService: jest.fn(),
}));

import { AuthService } from './auth.service.js';
import { OAuthTokenError } from './oauth-token-error.js';
import { ApiKeyRejectedError } from '../service-accounts/api-key-access.js';
import { ClientAuthenticator } from '../client-auth/client-authenticator.js';
import { ClientCertificateResolverRegistry } from '../client-auth/client-certificate-resolver.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';
import { ACR_PASSWORD, ACR_MFA } from '../step-up/step-up.service.js';
import { SessionRiskEnrollment } from '../continuous-verification/session-risk-enrollment.service.js';
import { ProtocolMapperExecutor } from '../scopes/protocol-mapper.executor.js';
import { ScopesService } from '../scopes/scopes.service.js';
import { Logger } from '@nestjs/common';

/**
 * Assert that the given promise rejects with an {@link OAuthTokenError}
 * carrying the expected RFC 6749 §5.2 `error` code (and optional HTTP status).
 */
async function expectOAuthError(
  promise: Promise<unknown>,
  expectedCode: string,
  expectedStatus?: number,
): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(OAuthTokenError);
  try {
    await promise;
  } catch (err) {
    const tokenError = err as OAuthTokenError;
    expect(tokenError.code).toBe(expectedCode);
    expect((tokenError.getResponse() as { error: string }).error).toBe(
      expectedCode,
    );
    if (expectedStatus !== undefined) {
      expect(tokenError.httpStatus).toBe(expectedStatus);
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers & fixtures
// ---------------------------------------------------------------------------

const FAKE_ACCESS_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.fake-access-token';
const FAKE_ID_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.fake-id-token';
const FAKE_REFRESH_TOKEN_RAW = 'aabbccdd00112233';
const FAKE_REFRESH_TOKEN_HASH = 'hashed-refresh-token';
const FAKE_AT_HASH = 'at-hash-value';

const realm = {
  id: 'realm-1',
  name: 'test-realm',
  displayName: 'Test Realm',
  enabled: true,
  accessTokenLifespan: 300,
  refreshTokenLifespan: 1800,
  createdAt: new Date('2025-01-01'),
  updatedAt: new Date('2025-01-01'),
} as Realm;

const signingKey = {
  id: 'key-1',
  realmId: realm.id,
  kid: 'kid-1',
  algorithm: 'RS256',
  publicKey: '-----BEGIN PUBLIC KEY-----\nfake\n-----END PUBLIC KEY-----',
  privateKey: '-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----',
  active: true,
  createdAt: new Date('2025-01-01'),
};

const dbUser = {
  id: 'user-1',
  realmId: realm.id,
  username: 'testuser',
  email: 'test@example.com',
  emailVerified: true,
  firstName: 'Test',
  lastName: 'User',
  enabled: true,
  passwordHash: '$argon2id$hashed',
  createdAt: new Date(),
  updatedAt: new Date(),
};

const dbClient = {
  id: 'client-db-id',
  realmId: realm.id,
  clientId: 'my-client',
  clientSecret: '$argon2id$hashed-secret',
  clientType: 'CONFIDENTIAL',
  enabled: true,
  grantTypes: ['client_credentials', 'refresh_token', 'authorization_code'],
  redirectUris: ['https://app.example.com/callback'],
  webOrigins: [],
  createdAt: new Date(),
  updatedAt: new Date(),
};

const publicClient = {
  ...dbClient,
  id: 'public-client-db-id',
  clientId: 'public-client',
  clientType: 'PUBLIC',
  clientSecret: null as string | null,
};

// ---------------------------------------------------------------------------
// Mock factories
// ---------------------------------------------------------------------------

function createMockCryptoService() {
  return {
    hashPassword: jest.fn(),
    verifyPassword: jest.fn(),
    generateSecret: jest.fn().mockReturnValue(FAKE_REFRESH_TOKEN_RAW),
    sha256: jest.fn().mockReturnValue(FAKE_REFRESH_TOKEN_HASH),
  };
}

function createMockJwkService() {
  return {
    signJwt: jest.fn().mockResolvedValue(FAKE_ACCESS_TOKEN),
    computeAtHash: jest.fn().mockReturnValue(FAKE_AT_HASH),
    computeChash: jest.fn().mockReturnValue('fake-c-hash'),
    generateRsaKeyPair: jest.fn(),
    verifyJwt: jest.fn(),
    publicKeyToJwk: jest.fn(),
  };
}

function createMockScopesService() {
  return {
    parseAndValidate: jest.fn().mockReturnValue(['openid']),
    getClaimsForScopes: jest.fn().mockReturnValue(new Set(['sub'])),
    hasOpenidScope: jest.fn().mockReturnValue(true),
    toString: jest
      .fn()
      .mockImplementation((scopes: string[]) => scopes.join(' ')),
    getClientEffectiveScopes: jest.fn().mockResolvedValue(['openid']),
    getScopeMappers: jest.fn().mockResolvedValue([]),
    resolveClientScopes: jest.fn().mockResolvedValue([]),
    organizationsForClaim: jest.fn().mockResolvedValue([]),
  };
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('AuthService', () => {
  let service: AuthService;
  let prisma: MockPrismaService;
  let crypto: ReturnType<typeof createMockCryptoService>;
  let jwkService: ReturnType<typeof createMockJwkService>;
  let scopesService: ReturnType<typeof createMockScopesService>;
  let bruteForceService: {
    checkLocked: jest.Mock;
    checkIpLocked: jest.Mock;
    recordIpFailure: jest.Mock;
    recordFailure: jest.Mock;
    resetFailures: jest.Mock;
    checkTotpRateLimit: jest.Mock;
    recordTotpFailure: jest.Mock;
    resetTotpFailures: jest.Mock;
  };
  let mfaService: Record<string, jest.Mock>;
  let backchannel: { notifySessionsEnded: jest.Mock };
  let usage: { record: jest.Mock };
  let networkContext: { captureNetworkContext: jest.Mock };
  let serviceAccounts: { authorizeApiKey: jest.Mock };
  let events: { recordLoginEvent: jest.Mock };
  let metrics: { authTokenIssuedTotal: { inc: jest.Mock } };
  /** The id lists of every `DELETE FROM "sessions"` the service ran. */
  const deletedSessions = () =>
    prisma.$queryRaw.mock.calls
      .filter((call) =>
        (call[0] as string[]).join('?').includes('DELETE FROM "sessions"'),
      )
      .map((call) => call[1] as string[]);

  beforeEach(() => {
    prisma = createMockPrismaService();
    crypto = createMockCryptoService();
    jwkService = createMockJwkService();
    scopesService = createMockScopesService();

    bruteForceService = {
      checkLocked: jest.fn().mockReturnValue({ locked: false }),
      checkIpLocked: jest.fn().mockResolvedValue({ locked: false }),
      recordIpFailure: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
      resetFailures: jest.fn().mockResolvedValue(undefined),
      checkTotpRateLimit: jest
        .fn()
        .mockResolvedValue({ blocked: false, remainingAttempts: 5 }),
      recordTotpFailure: jest.fn().mockResolvedValue(undefined),
      resetTotpFailures: jest.fn().mockResolvedValue(undefined),
    };
    mfaService = {
      isMfaEnabled: jest.fn().mockResolvedValue(false),
      isMfaRequired: jest.fn().mockReturnValue(false),
      createMfaChallenge: jest.fn(),
      validateMfaChallenge: jest.fn(),
      verifyTotp: jest.fn(),
      verifyRecoveryCode: jest.fn(),
      verifySecondFactor: jest.fn().mockResolvedValue({ verified: false }),
    };
    // The real executor: the mappers come from scopesService.getScopeMappers
    // (none unless a test sets them).
    const protocolMapperExecutor = new ProtocolMapperExecutor();

    const eventsService = {
      recordLoginEvent: jest.fn().mockResolvedValue(undefined),
      recordAdminEvent: jest.fn().mockResolvedValue(undefined),
    };
    const metricsService = {
      authLoginTotal: { inc: jest.fn() },
      authTokenIssuedTotal: { inc: jest.fn() },
      activeSessionsTotal: { inc: jest.fn(), dec: jest.fn() },
    };

    const customAttributesService = {
      getOidcClaimsForUser: jest.fn().mockResolvedValue({}),
    };

    backchannel = { notifySessionsEnded: jest.fn() };
    usage = { record: jest.fn().mockResolvedValue(undefined) };
    // Continuous verification's enrollment is the real one; its writes go
    // to the Prisma mock and its geo-IP capture is mocked.
    (prisma as any).sessionRiskProfile = {
      create: jest.fn().mockResolvedValue({}),
    };
    networkContext = {
      captureNetworkContext: jest.fn().mockResolvedValue({}),
    };
    serviceAccounts = { authorizeApiKey: jest.fn() };
    events = eventsService;
    metrics = metricsService;
    const lookups = lookupsBackedBy(prisma as any) as any;
    service = new AuthService(
      lookups,
      prisma as any,
      crypto as any,
      jwkService as any,
      scopesService as any,
      bruteForceService as any,
      mfaService as any,
      protocolMapperExecutor as any,
      eventsService as any,
      metricsService as any,
      customAttributesService as any,
      // Client authentication is the real ClientAuthenticator. Client secrets
      // go through ClientSecretService, which has its own spec; here it defers
      // to the crypto mock.
      new ClientAuthenticator(
        lookups,
        {
          verify: (
            client: { clientSecret: string | null },
            presented: string,
          ) => crypto.verifyPassword(client.clientSecret, presented),
        } as any,
        new ClientCertificateResolverRegistry(),
        { enabled: false },
        { retryAfter: async () => null, recordFailure: async () => {} } as any,
      ),
      usage as any,
      serviceAccounts as any,
      undefined,
      undefined,
      backchannel as any,
      new SessionRiskEnrollment(prisma as any, networkContext as any),
    );
  });

  // -----------------------------------------------------------------------
  // Common setup helpers
  // -----------------------------------------------------------------------

  /** Set up the mocks so client validation passes for the confidential client. */
  function setupValidClient(client = dbClient) {
    prisma.client.findUnique.mockResolvedValue(client);
    crypto.verifyPassword.mockResolvedValue(true);
  }

  /** Set up signing key so issueTokens can proceed. */
  function setupSigningKey() {
    prisma.realmSigningKey.findFirst.mockResolvedValue(signingKey);
  }

  /** Set up roles query to return empty arrays. */
  function setupEmptyRoles() {
    prisma.userRole.findMany.mockResolvedValue([]);
    (prisma as any).userGroup.findMany.mockResolvedValue([]);
  }

  /** Set up session creation. */
  function setupSessionCreate(sessionId = 'session-1') {
    prisma.session.create.mockResolvedValue({ id: sessionId });
  }

  /** Set up refresh token creation. */
  function setupRefreshTokenCreate() {
    prisma.refreshToken.create.mockResolvedValue({ id: 'rt-1' });
  }

  /** Convenience: set up everything needed for a successful token issue. */
  function setupForTokenIssuance(client = dbClient) {
    setupValidClient(client);
    setupSigningKey();
    setupEmptyRoles();
    setupSessionCreate();
    setupRefreshTokenCreate();
  }

  /** An authorization code as the authorization endpoint stored it. */
  const issuedCode = (overrides: Record<string, unknown> = {}) => ({
    id: 'authcode-1',
    code: 'valid-auth-code',
    clientId: dbClient.id,
    userId: dbUser.id,
    redirectUri: 'https://app.example.com/callback',
    scope: null as string | null,
    nonce: null as string | null,
    codeChallenge: null as string | null,
    codeChallengeMethod: null as string | null,
    acrValues: null as string | null,
    satisfiedAcr: null as string | null,
    amr: ['pwd'],
    resource: [] as string[],
    used: true,
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: new Date(),
    ...overrides,
  });

  /**
   * A user's tokens through the authorization code grant, which stands in
   * here for every grant that signs a user in (the password grant did
   * before 1.0 removed it). `scope` and `resource` are the authorization
   * request's, stored with the code; `body` adds token request parameters.
   */
  function codeGrant(
    opts: {
      scope?: string;
      resource?: string[];
      body?: Record<string, string>;
      realm?: Realm;
      ip?: string;
      userAgent?: string;
    } = {},
  ) {
    prisma.authorizationCode.update.mockResolvedValue(
      issuedCode({ scope: opts.scope ?? null, resource: opts.resource ?? [] }),
    );
    prisma.user.findUnique.mockResolvedValue(dbUser);
    return service.handleTokenRequest(
      opts.realm ?? realm,
      {
        grant_type: 'authorization_code',
        code: 'valid-auth-code',
        client_id: 'my-client',
        client_secret: 'correct-secret',
        redirect_uri: 'https://app.example.com/callback',
        ...opts.body,
      },
      opts.ip,
      opts.userAgent,
    );
  }

  // -----------------------------------------------------------------------
  // Unsupported grant type
  // -----------------------------------------------------------------------

  describe('handleTokenRequest - unsupported grant type', () => {
    it('should throw unsupported_grant_type for an unknown grant_type', async () => {
      await expectOAuthError(
        service.handleTokenRequest(realm, { grant_type: 'magic' }),
        'unsupported_grant_type',
        400,
      );
    });

    it('should throw invalid_request when grant_type is missing', async () => {
      await expectOAuthError(
        service.handleTokenRequest(realm, {}),
        'invalid_request',
        400,
      );
    });
  });

  // -----------------------------------------------------------------------
  // validateClient
  // -----------------------------------------------------------------------

  describe('validateClient (via the client_credentials grant)', () => {
    const cc = (body: Record<string, string>) =>
      service.handleTokenRequest(realm, {
        grant_type: 'client_credentials',
        ...body,
      });

    it('should throw invalid_client when client_id is missing', async () => {
      await expectOAuthError(cc({ client_id: '' }), 'invalid_client', 401);
    });

    it('should throw invalid_client when client does not exist', async () => {
      prisma.client.findUnique.mockResolvedValue(null);

      await expectOAuthError(
        cc({ client_id: 'nonexistent', client_secret: 'secret' }),
        'invalid_client',
        401,
      );
    });

    it('should throw invalid_client when client is disabled', async () => {
      prisma.client.findUnique.mockResolvedValue({
        ...dbClient,
        enabled: false,
      });

      await expectOAuthError(
        cc({ client_id: 'my-client', client_secret: 'secret' }),
        'invalid_client',
        401,
      );
    });

    it('should throw invalid_client when client_secret is wrong for a confidential client', async () => {
      prisma.client.findUnique.mockResolvedValue(dbClient);
      crypto.verifyPassword.mockResolvedValue(false);

      await expectOAuthError(
        cc({ client_id: 'my-client', client_secret: 'wrong-secret' }),
        'invalid_client',
        401,
      );
    });

    it('should throw invalid_client when confidential client has no secret configured', async () => {
      prisma.client.findUnique.mockResolvedValue({
        ...dbClient,
        clientSecret: null,
      });

      await expectOAuthError(
        cc({ client_id: 'my-client', client_secret: 'some-secret' }),
        'invalid_client',
        401,
      );
    });

    it('should throw invalid_client when confidential client receives no client_secret', async () => {
      prisma.client.findUnique.mockResolvedValue(dbClient);

      await expectOAuthError(
        cc({ client_id: 'my-client' }),
        'invalid_client',
        401,
      );
    });

    it('should throw unauthorized_client when grant type is not allowed for the client', async () => {
      prisma.client.findUnique.mockResolvedValue({
        ...dbClient,
        grantTypes: ['authorization_code'],
      });
      crypto.verifyPassword.mockResolvedValue(true);

      await expectOAuthError(
        cc({ client_id: 'my-client', client_secret: 'secret' }),
        'unauthorized_client',
        400,
      );
    });

    it('should succeed for a valid confidential client', async () => {
      setupForTokenIssuance();

      const result = await cc({
        client_id: 'my-client',
        client_secret: 'correct-secret',
        scope: 'openid',
      });

      expect(result.access_token).toBeDefined();
    });

    it('should not require client_secret for a public client (PKCE instead)', async () => {
      setupForTokenIssuance(publicClient as any);
      // The verifier hashes to the stored challenge.
      crypto.sha256.mockImplementation((value: string) =>
        value === 'the-verifier' ? 'aabbccdd' : FAKE_REFRESH_TOKEN_HASH,
      );
      prisma.authorizationCode.update.mockResolvedValue(
        issuedCode({
          clientId: publicClient.id,
          codeChallenge: Buffer.from('aabbccdd', 'hex').toString('base64url'),
          codeChallengeMethod: 'S256',
        }),
      );
      prisma.user.findUnique.mockResolvedValue(dbUser);

      const result = await service.handleTokenRequest(realm, {
        grant_type: 'authorization_code',
        code: 'valid-auth-code',
        client_id: 'public-client',
        redirect_uri: 'https://app.example.com/callback',
        code_verifier: 'the-verifier',
      });

      expect(result.access_token).toBeDefined();
      // No client secret was checked.
      expect(crypto.verifyPassword).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // The password grant, removed in 1.0
  // -----------------------------------------------------------------------

  describe('the password grant and its mfa_otp continuation, removed in 1.0', () => {
    /** A client stored before 1.0 that still lists them. */
    const legacyClient = {
      ...dbClient,
      grantTypes: [
        ...dbClient.grantTypes,
        'password',
        'urn:ietf:params:oauth:grant-type:mfa-otp',
      ],
    };

    /** Nothing about the client or any user was looked at. */
    const expectNothingLookedUp = () => {
      expect(prisma.client.findUnique).not.toHaveBeenCalled();
      expect(prisma.client.findFirst).not.toHaveBeenCalled();
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(prisma.user.findFirst).not.toHaveBeenCalled();
      expect(prisma.user.findMany).not.toHaveBeenCalled();
      expect(crypto.verifyPassword).not.toHaveBeenCalled();
      expect(bruteForceService.checkIpLocked).not.toHaveBeenCalled();
      expect(bruteForceService.checkLocked).not.toHaveBeenCalled();
      expect(bruteForceService.recordFailure).not.toHaveBeenCalled();
      expect(bruteForceService.recordIpFailure).not.toHaveBeenCalled();
      expect(mfaService.createMfaChallenge).not.toHaveBeenCalled();
      expect(prisma.session.create).not.toHaveBeenCalled();
      expect(jwkService.signJwt).not.toHaveBeenCalled();
    };

    beforeEach(() => {
      setupForTokenIssuance(legacyClient as typeof dbClient);
      prisma.user.findUnique.mockResolvedValue(dbUser);
      prisma.client.findUnique.mockClear();
      crypto.verifyPassword.mockClear();
    });

    it.each([
      'password',
      'mfa_otp',
      'urn:ietf:params:oauth:grant-type:mfa-otp',
    ])(
      'answers grant_type=%s unsupported_grant_type, before any client or user lookup',
      async (grantType) => {
        await expectOAuthError(
          service.handleTokenRequest(
            realm,
            {
              grant_type: grantType,
              client_id: 'my-client',
              client_secret: 'correct-secret',
              username: 'testuser',
              password: 'pass',
              mfa_token: 'mfa-token',
              otp: '123456',
            },
            '203.0.113.9',
          ),
          'unsupported_grant_type',
          400,
        );
        expectNothingLookedUp();
      },
    );

    it.each([
      ['a public client', { client_id: 'public-client' }],
      ['no client at all', {}],
      ['an unknown client', { client_id: 'nobody', client_secret: 'x' }],
    ])(
      'answers the same for %s, whatever the credentials',
      async (_label, client) => {
        await expectOAuthError(
          service.handleTokenRequest(realm, {
            grant_type: 'password',
            username: 'nobody',
            password: 'wrong',
            ...client,
          }),
          'unsupported_grant_type',
          400,
        );
        expectNothingLookedUp();
      },
    );

    it('answers the same with HTTP Basic client authentication', async () => {
      const basic = Buffer.from('my-client:correct-secret').toString('base64');
      await expectOAuthError(
        service.handleTokenRequest(
          realm,
          { grant_type: 'password', username: 'testuser', password: 'pass' },
          '203.0.113.9',
          undefined,
          { authorization: `Basic ${basic}` },
        ),
        'unsupported_grant_type',
        400,
      );
      expectNothingLookedUp();
    });

    it('still lets a legacy client use the grants it keeps', async () => {
      const result = await codeGrant({ scope: 'openid' });
      expect(result.access_token).toBe(FAKE_ACCESS_TOKEN);
    });
  });

  // -----------------------------------------------------------------------
  // A user's sign-in (authorization_code standing in for every user grant)
  // -----------------------------------------------------------------------

  describe('a user sign-in', () => {
    it('includes acr in the access token (RFC 9068, finding #12)', async () => {
      setupForTokenIssuance();

      await codeGrant({ scope: 'openid' });

      // signJwt is called for the access token first, then the id_token.
      const accessTokenPayload = jwkService.signJwt.mock.calls[0][0];
      expect(accessTokenPayload).toHaveProperty('acr');
    });

    it('signs in even when evicting older sessions at the cap fails', async () => {
      setupForTokenIssuance();
      prisma.session.findMany.mockResolvedValue([
        { id: 'old-1' },
        { id: 'old-2' },
      ]);
      prisma.$queryRaw.mockRejectedValue(
        new Error('Transaction failed due to a write conflict or a deadlock'),
      );

      const result = await codeGrant({
        realm: { ...realm, maxSessionsPerUser: 2 } as typeof realm,
        ip: '127.0.0.1',
        userAgent: 'jest-agent',
      });

      expect(result.refresh_token).toBe(FAKE_REFRESH_TOKEN_RAW);
      // One statement: the cascade removes the evicted sessions' tokens.
      expect(deletedSessions()).toEqual([['old-1']]);
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      // Nothing was evicted, so nothing is announced.
      expect(backchannel.notifySessionsEnded).not.toHaveBeenCalled();
    });

    describe('the session cap and offline sessions', () => {
      type Limiter = {
        enforceSessionLimit(
          realm: Realm,
          session: {
            id: string;
            data: { userId: string; createdAt: Date };
          },
          isOffline: boolean,
        ): Promise<void>;
      };
      const newSession = {
        id: 'new-session',
        data: { userId: dbUser.id, createdAt: new Date() },
      };
      const capped = { ...realm, maxSessionsPerUser: 2 } as Realm;

      it('counts and evicts only normal sessions', async () => {
        prisma.session.findMany.mockResolvedValue([
          { id: 'old-1' },
          { id: 'old-2' },
        ]);
        const evicted = [
          { id: 'old-1', userId: dbUser.id, clientIds: ['my-client'] },
        ];
        prisma.$queryRaw.mockResolvedValue(evicted);

        await (service as unknown as Limiter).enforceSessionLimit(
          capped,
          newSession,
          false,
        );

        // Offline sessions (any offline refresh token, even a revoked one
        // left by a refresh that narrowed the scope) are not candidates.
        expect(prisma.session.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              refreshTokens: { none: { isOffline: true } },
            }),
          }),
        );
        expect(deletedSessions()).toEqual([['old-1']]);
        // The evicted session's clients are told (back-channel logout).
        expect(backchannel.notifySessionsEnded).toHaveBeenCalledWith(
          capped,
          evicted,
        );
      });

      it('evicts nothing when the new session is offline', async () => {
        prisma.session.findMany.mockResolvedValue([
          { id: 'old-1' },
          { id: 'old-2' },
        ]);

        await (service as unknown as Limiter).enforceSessionLimit(
          capped,
          newSession,
          true,
        );

        expect(prisma.session.findMany).not.toHaveBeenCalled();
        expect(deletedSessions()).toEqual([]);
        expect(backchannel.notifySessionsEnded).not.toHaveBeenCalled();
      });
    });

    it('should return a valid token response', async () => {
      setupForTokenIssuance();

      const result = await codeGrant({
        scope: 'openid',
        ip: '127.0.0.1',
        userAgent: 'jest-agent',
      });

      expect(result).toEqual(
        expect.objectContaining({
          access_token: FAKE_ACCESS_TOKEN,
          token_type: 'Bearer',
          expires_in: realm.accessTokenLifespan,
          refresh_token: FAKE_REFRESH_TOKEN_RAW,
          scope: 'openid',
          id_token: FAKE_ACCESS_TOKEN, // signJwt mock returns same value for both calls
        }),
      );
      // OIDC Session Management: a session_state is now emitted.
      expect(result).toHaveProperty('session_state');

      // Verify session was created with ip and user agent, and with its
      // realm and the OAuth client_id it was issued to (before 0.17.0 the
      // grants left realm_id '' and client_id null).
      expect(prisma.session.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: dbUser.id,
            realmId: realm.id,
            clientId: 'my-client',
            ipAddress: '127.0.0.1',
            userAgent: 'jest-agent',
          }),
        }),
      );

      // The new session and its refresh token are written together, so no
      // concurrent login can evict the session before it has a token.
      expect(prisma.session.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            refreshTokens: {
              create: expect.objectContaining({
                tokenHash: FAKE_REFRESH_TOKEN_HASH,
              }),
            },
          }),
        }),
      );
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();

      // The user is counted as active this month (instance usage).
      expect(usage.record).toHaveBeenCalledWith(realm.id, dbUser.id);
    });
  });

  // A new session goes under continuous verification where the realm has
  // adaptive authentication on. Every grant that creates a session does it
  // in issueTokens; the authorization code grant stands for them here.
  describe('continuous verification of a new session', () => {
    const signIn = (signInRealm: Realm) => {
      setupForTokenIssuance();
      return codeGrant({
        realm: signInRealm,
        scope: 'openid',
        ip: '203.0.113.5',
        userAgent: 'jest-agent',
      });
    };
    const profileCreate = () =>
      (prisma as any).sessionRiskProfile.create as jest.Mock;

    it('creates the risk profile of the session in a realm with adaptive authentication on', async () => {
      const result = await signIn({ ...realm, adaptiveAuthEnabled: true });
      await new Promise((resolve) => setImmediate(resolve));

      expect(profileCreate()).toHaveBeenCalledWith({
        data: {
          sessionId: result.session_state,
          realmId: realm.id,
          userId: dbUser.id,
          clientId: 'my-client',
        },
      });
      // After the session is written: the profile references it.
      expect(prisma.session.create.mock.invocationCallOrder[0]).toBeLessThan(
        profileCreate().mock.invocationCallOrder[0],
      );
      expect(networkContext.captureNetworkContext).toHaveBeenCalledWith(
        result.session_state,
        realm.id,
        dbUser.id,
        '203.0.113.5',
      );
    });

    it('creates none in a realm with adaptive authentication off', async () => {
      await signIn({ ...realm, adaptiveAuthEnabled: false });
      await new Promise((resolve) => setImmediate(resolve));

      expect(prisma.session.create).toHaveBeenCalled();
      expect(profileCreate()).not.toHaveBeenCalled();
      expect(networkContext.captureNetworkContext).not.toHaveBeenCalled();
    });

    it('does not fail the sign-in when the profile cannot be created', async () => {
      profileCreate().mockRejectedValue(new Error('database unavailable'));

      const result = await signIn({ ...realm, adaptiveAuthEnabled: true });
      await new Promise((resolve) => setImmediate(resolve));

      expect(result).toEqual(
        expect.objectContaining({
          access_token: FAKE_ACCESS_TOKEN,
          refresh_token: FAKE_REFRESH_TOKEN_RAW,
        }),
      );
      expect(profileCreate()).toHaveBeenCalled();
    });

    it('does not make the sign-in wait for the geo-IP capture', async () => {
      // A lookup that never answers.
      networkContext.captureNetworkContext.mockReturnValue(
        new Promise(() => {}),
      );

      await expect(
        signIn({ ...realm, adaptiveAuthEnabled: true }),
      ).resolves.toHaveProperty('access_token', FAKE_ACCESS_TOKEN);
    });
  });

  // -----------------------------------------------------------------------
  // API key grant (urn:idenplane:params:oauth:grant-type:api-key)
  // -----------------------------------------------------------------------

  describe('API key grant', () => {
    const GRANT = 'urn:idenplane:params:oauth:grant-type:api-key';
    const apiKey = {
      id: 'key-1',
      serviceAccountId: 'sa-1',
      scopes: ['read:orders', 'write:orders'],
      expiresAt: null as Date | null,
      serviceAccount: { id: 'sa-1', name: 'billing-sync', enabled: true },
    };
    const exchange = (extra: Record<string, string> = {}) =>
      service.handleTokenRequest(
        realm,
        { grant_type: GRANT, api_key: 'abcd1234secret', ...extra },
        '10.0.0.7',
      );
    const claims = () =>
      jwkService.signJwt.mock.calls[0][0] as Record<string, unknown>;

    beforeEach(() => {
      setupSigningKey();
      prisma.client.findMany.mockResolvedValue([]);
      serviceAccounts.authorizeApiKey.mockResolvedValue(apiKey);
    });

    it("issues an access token for the service account with the key's scopes", async () => {
      const result = await exchange();

      expect(serviceAccounts.authorizeApiKey).toHaveBeenCalledWith(
        realm.id,
        'abcd1234secret',
        '10.0.0.7',
      );
      expect(result).toEqual({
        access_token: FAKE_ACCESS_TOKEN,
        token_type: 'Bearer',
        expires_in: realm.accessTokenLifespan,
        scope: 'read:orders write:orders',
      });
      expect(claims()).toEqual({
        iss: expect.stringMatching(/\/realms\/test-realm$/),
        sub: 'service-account:sa-1',
        aud: 'service-account:sa-1',
        azp: 'service-account:sa-1',
        client_id: 'service-account:sa-1',
        typ: 'Bearer',
        scope: 'read:orders write:orders',
        api_key_id: 'key-1',
      });
      // Signed with the realm's active key, for the realm's lifespan.
      expect(jwkService.signJwt.mock.calls[0].slice(1)).toEqual([
        signingKey.privateKey,
        signingKey.kid,
        realm.accessTokenLifespan,
        undefined,
        signingKey.algorithm,
      ]);
    });

    it('issues no refresh token, no ID token and writes no session', async () => {
      const result = await exchange({ scope: 'read:orders' });

      expect(result.refresh_token).toBeUndefined();
      expect(result.id_token).toBeUndefined();
      expect(jwkService.signJwt).toHaveBeenCalledTimes(1);
      expect(prisma.session.create).not.toHaveBeenCalled();
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('narrows the scopes to the requested ones', async () => {
      const result = await exchange({ scope: 'read:orders' });

      expect(result.scope).toBe('read:orders');
      expect(claims()['scope']).toBe('read:orders');
    });

    it('never widens them: a scope the key lacks is invalid_scope', async () => {
      await expectOAuthError(
        exchange({ scope: 'read:orders admin' }),
        'invalid_scope',
        400,
      );
      expect(jwkService.signJwt).not.toHaveBeenCalled();
    });

    it('leaves scope out for a key without scopes', async () => {
      serviceAccounts.authorizeApiKey.mockResolvedValue({
        ...apiKey,
        scopes: [],
      });

      const result = await exchange();

      expect(result).not.toHaveProperty('scope');
      expect(claims()).not.toHaveProperty('scope');
    });

    it('refuses an unscoped key when the service account ID is a resource URI', async () => {
      serviceAccounts.authorizeApiKey.mockResolvedValue({
        ...apiKey,
        scopes: [],
      });
      prisma.client.findMany.mockResolvedValue([
        { resourceIdentifier: 'service-account:sa-1' },
      ]);

      await expectOAuthError(exchange(), 'invalid_scope', 400);
      expect(jwkService.signJwt).not.toHaveBeenCalled();
    });

    it.each([
      { scopes: [], scope: undefined },
      { scopes: ['read:orders'], scope: ' ' },
      { scopes: [' ', ''], scope: undefined },
    ])(
      'refuses a resource when the key grants no scope ($scopes)',
      async ({ scopes, scope }) => {
        const resource = 'https://api.example.com';
        prisma.client.findMany.mockResolvedValue([
          { resourceIdentifier: resource },
        ]);
        serviceAccounts.authorizeApiKey.mockResolvedValue({
          ...apiKey,
          scopes,
        });

        await expectOAuthError(
          exchange(scope === undefined ? { resource } : { resource, scope }),
          'invalid_scope',
          400,
        );
        expect(jwkService.signJwt).not.toHaveBeenCalled();
        expect(events.recordLoginEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'CLIENT_LOGIN_ERROR',
            clientId: 'service-account:sa-1',
            error: 'invalid_scope',
            details: { grant_type: GRANT },
          }),
        );
      },
    );

    it('refuses a key with only a permission for a different API', async () => {
      const resource = 'https://api.example.com';
      prisma.client.findMany.mockResolvedValue([
        {
          resourceIdentifier: resource,
          requireApiScope: true,
          apiScopes: [{ clientScope: { name: 'orders:read' } }],
        },
      ]);
      serviceAccounts.authorizeApiKey.mockResolvedValue({
        ...apiKey,
        scopes: ['billing:read'],
      });
      await expectOAuthError(exchange({ resource }), 'invalid_scope', 400);
      expect(jwkService.signJwt).not.toHaveBeenCalled();
    });

    it('never outlives the key', async () => {
      serviceAccounts.authorizeApiKey.mockResolvedValue({
        ...apiKey,
        expiresAt: new Date(Date.now() + 120_000),
      });

      const result = await exchange();

      expect(result.expires_in).toBeGreaterThan(110);
      expect(result.expires_in).toBeLessThanOrEqual(120);
      expect(jwkService.signJwt.mock.calls[0][3]).toBe(result.expires_in);
    });

    it('records a CLIENT_LOGIN event and counts the token', async () => {
      await exchange();

      expect(events.recordLoginEvent).toHaveBeenCalledWith({
        realmId: realm.id,
        type: 'CLIENT_LOGIN',
        clientId: 'service-account:sa-1',
        ipAddress: '10.0.0.7',
        details: {
          grant_type: GRANT,
          service_account_id: 'sa-1',
          service_account_name: 'billing-sync',
          api_key_id: 'key-1',
        },
      });
      expect(metrics.authTokenIssuedTotal.inc).toHaveBeenCalledWith({
        realm: realm.name,
        grant_type: 'api_key',
      });
    });

    it('requires api_key', async () => {
      await expectOAuthError(
        service.handleTokenRequest(realm, { grant_type: GRANT }),
        'invalid_request',
        400,
      );
      expect(serviceAccounts.authorizeApiKey).not.toHaveBeenCalled();
    });

    it('answers a refused key with invalid_grant and records the failure', async () => {
      serviceAccounts.authorizeApiKey.mockRejectedValue(
        new ApiKeyRejectedError('invalid_key', 'Invalid or expired API key'),
      );

      await expectOAuthError(exchange(), 'invalid_grant', 400);
      expect(jwkService.signJwt).not.toHaveBeenCalled();
      expect(events.recordLoginEvent).toHaveBeenCalledWith({
        realmId: realm.id,
        type: 'CLIENT_LOGIN_ERROR',
        ipAddress: '10.0.0.7',
        error: 'invalid_key',
        details: { grant_type: GRANT },
      });
    });

    it('answers a disallowed IP with invalid_grant', async () => {
      serviceAccounts.authorizeApiKey.mockRejectedValue(
        new ApiKeyRejectedError('ip_not_allowed', 'not allowed'),
      );

      await expectOAuthError(exchange(), 'invalid_grant', 400);
    });

    it('answers a rate-limited key with 429, Retry-After and rate-limit headers', async () => {
      serviceAccounts.authorizeApiKey.mockRejectedValue(
        new ApiKeyRejectedError('rate_limited', 'Rate limit exceeded', {
          max: 5,
          retryAfterSeconds: 60,
        }),
      );

      const err = (await exchange().catch(
        (e: unknown) => e,
      )) as OAuthTokenError;

      expect(err).toBeInstanceOf(OAuthTokenError);
      expect(err.code).toBe('invalid_grant');
      expect(err.httpStatus).toBe(429);
      expect(err.retryAfterSeconds).toBe(60);
      expect(err.headers).toEqual({
        'X-RateLimit-Limit': '5',
        'X-RateLimit-Remaining': '0',
      });
    });

    it('answers an exhausted quota with 429 and the reset period', async () => {
      serviceAccounts.authorizeApiKey.mockRejectedValue(
        new ApiKeyRejectedError(
          'daily_quota_exceeded',
          'Daily quota exceeded',
          {
            max: 100,
            reset: 'daily',
          },
        ),
      );

      const err = (await exchange().catch(
        (e: unknown) => e,
      )) as OAuthTokenError;

      expect(err.httpStatus).toBe(429);
      expect(err.retryAfterSeconds).toBeUndefined();
      expect(err.headers).toEqual({
        'X-RateLimit-Limit': '100',
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': 'daily',
      });
    });

    it('rethrows anything else', async () => {
      serviceAccounts.authorizeApiKey.mockRejectedValue(new Error('db down'));

      await expect(exchange()).rejects.toThrow('db down');
    });

    it('puts a requested resource server in aud (RFC 8707), so it may introspect the token', async () => {
      prisma.client.findMany.mockResolvedValue([
        { resourceIdentifier: 'https://api.example.com' },
      ]);

      await exchange({ resource: 'https://api.example.com' });

      expect(claims()).toMatchObject({
        aud: 'https://api.example.com',
        azp: 'service-account:sa-1',
        client_id: 'service-account:sa-1',
      });
    });

    it('refuses a resource that is no resource server of the realm (invalid_target)', async () => {
      prisma.client.findMany.mockResolvedValue([]);

      await expectOAuthError(
        exchange({ resource: 'https://elsewhere.example.com' }),
        'invalid_target',
        400,
      );
      expect(jwkService.signJwt).not.toHaveBeenCalled();
    });
  });

  describe('NHI credential grants (NhiTokenService)', () => {
    const nhiResponse = {
      access_token: 'nhi.token',
      token_type: 'Bearer',
      expires_in: 60,
    };
    let nhiTokens: {
      apiKeyGrant: jest.Mock;
      jwtBearerGrant: jest.Mock;
      clientCredentialsGrant: jest.Mock;
    };

    beforeEach(() => {
      nhiTokens = {
        apiKeyGrant: jest.fn().mockResolvedValue(null),
        jwtBearerGrant: jest.fn().mockResolvedValue(nhiResponse),
        clientCredentialsGrant: jest.fn().mockResolvedValue(null),
      };
      (service as any).nhiTokens = nhiTokens;
    });

    it('answers the API key grant for an NHI key, before the service accounts', async () => {
      nhiTokens.apiKeyGrant.mockResolvedValue(nhiResponse);
      const body = {
        grant_type: 'urn:idenplane:params:oauth:grant-type:api-key',
        api_key: 'abcd1234secret',
      };
      await expect(
        service.handleTokenRequest(realm, body, '203.0.113.7'),
      ).resolves.toBe(nhiResponse);
      expect(nhiTokens.apiKeyGrant).toHaveBeenCalledWith(
        realm,
        body,
        '203.0.113.7',
        undefined,
      );
      expect(serviceAccounts.authorizeApiKey).not.toHaveBeenCalled();
    });

    it('leaves any other key to the service accounts', async () => {
      serviceAccounts.authorizeApiKey.mockRejectedValue(
        new ApiKeyRejectedError('invalid_key', 'Invalid or expired API key'),
      );
      await expect(
        service.handleTokenRequest(realm, {
          grant_type: 'urn:idenplane:params:oauth:grant-type:api-key',
          api_key: 'abcd1234secret',
        }),
      ).rejects.toMatchObject({ code: 'invalid_grant' });
      expect(nhiTokens.apiKeyGrant).toHaveBeenCalled();
      expect(serviceAccounts.authorizeApiKey).toHaveBeenCalled();
    });

    it('serves the JWT bearer grant through the NHI identities', async () => {
      const body = {
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: 'eyJ…',
      };
      await expect(
        service.handleTokenRequest(realm, body, '203.0.113.7'),
      ).resolves.toBe(nhiResponse);
      expect(nhiTokens.jwtBearerGrant).toHaveBeenCalledWith(
        realm,
        body,
        '203.0.113.7',
        undefined,
      );
    });

    it('is unsupported_grant_type for the JWT bearer grant without the NHI module', async () => {
      (service as any).nhiTokens = undefined;
      await expect(
        service.handleTokenRequest(realm, {
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: 'eyJ…',
        }),
      ).rejects.toMatchObject({ code: 'unsupported_grant_type' });
    });

    it("lets an NHI client's OAUTH secret answer client_credentials, with the Authorization header", async () => {
      nhiTokens.clientCredentialsGrant.mockResolvedValue(nhiResponse);
      const body = { grant_type: 'client_credentials' };
      await expect(
        service.handleTokenRequest(realm, body, '203.0.113.7', undefined, {
          authorization: 'Basic eDp5',
        }),
      ).resolves.toBe(nhiResponse);
      expect(nhiTokens.clientCredentialsGrant).toHaveBeenCalledWith(
        realm,
        expect.objectContaining(body),
        '203.0.113.7',
        'Basic eDp5',
        undefined,
      );
    });

    describe('an NHI client authenticated with a certificate credential', () => {
      const deviceClient = {
        id: 'device-row',
        clientId: 'nhi-device',
        realmId: realm.id,
        enabled: true,
        nhiIdentityId: 'nhi-1',
        serviceAccountUserId: null,
      };
      const binding = {
        x5tS256: 'thumb',
        refreshToken: false,
        claims: { nhi_cid: 'cert-1' },
      };
      let granted: jest.Mock;
      const request = (extra: Record<string, string> = {}) =>
        service.handleTokenRequest(
          realm,
          { grant_type: 'client_credentials', ...extra },
          '203.0.113.7',
        );
      const claims = () =>
        jwkService.signJwt.mock.calls[0][0] as Record<string, unknown>;

      beforeEach(() => {
        setupSigningKey();
        granted = jest.fn();
        (nhiTokens as any).certificateGrant = jest.fn().mockResolvedValue({
          scopes: ['orders:read'],
          resources: [],
          granted,
        });
        jest
          .spyOn(service as any, 'validateClientForTokens')
          .mockResolvedValue({ client: deviceClient, binding });
      });

      it("runs the identity's checks, then signs a bound token with its scopes and records the grant", async () => {
        const result = await request({ scope: 'orders:read' });

        expect((nhiTokens as any).certificateGrant).toHaveBeenCalledWith(
          realm,
          deviceClient,
          'cert-1',
          expect.objectContaining({ scope: 'orders:read' }),
          '203.0.113.7',
        );
        expect(result).toEqual({
          access_token: FAKE_ACCESS_TOKEN,
          token_type: 'Bearer',
          expires_in: realm.accessTokenLifespan,
          scope: 'orders:read',
        });
        expect(claims()).toMatchObject({
          sub: 'device-row',
          aud: 'nhi-device',
          azp: 'nhi-device',
          scope: 'orders:read',
          cnf: { 'x5t#S256': 'thumb' },
          nhi_cid: 'cert-1',
        });
        expect(granted).toHaveBeenCalledTimes(1);
        // The NHI grant records the CLIENT_LOGIN event, with the identity.
        expect(events.recordLoginEvent).not.toHaveBeenCalled();
      });

      it.each([undefined, 'orders:read'])(
        'signs the granted scope for the resource (requested: %s)',
        async (scope) => {
          (nhiTokens as any).certificateGrant.mockResolvedValue({
            scopes: ['orders:read'],
            resources: ['https://api.example.com'],
            granted,
          });

          const result = await request({
            resource: 'https://api.example.com',
            ...(scope ? { scope } : {}),
          });

          expect(claims()).toMatchObject({
            aud: 'https://api.example.com',
            scope: 'orders:read',
          });
          expect(result.scope).toBe('orders:read');
        },
      );

      it('omits scope when no scope or resource is granted', async () => {
        (nhiTokens as any).certificateGrant.mockResolvedValue({
          scopes: [],
          resources: [],
          granted,
        });

        const result = await request();

        expect(claims().aud).toBe(deviceClient.clientId);
        expect(claims()).not.toHaveProperty('scope');
        expect(result).not.toHaveProperty('scope');
      });

      it('signs nothing when the checks refuse', async () => {
        (nhiTokens as any).certificateGrant.mockRejectedValue(
          new OAuthTokenError('unauthorized_client', 'not from there'),
        );

        await expectOAuthError(request(), 'unauthorized_client', 400);
        expect(jwkService.signJwt).not.toHaveBeenCalled();
        expect(granted).not.toHaveBeenCalled();
      });

      it('fails closed without the NHI module or without a certificate', async () => {
        (service as any).validateClientForTokens.mockResolvedValue({
          client: deviceClient,
          binding: null,
        });
        await expectOAuthError(request(), 'unauthorized_client', 400);

        (service as any).nhiTokens = undefined;
        (service as any).validateClientForTokens.mockResolvedValue({
          client: deviceClient,
          binding,
        });
        await expectOAuthError(request(), 'unauthorized_client', 400);
        expect(jwkService.signJwt).not.toHaveBeenCalled();
      });
    });
  });

  describe('client_credentials grant', () => {
    const assignment = (name: string, builtIn = true) => ({
      clientScope: { name, builtIn },
    });
    const accessPayload = () =>
      jwkService.signJwt.mock.calls[0][0] as Record<string, unknown>;

    beforeEach(() => {
      // Exercise scope resolution and the actual mappers for this grant.
      (service as any).scopesService = new ScopesService(prisma as any);
      prisma.clientDefaultScope.findMany.mockResolvedValue([
        assignment('openid'),
        assignment('profile'),
        assignment('email'),
        assignment('roles'),
      ]);
      prisma.clientOptionalScope.findMany.mockResolvedValue([
        assignment('leave.read', false),
      ]);
      prisma.clientScope.findMany.mockResolvedValue([]);
    });

    it('should return a token without refresh_token for valid client credentials', async () => {
      setupValidClient();
      setupSigningKey();

      const result = await service.handleTokenRequest(realm, {
        grant_type: 'client_credentials',
        client_id: 'my-client',
        client_secret: 'correct-secret',
        scope: 'openid',
      });

      expect(result).toEqual({
        access_token: FAKE_ACCESS_TOKEN,
        token_type: 'Bearer',
        expires_in: realm.accessTokenLifespan,
      });
      expect(accessPayload()).not.toHaveProperty('scope');

      // Should NOT create a session or refresh token
      expect(prisma.session.create).not.toHaveBeenCalled();
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it.each([undefined, 'leave.read'])(
      'grants only the API scope to a client without a service account (scope: %s)',
      async (scope) => {
        setupValidClient();
        setupSigningKey();

        const result = await service.handleTokenRequest(realm, {
          grant_type: 'client_credentials',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          ...(scope === undefined ? {} : { scope }),
        });

        expect(result.scope).toBe(scope);
        expect(accessPayload().sub).toBe(dbClient.id);
        expect(accessPayload().scope).toBe(scope);
        expect(accessPayload()).not.toHaveProperty('realm_access');
        expect(accessPayload()).not.toHaveProperty('resource_access');
      },
    );

    describe('HTTP Basic client authentication (ctx.authorization)', () => {
      const basic = (id: string, secret: string) =>
        `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;

      it('authenticates the client and issues the token to it', async () => {
        setupValidClient();
        setupSigningKey();

        await service.handleTokenRequest(
          realm,
          { grant_type: 'client_credentials' },
          '127.0.0.1',
          undefined,
          { authorization: basic('my-client', 'correct-secret') },
        );

        expect(crypto.verifyPassword).toHaveBeenCalledWith(
          dbClient.clientSecret,
          'correct-secret',
        );
        expect(jwkService.signJwt.mock.calls[0][0]).toMatchObject({
          azp: 'my-client',
        });
      });

      it('rejects Basic together with client_secret before anything else', async () => {
        await expectOAuthError(
          service.handleTokenRequest(
            realm,
            { client_secret: 'correct-secret' },
            undefined,
            undefined,
            { authorization: basic('my-client', 'correct-secret') },
          ),
          'invalid_request',
          400,
        );
        expect(prisma.client.findUnique).not.toHaveBeenCalled();
      });

      it('rejects a malformed Basic header as invalid_client', async () => {
        await expectOAuthError(
          service.handleTokenRequest(
            realm,
            { grant_type: 'client_credentials' },
            undefined,
            undefined,
            { authorization: 'Basic !!!' },
          ),
          'invalid_client',
          401,
        );
      });

      it('reports a disallowed grant as unauthorized_client whatever the secret', async () => {
        prisma.client.findUnique.mockResolvedValue({
          ...dbClient,
          grantTypes: ['authorization_code'],
        });
        crypto.verifyPassword.mockResolvedValue(false);

        await expectOAuthError(
          service.handleTokenRequest(
            realm,
            { grant_type: 'client_credentials' },
            undefined,
            undefined,
            { authorization: basic('my-client', 'wrong') },
          ),
          'unauthorized_client',
          400,
        );
        expect(crypto.verifyPassword).not.toHaveBeenCalled();
      });
    });

    it('should throw invalid_client when client_secret is wrong', async () => {
      prisma.client.findUnique.mockResolvedValue(dbClient);
      crypto.verifyPassword.mockResolvedValue(false);

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'client_credentials',
          client_id: 'my-client',
          client_secret: 'wrong-secret',
        }),
        'invalid_client',
        401,
      );
    });

    it('grants only validated scopes to a client without a service account', async () => {
      setupValidClient();
      setupSigningKey();
      prisma.clientDefaultScope.findMany.mockResolvedValue([
        assignment('audit.read', false),
      ]);

      const result = await service.handleTokenRequest(realm, {
        grant_type: 'client_credentials',
        client_id: 'my-client',
        client_secret: 'correct-secret',
        scope: 'openid admin:everything offline_access leave.read',
      });

      expect(result.scope).toBe('leave.read audit.read');
      expect(accessPayload().scope).toBe(result.scope);
    });

    it('should sign the JWT with the correct payload shape', async () => {
      setupValidClient();
      setupSigningKey();

      await service.handleTokenRequest(realm, {
        grant_type: 'client_credentials',
        client_id: 'my-client',
        client_secret: 'correct-secret',
        scope: 'openid profile',
      });

      expect(jwkService.signJwt).toHaveBeenCalledWith(
        expect.objectContaining({
          sub: dbClient.id,
          aud: 'my-client',
          azp: 'my-client',
          typ: 'Bearer',
          scope: 'profile',
        }),
        signingKey.privateKey,
        signingKey.kid,
        realm.accessTokenLifespan,
        undefined,
        signingKey.algorithm,
      );
    });

    describe('for a client with a service account', () => {
      const serviceAccountClient = {
        ...dbClient,
        serviceAccountUserId: dbUser.id,
      };

      const request = (scope?: string) =>
        service.handleTokenRequest(realm, {
          grant_type: 'client_credentials',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          ...(scope === undefined ? {} : { scope }),
        });
      const realmRole = {
        role: { id: 'r1', name: 'reader', clientId: null, client: null },
      };
      const clientRole = {
        role: {
          id: 'r2',
          name: 'view',
          clientId: dbClient.id,
          client: { clientId: dbClient.clientId },
        },
      };
      const roleMappers = (nested: boolean) => [
        {
          mapperType: 'oidc-role-list-mapper',
          config: { 'access.token.claim': nested },
        },
        {
          mapperType: 'oidc-role-list-mapper',
          config: { 'claim.name': 'role_names' },
        },
      ];

      beforeEach(() => {
        setupValidClient(serviceAccountClient);
        setupSigningKey();
        setupEmptyRoles();
        prisma.user.findUnique.mockResolvedValue(dbUser);
      });

      it('issues a token for the service account user and nothing else', async () => {
        const result = await request('openid');

        expect(result).toEqual({
          access_token: FAKE_ACCESS_TOKEN,
          token_type: 'Bearer',
          expires_in: realm.accessTokenLifespan,
        });
        expect(accessPayload()).not.toHaveProperty('scope');
        expect(jwkService.signJwt).toHaveBeenCalledWith(
          expect.objectContaining({
            sub: dbUser.id,
            azp: 'my-client',
          }),
          signingKey.privateKey,
          signingKey.kid,
          realm.accessTokenLifespan,
          undefined,
          signingKey.algorithm,
        );
      });

      describe.each([undefined, 'leave.read'])('scope: %s', (scope) => {
        it('omits both claims when the account has no roles', async () => {
          const result = await request(scope);

          expect(result.scope).toBe(scope);
          expect(accessPayload().scope).toBe(result.scope);
          expect(accessPayload()).not.toHaveProperty('realm_access');
          expect(accessPayload()).not.toHaveProperty('resource_access');
        });

        it('keeps the default realm and client roles', async () => {
          prisma.userRole.findMany.mockResolvedValue([realmRole, clientRole]);

          const result = await request(scope);

          expect(result.scope).toBe(scope);
          expect(accessPayload().scope).toBe(scope);
          expect(accessPayload()).toMatchObject({
            realm_access: { roles: ['reader'] },
            resource_access: { 'my-client': { roles: ['view'] } },
          });
        });

        it('does not grant optional roles implicitly', async () => {
          prisma.clientDefaultScope.findMany.mockResolvedValue([]);
          prisma.clientOptionalScope.findMany.mockResolvedValue([
            assignment('roles'),
            assignment('leave.read', false),
          ]);
          prisma.userRole.findMany.mockResolvedValue([realmRole, clientRole]);

          await request(scope);

          expect(accessPayload()).not.toHaveProperty('realm_access');
          expect(accessPayload()).not.toHaveProperty('resource_access');
        });
      });

      it('keeps legacy default roles without built-in assignments', async () => {
        prisma.clientDefaultScope.findMany.mockResolvedValue([]);
        prisma.userRole.findMany.mockResolvedValue([realmRole]);

        await request();

        expect(accessPayload().realm_access).toEqual({ roles: ['reader'] });
        expect(accessPayload()).not.toHaveProperty('resource_access');
      });

      it('honours the role mapper switches on a granted API scope', async () => {
        prisma.clientDefaultScope.findMany.mockResolvedValue([
          assignment('profile'),
        ]);
        prisma.userRole.findMany.mockResolvedValue([realmRole]);
        prisma.clientScope.findMany.mockResolvedValue([
          { protocolMappers: roleMappers(false) },
        ]);

        await request('leave.read');

        expect(accessPayload().role_names).toEqual(['reader']);
        expect(accessPayload()).not.toHaveProperty('realm_access');
        expect(accessPayload()).not.toHaveProperty('resource_access');
      });

      it('omits empty role claims even when a role mapper runs', async () => {
        prisma.userRole.findMany.mockResolvedValue([clientRole]);
        prisma.clientScope.findMany.mockResolvedValue([
          { protocolMappers: roleMappers(true) },
        ]);

        const result = await request('leave.read openid roles');

        expect(result.scope).toBe('roles leave.read');
        expect(accessPayload().scope).toBe(result.scope);
        expect(accessPayload()).not.toHaveProperty('realm_access');
        expect(accessPayload()).not.toHaveProperty('role_names');
        expect(accessPayload().resource_access).toEqual({
          'my-client': { roles: ['view'] },
        });
      });

      it('writes no session or refresh token and leaves sid out', async () => {
        await request();

        expect(prisma.session.create).not.toHaveBeenCalled();
        expect(deletedSessions()).toEqual([]);
        expect(prisma.refreshToken.create).not.toHaveBeenCalled();
        const payload = jwkService.signJwt.mock.calls[0][0] as Record<
          string,
          unknown
        >;
        expect(payload).not.toHaveProperty('sid');
      });

      it('omits acr from the service account access token', async () => {
        await request();

        expect(jwkService.signJwt.mock.calls[0][0]).not.toHaveProperty('acr');
      });

      it('does not count the service account as an active user', async () => {
        await request();
        expect(usage.record).not.toHaveBeenCalled();
      });
    });
  });

  // -----------------------------------------------------------------------
  // refresh_token grant
  // -----------------------------------------------------------------------

  it('ignores JSON fields the selected token grant does not read', async () => {
    setupValidClient();
    setupSigningKey();
    setupEmptyRoles();

    const result = await service.handleTokenRequest(realm, {
      grant_type: 'client_credentials',
      client_id: 'my-client',
      client_secret: 'correct-secret',
      refresh_token: null,
      extension: 1,
    } as never);

    expect(result.access_token).toBe(FAKE_ACCESS_TOKEN);
  });

  it('returns invalid_request for repeated token parameters', async () => {
    await expectOAuthError(
      service.handleTokenRequest(realm, {
        grant_type: 'client_credentials',
        scope: ['openid', 'profile'],
      } as never),
      'invalid_request',
      400,
    );
  });

  describe('refresh_token grant', () => {
    const storedRefreshToken = {
      id: 'rt-1',
      sessionId: 'session-1',
      tokenHash: FAKE_REFRESH_TOKEN_HASH,
      clientId: 'my-client', // Must match the requesting client
      scope: 'openid profile',
      revoked: false,
      expiresAt: new Date(Date.now() + 3600 * 1000), // 1 hour from now
      session: {
        id: 'session-1',
        user: dbUser,
        satisfiedAcr: null as string | null,
        amr: [] as string[],
      },
    };

    const graceKey = 'REFRESH_TOKEN_REUSE_GRACE_SECONDS';
    let previousGrace: string | undefined;

    beforeEach(() => {
      previousGrace = process.env[graceKey];
      process.env[graceKey] = '0';
    });

    afterEach(() => {
      if (previousGrace === undefined) delete process.env[graceKey];
      else process.env[graceKey] = previousGrace;
    });

    it('recognizes a concurrent rotation without extending the old token grace period', async () => {
      process.env[graceKey] = '10';
      setupValidClient();
      setupSigningKey();
      setupEmptyRoles();
      setupRefreshTokenCreate();
      prisma.refreshToken.findUnique.mockResolvedValue(storedRefreshToken);
      prisma.refreshToken.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValue({ count: 1 });
      prisma.$transaction.mockImplementation(async (fn) => fn(prisma));
      prisma.refreshToken.findFirst.mockResolvedValue({
        id: storedRefreshToken.id,
      });

      const result = await service.handleTokenRequest(realm, {
        grant_type: 'refresh_token',
        refresh_token: 'orig-opaque-rt',
        client_id: 'my-client',
        client_secret: 'correct-secret',
      });

      expect(result.refresh_token).toBe(FAKE_REFRESH_TOKEN_RAW);
      expect(prisma.refreshToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          sessionId: storedRefreshToken.sessionId,
        }),
      });
      expect(prisma.refreshToken.updateMany).toHaveBeenLastCalledWith({
        where: expect.objectContaining({
          id: storedRefreshToken.id,
          rotatedAt: { gt: expect.any(Date) },
        }),
        data: { revoked: true },
      });
      expect(prisma.refreshToken.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: storedRefreshToken.id,
            rotatedAt: { gt: expect.any(Date) },
          }),
        }),
      );
      expect(deletedSessions()).toEqual([]);
      expect(backchannel.notifySessionsEnded).not.toHaveBeenCalled();
    });

    it('returns invalid_grant when a concurrent reuse ended the session between the two lookups', async () => {
      setupValidClient();
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...storedRefreshToken,
        revoked: true,
        session: null,
      });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'orig-opaque-rt',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_grant',
        400,
      );
      expect(deletedSessions()).toEqual([]);
    });

    it('refuses an in-flight retry when explicit revocation closes the window before issuance', async () => {
      process.env[graceKey] = '10';
      setupValidClient();
      setupSigningKey();
      setupEmptyRoles();
      setupRefreshTokenCreate();
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...storedRefreshToken,
        revoked: true,
        rotatedAt: new Date(),
      });
      prisma.refreshToken.findFirst.mockResolvedValue({
        id: storedRefreshToken.id,
      });
      prisma.$transaction.mockImplementation(async (fn) => fn(prisma));
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'orig-opaque-rt',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_grant',
        400,
      );

      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
      expect(deletedSessions()).toEqual([[storedRefreshToken.sessionId]]);
    });

    it('ends the session when the recorded rotation is outside the grace window', async () => {
      process.env[graceKey] = '10';
      setupValidClient();
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...storedRefreshToken,
        revoked: true,
        rotatedAt: new Date(Date.now() - 11_000),
      });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'orig-opaque-rt',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_grant',
        400,
      );

      expect(deletedSessions()).toEqual([[storedRefreshToken.sessionId]]);
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('should rotate the refresh token and return new tokens', async () => {
      setupValidClient();
      setupSigningKey();
      setupEmptyRoles();
      setupRefreshTokenCreate();

      prisma.refreshToken.findUnique.mockResolvedValue(storedRefreshToken);
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

      const result = await service.handleTokenRequest(realm, {
        grant_type: 'refresh_token',
        refresh_token: 'orig-opaque-rt',
        client_id: 'my-client',
        client_secret: 'correct-secret',
        scope: 'openid',
      });

      expect(result.access_token).toBe(FAKE_ACCESS_TOKEN);
      expect(result.refresh_token).toBe(FAKE_REFRESH_TOKEN_RAW);
      expect(result.token_type).toBe('Bearer');

      // The old token is revoked, on the condition that it is still live
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { id: storedRefreshToken.id, revoked: false },
        data: { revoked: true },
      });

      // New refresh token should be created
      expect(prisma.refreshToken.create).toHaveBeenCalled();

      // A refresh counts the user as active this month.
      expect(usage.record).toHaveBeenCalledWith(realm.id, dbUser.id);
    });

    it('treats a token revoked meanwhile by a concurrent refresh as reuse', async () => {
      setupValidClient();
      prisma.refreshToken.findUnique.mockResolvedValue(storedRefreshToken);
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'orig-opaque-rt',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_grant',
        400,
      );
      // The whole session's refresh tokens are revoked.
      expect(prisma.refreshToken.updateMany).toHaveBeenLastCalledWith({
        where: { sessionId: storedRefreshToken.sessionId },
        data: { revoked: true },
      });
      // And the session ends, so the winning request's new refresh token,
      // stored after this revocation, cannot outlive it.
      expect(deletedSessions()).toEqual([[storedRefreshToken.sessionId]]);
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('refuses a refresh once the session has expired, before the clean-up runs', async () => {
      setupValidClient();
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...storedRefreshToken,
        session: {
          ...storedRefreshToken.session,
          expiresAt: new Date(Date.now() - 1000),
        },
      });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'orig-opaque-rt',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_grant',
        400,
      );
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('issues a rotated offline token for the offline lifespan, capped at the session expiry', async () => {
      scopesService.parseAndValidate.mockImplementation((scope?: string) =>
        (scope ?? 'openid').split(' ').filter(Boolean),
      );
      setupValidClient();
      setupSigningKey();
      setupEmptyRoles();
      setupRefreshTokenCreate();
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

      // An offline session with two days left: the new token gets two days,
      // not the realm's full offline lifespan.
      const sessionExpiry = new Date(Date.now() + 2 * 86400 * 1000);
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...storedRefreshToken,
        scope: 'openid offline_access',
        isOffline: true,
        session: { ...storedRefreshToken.session, expiresAt: sessionExpiry },
      });

      const result = await service.handleTokenRequest(
        { ...realm, offlineTokenLifespan: 30 * 86400 },
        {
          grant_type: 'refresh_token',
          refresh_token: 'orig-opaque-rt',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        },
      );

      expect(result.scope?.split(' ')).toContain('offline_access');
      const created = prisma.refreshToken.create.mock.calls[0][0] as {
        data: { isOffline: boolean; expiresAt: Date };
      };
      expect(created.data.isOffline).toBe(true);
      expect(created.data.expiresAt.getTime()).toBe(sessionExpiry.getTime());
    });

    it('issues a rotated offline token for the offline lifespan when the session outlives it', async () => {
      scopesService.parseAndValidate.mockImplementation((scope?: string) =>
        (scope ?? 'openid').split(' ').filter(Boolean),
      );
      setupValidClient();
      setupSigningKey();
      setupEmptyRoles();
      setupRefreshTokenCreate();
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

      prisma.refreshToken.findUnique.mockResolvedValue({
        ...storedRefreshToken,
        scope: 'openid offline_access',
        isOffline: true,
        session: {
          ...storedRefreshToken.session,
          expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
        },
      });

      const before = Date.now();
      await service.handleTokenRequest(
        { ...realm, offlineTokenLifespan: 86400 },
        {
          grant_type: 'refresh_token',
          refresh_token: 'orig-opaque-rt',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        },
      );
      const created = prisma.refreshToken.create.mock.calls[0][0] as {
        data: { expiresAt: Date };
      };
      const lifespan = created.data.expiresAt.getTime() - before;
      expect(lifespan).toBeGreaterThanOrEqual(86400 * 1000);
      expect(lifespan).toBeLessThan(86400 * 1000 + 5000);
    });

    it('refuses a refresh for a disabled user', async () => {
      setupValidClient();
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...storedRefreshToken,
        session: {
          ...storedRefreshToken.session,
          user: { ...dbUser, enabled: false },
        },
      });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'orig-opaque-rt',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_grant',
        400,
      );
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it.each(['active', 'inactive', 'revoked', 'none'])(
      'picks up a new default on refresh while respecting remembered declines (%s)',
      async (decision) => {
        setupValidClient();
        setupSigningKey();
        setupEmptyRoles();
        setupRefreshTokenCreate();
        prisma.refreshToken.findUnique.mockResolvedValue({
          ...storedRefreshToken,
          scope: 'openid',
        });
        prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
        if (decision !== 'none') {
          prisma.userConsentHistory.findMany.mockResolvedValue([
            {
              action: decision === 'revoked' ? 'revoked' : 'updated',
              metadata: {
                declinedCategories: {
                  reports: {
                    policyId: null,
                    version: null,
                    scopes: ['reports'],
                  },
                },
              },
            },
          ]);
          prisma.consentCategory.findMany.mockResolvedValue(
            decision === 'active'
              ? [{ id: 'reports', key: 'reports', scopes: [] }]
              : [],
          );
        }
        scopesService.parseAndValidate.mockReturnValue(['openid']);
        scopesService.resolveClientScopes.mockResolvedValue([
          'openid',
          'reports',
          'new-default',
        ]);
        const result = await service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'orig-opaque-rt',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        });
        const expected =
          decision === 'active'
            ? 'openid new-default'
            : 'openid reports new-default';
        expect(result.scope).toBe(expected);
        expect(prisma.refreshToken.create.mock.calls[0][0].data.scope).toBe(
          expected,
        );
        expect(prisma.userConsentHistory.findMany).toHaveBeenCalledTimes(1);
        expect(prisma.userConsentHistory.findMany).toHaveBeenCalledWith({
          where: { userId: dbUser.id, clientId: dbClient.id },
          select: { action: true, metadata: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        });
        expect(prisma.consentCategory.findMany).toHaveBeenCalledTimes(
          decision === 'active' || decision === 'inactive' ? 1 : 0,
        );
        expect(prisma.userConsent.findUnique).not.toHaveBeenCalled();
      },
    );

    it('refuses a scope the refresh token was not granted', async () => {
      setupValidClient();
      prisma.refreshToken.findUnique.mockResolvedValue(storedRefreshToken);

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'orig-opaque-rt',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          scope: 'openid admin',
        }),
        'invalid_scope',
        400,
      );
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('preserves the session acr/amr across refresh (no downgrade to password)', async () => {
      setupValidClient();
      setupSigningKey();
      setupEmptyRoles();
      setupRefreshTokenCreate();

      const mfaToken = {
        ...storedRefreshToken,
        session: {
          ...storedRefreshToken.session,
          satisfiedAcr: ACR_MFA,
          amr: ['pwd', 'otp'],
        },
      };
      prisma.refreshToken.findUnique.mockResolvedValue(mfaToken);
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      prisma.refreshToken.update.mockResolvedValue({
        ...mfaToken,
        revoked: true,
      });

      await service.handleTokenRequest(realm, {
        grant_type: 'refresh_token',
        refresh_token: 'orig-opaque-rt',
        client_id: 'my-client',
        client_secret: 'correct-secret',
        scope: 'openid',
      });

      const accessTokenPayload = jwkService.signJwt.mock.calls[0][0];
      expect(accessTokenPayload.acr).toBe(ACR_MFA);
      expect(accessTokenPayload.amr).toEqual(['pwd', 'otp']);
    });

    it('should throw invalid_request when refresh_token is missing', async () => {
      setupValidClient();

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_request',
        400,
      );
    });

    it('should throw invalid_grant when refresh token does not exist', async () => {
      setupValidClient();
      prisma.refreshToken.findUnique.mockResolvedValue(null);

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'nonexistent-token',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_grant',
        400,
      );
    });

    it('should throw invalid_grant when refresh token is expired', async () => {
      setupValidClient();
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...storedRefreshToken,
        expiresAt: new Date(Date.now() - 1000),
      });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'expired-token',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_grant',
        400,
      );
    });

    it('should throw invalid_grant and revoke entire session when a revoked token is reused (reuse detection)', async () => {
      setupValidClient();
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...storedRefreshToken,
        revoked: true,
      });
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 3 });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'reused-token',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_grant',
        400,
      );

      // All tokens for the session should be revoked
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { sessionId: storedRefreshToken.sessionId },
        data: { revoked: true },
      });
      expect(deletedSessions()).toEqual([[storedRefreshToken.sessionId]]);
    });

    it("tells the session's clients when a reused refresh token ends it (a security event)", async () => {
      setupValidClient();
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...storedRefreshToken,
        revoked: true,
      });
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 3 });
      const ended = [
        {
          id: storedRefreshToken.sessionId,
          userId: 'user-1',
          clientIds: ['my-client'],
        },
      ];
      prisma.$queryRaw.mockResolvedValue(ended);

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'reused-token',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_grant',
        400,
      );

      expect(backchannel.notifySessionsEnded).toHaveBeenCalledWith(
        realm,
        ended,
      );
      // Sent after the session is gone, never before.
      expect(
        backchannel.notifySessionsEnded.mock.invocationCallOrder[0],
      ).toBeGreaterThan(prisma.$queryRaw.mock.invocationCallOrder[0]);
    });

    it('should not revoke session tokens when a non-revoked expired token is used', async () => {
      setupValidClient();
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...storedRefreshToken,
        revoked: false,
        expiresAt: new Date(Date.now() - 1000),
      });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'expired-token',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_grant',
        400,
      );

      // updateMany should NOT be called because token was not revoked
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });

    it('should hash the incoming refresh_token to look it up', async () => {
      setupValidClient();
      prisma.refreshToken.findUnique.mockResolvedValue(null);

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'some-opaque-token',
          client_id: 'my-client',
          client_secret: 'correct-secret',
        }),
        'invalid_grant',
        400,
      );

      expect(crypto.sha256).toHaveBeenCalledWith('some-opaque-token');
      expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: FAKE_REFRESH_TOKEN_HASH },
        include: { session: { include: { user: true } } },
      });
    });
  });

  // -----------------------------------------------------------------------
  // authorization_code grant
  // -----------------------------------------------------------------------

  describe('authorization_code grant', () => {
    const futureDate = new Date(Date.now() + 60_000);

    const authCode = {
      id: 'authcode-1',
      code: 'valid-auth-code',
      clientId: dbClient.id,
      userId: dbUser.id,
      redirectUri: 'https://app.example.com/callback',
      scope: 'openid profile',
      nonce: 'test-nonce',
      codeChallenge: null,
      codeChallengeMethod: null,
      acrValues: null as string | null,
      satisfiedAcr: null as string | null,
      amr: [] as string[],
      used: false,
      expiresAt: futureDate,
      createdAt: new Date(),
    };

    // Helper: simulate Prisma P2025 "record not found" error (thrown by update
    // when no row matches the compound where clause).
    function makePrismaP2025() {
      const err = new Error('Record to update not found.');
      (err as any).code = 'P2025';
      return err;
    }

    it('refuses tokens to a user disabled between sign-in and code exchange', async () => {
      setupForTokenIssuance();
      prisma.authorizationCode.update.mockResolvedValue({
        ...authCode,
        used: true,
      });
      prisma.user.findUnique.mockResolvedValue({ ...dbUser, enabled: false });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'authorization_code',
          code: 'valid-auth-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
        }),
        'invalid_grant',
        400,
      );
      expect(prisma.session.create).not.toHaveBeenCalled();
    });

    it('gives a session granted offline_access the offline lifespan, and a normal one the normal lifespan', async () => {
      scopesService.parseAndValidate.mockImplementation((scope?: string) =>
        (scope ?? 'openid').split(' ').filter(Boolean),
      );
      const offlineRealm = {
        ...realm,
        refreshTokenLifespan: 1800,
        offlineTokenLifespan: 30 * 86400,
      };
      const lifespanOf = () => {
        const { data } = prisma.session.create.mock.calls.at(-1)![0] as {
          data: {
            createdAt: Date;
            expiresAt: Date;
            refreshTokens: { create: { isOffline: boolean; expiresAt: Date } };
          };
        };
        return {
          session: (data.expiresAt.getTime() - data.createdAt.getTime()) / 1000,
          token:
            (data.refreshTokens.create.expiresAt.getTime() -
              data.createdAt.getTime()) /
            1000,
          offline: data.refreshTokens.create.isOffline,
        };
      };
      const exchange = () =>
        service.handleTokenRequest(offlineRealm, {
          grant_type: 'authorization_code',
          code: 'valid-auth-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
        });

      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);
      prisma.clientDefaultScope.count.mockResolvedValue(1);
      prisma.clientOptionalScope.count.mockResolvedValue(0);
      prisma.authorizationCode.update.mockResolvedValue({
        ...authCode,
        scope: 'openid offline_access',
        used: true,
      });
      await exchange();
      const offline = lifespanOf();
      expect(offline.offline).toBe(true);
      expect(offline.session).toBe(30 * 86400);
      // The token is issued a moment after the session starts, and capped.
      expect(offline.token).toBeLessThanOrEqual(30 * 86400);
      expect(offline.token).toBeGreaterThan(30 * 86400 - 5);

      prisma.authorizationCode.update.mockResolvedValue({
        ...authCode,
        used: true,
      });
      await exchange();
      const normal = lifespanOf();
      expect(normal.offline).toBe(false);
      expect(normal.session).toBe(1800);
    });

    it('should return tokens for a valid authorization code', async () => {
      setupForTokenIssuance();
      prisma.authorizationCode.update.mockResolvedValue({
        ...authCode,
        used: true,
      });
      prisma.user.findUnique.mockResolvedValue(dbUser);

      const result = await service.handleTokenRequest(
        realm,
        {
          grant_type: 'authorization_code',
          code: 'valid-auth-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
        },
        '127.0.0.1',
        'jest-agent',
      );

      expect(result.access_token).toBe(FAKE_ACCESS_TOKEN);
      expect(result.refresh_token).toBe(FAKE_REFRESH_TOKEN_RAW);
      expect(result.token_type).toBe('Bearer');

      // Code should be atomically marked as used via a compound-where update
      expect(prisma.authorizationCode.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            code: 'valid-auth-code',
            used: false,
          }),
          data: { used: true, sessionId: expect.any(String) },
        }),
      );
    });

    describe('replayed code', () => {
      const replay = () =>
        service.handleTokenRequest(realm, {
          grant_type: 'authorization_code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          code: 'valid-auth-code',
          redirect_uri: 'http://localhost:3000/callback',
        });
      const usedCode = (overrides: Record<string, unknown> = {}) => ({
        used: true,
        sessionId: 'session-from-first-exchange',
        clientId: dbClient.id,
        codeChallenge: null,
        expiresAt: new Date(Date.now() - 1000),
        ...overrides,
      });

      beforeEach(() => {
        setupForTokenIssuance();
        prisma.authorizationCode.update.mockRejectedValue(
          Object.assign(new Error('not found'), { code: 'P2025' }),
        );
      });

      it('ends the session issued from it when its own client replays it', async () => {
        prisma.authorizationCode.findUnique.mockResolvedValue(usedCode());

        const ended = [
          {
            id: 'session-from-first-exchange',
            userId: dbUser.id,
            clientIds: ['my-client'],
          },
        ];
        prisma.$queryRaw.mockResolvedValue(ended);

        await expect(replay()).rejects.toMatchObject({ code: 'invalid_grant' });
        expect(deletedSessions()).toEqual([['session-from-first-exchange']]);
        // The revoked tokens' client learns its session is gone.
        expect(backchannel.notifySessionsEnded).toHaveBeenCalledWith(
          realm,
          ended,
        );
      });

      it('leaves the session alone when another client presents it', async () => {
        prisma.authorizationCode.findUnique.mockResolvedValue(
          usedCode({ clientId: 'another-client' }),
        );

        await expect(replay()).rejects.toMatchObject({ code: 'invalid_grant' });
        expect(deletedSessions()).toEqual([]);
        expect(backchannel.notifySessionsEnded).not.toHaveBeenCalled();
      });

      it('leaves the session alone long after the code expired', async () => {
        prisma.authorizationCode.findUnique.mockResolvedValue(
          usedCode({ expiresAt: new Date(Date.now() - 60 * 60 * 1000) }),
        );

        await expect(replay()).rejects.toMatchObject({ code: 'invalid_grant' });
        expect(deletedSessions()).toEqual([]);
        expect(backchannel.notifySessionsEnded).not.toHaveBeenCalled();
      });
    });

    it('reflects the satisfied MFA context (acr/amr) when the code carries it', async () => {
      setupForTokenIssuance();
      prisma.authorizationCode.update.mockResolvedValue({
        ...authCode,
        satisfiedAcr: ACR_MFA,
        amr: ['pwd', 'otp'],
        used: true,
      });
      prisma.user.findUnique.mockResolvedValue(dbUser);

      await service.handleTokenRequest(
        realm,
        {
          grant_type: 'authorization_code',
          code: 'valid-auth-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
        },
        '127.0.0.1',
        'jest-agent',
      );

      // signJwt[0] = access token payload, signJwt[1] = id token payload
      const accessTokenPayload = jwkService.signJwt.mock.calls[0][0];
      const idTokenPayload = jwkService.signJwt.mock.calls[1][0];
      expect(accessTokenPayload.acr).toBe(ACR_MFA);
      expect(accessTokenPayload.amr).toEqual(['pwd', 'otp']);
      expect(idTokenPayload.acr).toBe(ACR_MFA);
      expect(idTokenPayload.amr).toContain('otp');

      // The satisfied context is also persisted on the new session so refresh
      // can preserve it.
      expect(prisma.session.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            satisfiedAcr: ACR_MFA,
            amr: ['pwd', 'otp'],
            realmId: realm.id,
            clientId: 'my-client',
          }),
        }),
      );
    });

    describe('protocol mappers in the access token, the ID token and UserInfo', () => {
      const mapper = (
        name: string,
        config: Record<string, unknown>,
        mapperType = 'oidc-hardcoded-claim-mapper',
      ) => ({
        id: `mapper-${name}`,
        clientScopeId: 'scope-profile',
        protocol: 'openid-connect',
        mapperType,
        name,
        config,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const claim = (name: string, value: string, targets = {}) =>
        mapper(name, { 'claim.name': name, 'claim.value': value, ...targets });

      async function redeem(code: Partial<typeof authCode> = {}) {
        setupForTokenIssuance();
        prisma.authorizationCode.update.mockResolvedValue({
          ...authCode,
          ...code,
          used: true,
        });
        prisma.user.findUnique.mockResolvedValue(dbUser);
        const result = await service.handleTokenRequest(
          realm,
          {
            grant_type: 'authorization_code',
            code: 'valid-auth-code',
            client_id: 'my-client',
            client_secret: 'correct-secret',
            redirect_uri: 'https://app.example.com/callback',
          },
          '127.0.0.1',
          'jest-agent',
        );
        return {
          result,
          access: jwkService.signJwt.mock.calls[0][0] as Record<
            string,
            unknown
          >,
          id: jwkService.signJwt.mock.calls[1][0] as Record<string, unknown>,
        };
      }

      it('sends each mapper to the tokens its switches name', async () => {
        scopesService.getScopeMappers.mockResolvedValue([
          // Stored before 0.18.0: no switch, the access token only.
          claim('legacy', 'l'),
          claim('everywhere', 'e', {
            'access.token.claim': 'true',
            'id.token.claim': 'true',
            'userinfo.token.claim': 'true',
          }),
          claim('id_only', 'i', {
            'access.token.claim': 'false',
            'id.token.claim': 'true',
          }),
          claim('access_only', 'a', { 'id.token.claim': 'false' }),
        ]);

        const { access, id } = await redeem();

        expect(access).toMatchObject({
          legacy: 'l',
          everywhere: 'e',
          access_only: 'a',
        });
        expect(access).not.toHaveProperty('id_only');
        expect(id).toMatchObject({ everywhere: 'e', id_only: 'i' });
        expect(id).not.toHaveProperty('legacy');
        expect(id).not.toHaveProperty('access_only');
      });

      it('puts the organization claim in both tokens, from the organizations loaded for the granted scopes', async () => {
        scopesService.getScopeMappers.mockResolvedValue([
          mapper(
            'organization',
            {
              'claim.name': 'organization',
              'access.token.claim': 'true',
              'id.token.claim': 'true',
            },
            'oidc-organization-membership-mapper',
          ),
        ]);
        // The client has the organization scope: resolveClientScopes grants
        // organization:<alias> as asked.
        scopesService.parseAndValidate.mockReturnValue(['openid']);
        scopesService.resolveClientScopes.mockResolvedValue([
          'openid',
          'organization:acme',
        ]);
        scopesService.organizationsForClaim.mockResolvedValue([
          { id: 'org-1', alias: 'acme', name: 'Acme' },
        ]);

        const { access, id } = await redeem({
          scope: 'openid organization:acme',
        });

        expect(access['scope']).toBe('openid organization:acme');
        expect(scopesService.organizationsForClaim).toHaveBeenCalledWith(
          realm.id,
          dbUser.id,
          ['openid', 'organization:acme'],
        );
        expect(access['organization']).toEqual(['acme']);
        expect(id['organization']).toEqual(['acme']);
      });

      it.each(['optional', 'disabled', 'required', 'locked'])(
        'applies only current optional mappings at exchange (personal=%s)',
        async (kind) => {
          prisma.userConsentHistory.findMany.mockResolvedValue([
            {
              action: 'updated',
              metadata: {
                declinedCategories: {
                  personal: {
                    version: '1',
                    policyId: 'older',
                    scopes: ['profile'],
                  },
                  orgs: { version: null, policyId: null },
                },
              },
            },
          ]);
          prisma.consentCategory.findMany.mockResolvedValue([
            {
              id: 'personal',
              key: 'personal',
              scopes: ['email'],
              enabled: kind !== 'disabled',
              configurableByUser: true,
            },
            {
              id: 'current',
              key: 'email',
              scopes: [],
              required: kind === 'required',
              configurableByUser: kind !== 'locked',
            },
            { id: 'orgs', key: 'orgs', scopes: ['reports', 'organization'] },
          ]);
          scopesService.parseAndValidate.mockReturnValue([
            'openid',
            'profile',
            'email',
          ]);
          scopesService.resolveClientScopes.mockResolvedValue([
            'openid',
            'reports',
            'organization:acme',
            'new-default',
          ]);
          const { access } = await redeem({ scope: 'openid profile email' });
          expect(access['scope']).toBe(
            kind === 'optional'
              ? 'openid profile new-default'
              : 'openid profile email new-default',
          );
          expect(prisma.userConsentHistory.findMany).toHaveBeenCalledTimes(1);
          expect(prisma.consentCategory.findMany).toHaveBeenCalledTimes(1);
          expect(prisma.consentCategory.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
              where: {
                realmId: realm.id,
                OR: [
                  { id: { in: ['personal', 'orgs'] } },
                  { enabled: true, required: true },
                  { enabled: true, configurableByUser: false },
                ],
              },
              select: {
                id: true,
                key: true,
                scopes: true,
                enabled: true,
                required: true,
                configurableByUser: true,
              },
            }),
          );
        },
      );

      it('honors new defaults when no refusal applies to the code', async () => {
        prisma.userConsentHistory.findMany.mockResolvedValue([
          {
            action: 'granted',
            metadata: { declinedCategories: {}, policyVersions: {} },
          },
        ]);
        scopesService.resolveClientScopes.mockResolvedValue(['reports']);
        const { access } = await redeem({ scope: 'openid' });
        expect(access['scope']).toBe('openid reports');
        expect(prisma.userConsentHistory.findMany).toHaveBeenCalledTimes(1);
        expect(prisma.consentCategory.findMany).not.toHaveBeenCalled();
        expect(prisma.userConsent.findUnique).not.toHaveBeenCalled();
      });

      it('does not look up organizations without an organization mapper', async () => {
        scopesService.getScopeMappers.mockResolvedValue([claim('x', 'y')]);
        await redeem();
        expect(scopesService.organizationsForClaim).not.toHaveBeenCalled();
      });

      it('never lets a mapper set a claim only the server sets in the ID token', async () => {
        const everywhere = {
          'access.token.claim': 'true',
          'id.token.claim': 'true',
        };
        scopesService.getScopeMappers.mockResolvedValue(
          [
            'iss',
            'sub',
            'aud',
            'azp',
            'typ',
            'sid',
            'acr',
            'amr',
            'nonce',
            'auth_time',
            'at_hash',
            'c_hash',
            'exp',
            'iat',
            'jti',
          ].map((name) => claim(name, 'forged', everywhere)),
        );

        const { access, id } = await redeem({ nonce: null as never });

        for (const payload of [access, id]) {
          expect(Object.values(payload)).not.toContain('forged');
        }
        expect(id).toMatchObject({
          sub: dbUser.id,
          aud: 'my-client',
          azp: 'my-client',
          typ: 'ID',
          acr: ACR_PASSWORD,
          at_hash: FAKE_AT_HASH,
        });
        // Left out by the server, so not added by a mapper either.
        expect(id).not.toHaveProperty('nonce');
        expect(id).not.toHaveProperty('amr');
        expect(id).not.toHaveProperty('exp');
      });

      it('keeps the request nonce in the ID token when a mapper names it', async () => {
        scopesService.getScopeMappers.mockResolvedValue([
          claim('nonce', 'forged', { 'id.token.claim': 'true' }),
        ]);

        const { id } = await redeem();

        expect(id['nonce']).toBe('test-nonce');
      });

      it('issues the tokens without a mapper that fails, and logs it without values', async () => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => {});
        const executeMapper = jest
          .spyOn(ProtocolMapperExecutor.prototype as any, 'executeMapper')
          .mockImplementationOnce(() => {
            throw new Error('value-of-a-claim');
          });
        scopesService.getScopeMappers.mockResolvedValue([
          claim('broken', 'b'),
          claim('working', 'w', { 'id.token.claim': 'true' }),
        ]);

        try {
          const { result, access, id } = await redeem();

          expect(result.access_token).toBeDefined();
          expect(result.id_token).toBeDefined();
          expect(access).not.toHaveProperty('broken');
          expect(access['working']).toBe('w');
          expect(id['working']).toBe('w');
          const lines = warn.mock.calls.map((c) => String(c[0]));
          expect(lines).toEqual([
            expect.stringContaining(
              "Protocol mapper 'broken' (oidc-hardcoded-claim-mapper) failed for the access claims of client 'my-client' in realm 'test-realm'",
            ),
          ]);
          expect(lines.join()).not.toContain('value-of-a-claim');
        } finally {
          warn.mockRestore();
          executeMapper.mockRestore();
        }
      });

      it('issues the tokens with the standard claims when the mappers cannot be loaded', async () => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => {});
        scopesService.getScopeMappers.mockRejectedValue(new Error('db down'));

        try {
          const { result, access } = await redeem();

          expect(result.access_token).toBeDefined();
          expect(access['sub']).toBe(dbUser.id);
          expect(warn).toHaveBeenCalledWith(
            expect.stringContaining(
              "Could not load the protocol mappers for client 'my-client' in realm 'test-realm'",
            ),
          );
        } finally {
          warn.mockRestore();
        }
      });

      it('gives the ID token the access token lifespan, as Keycloak does', async () => {
        await redeem();

        expect(jwkService.signJwt.mock.calls[1][3]).toBe(
          realm.accessTokenLifespan,
        );
      });
    });

    it('defaults to password-level acr and invents no amr when the code carries none', async () => {
      setupForTokenIssuance();
      prisma.authorizationCode.update.mockResolvedValue({
        ...authCode,
        satisfiedAcr: null,
        amr: [],
        used: true,
      });
      prisma.user.findUnique.mockResolvedValue(dbUser);

      await service.handleTokenRequest(
        realm,
        {
          grant_type: 'authorization_code',
          code: 'valid-auth-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
        },
        '127.0.0.1',
        'jest-agent',
      );

      const accessTokenPayload = jwkService.signJwt.mock.calls[0][0];
      expect(accessTokenPayload.acr).toBe(ACR_PASSWORD);
      // A federated sign-in records no method; claiming `pwd` would be false.
      expect(accessTokenPayload).not.toHaveProperty('amr');
    });

    it('should throw invalid_request when code is missing', async () => {
      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'authorization_code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
        }),
        'invalid_request',
        400,
      );
    });

    it('should throw invalid_grant when code does not exist', async () => {
      setupValidClient();
      // update throws P2025 because no row matches (code doesn't exist)
      prisma.authorizationCode.update.mockRejectedValue(makePrismaP2025());

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'authorization_code',
          code: 'nonexistent-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
        }),
        'invalid_grant',
        400,
      );
    });

    it('should throw invalid_grant when code is expired', async () => {
      setupValidClient();
      // update throws P2025 because the expiresAt filter excludes the expired row
      prisma.authorizationCode.update.mockRejectedValue(makePrismaP2025());

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'authorization_code',
          code: 'expired-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
        }),
        'invalid_grant',
        400,
      );
    });

    it('should throw invalid_grant when code was already used', async () => {
      setupValidClient();
      // update throws P2025 because used:false filter excludes the already-used row
      prisma.authorizationCode.update.mockRejectedValue(makePrismaP2025());

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'authorization_code',
          code: 'used-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
        }),
        'invalid_grant',
        400,
      );
    });

    it('should throw invalid_grant when code belongs to a different client', async () => {
      setupValidClient();
      prisma.authorizationCode.update.mockResolvedValue({
        ...authCode,
        clientId: 'some-other-client-db-id',
        used: true,
      });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'authorization_code',
          code: 'stolen-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
        }),
        'invalid_grant',
        400,
      );
    });

    it('should throw invalid_grant when redirect_uri does not match', async () => {
      setupValidClient();
      prisma.authorizationCode.update.mockResolvedValue({
        ...authCode,
        used: true,
      });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'authorization_code',
          code: 'valid-auth-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://evil.example.com/callback',
        }),
        'invalid_grant',
        400,
      );
    });

    it('should throw invalid_grant when user is not found for the code', async () => {
      setupValidClient();
      setupSigningKey();
      setupSessionCreate();
      prisma.authorizationCode.update.mockResolvedValue({
        ...authCode,
        used: true,
      });
      prisma.user.findUnique.mockResolvedValue(null);

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'authorization_code',
          code: 'valid-auth-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
        }),
        'invalid_grant',
        400,
      );
    });

    describe('PKCE', () => {
      const pkceAuthCode = {
        ...authCode,
        codeChallenge: 'expected-challenge',
        codeChallengeMethod: 'S256',
      };

      it('refuses a confidential MCP connector code stored without a challenge', async () => {
        const env = process.env;
        try {
          process.env = { ...env, MCP_REMOTE_ENABLED: 'true' };
          const connector = {
            ...dbClient,
            tokenEndpointAuthMethod: 'client_secret_post',
            registrationMetadata: { idenplaneMcp: 'connector' },
          };
          setupValidClient(connector);
          prisma.authorizationCode.update.mockResolvedValue({
            ...authCode,
            used: true,
          });
          await expect(
            service.handleTokenRequest(
              { ...realm, name: 'master' },
              {
                grant_type: 'authorization_code',
                code: authCode.code,
                client_id: connector.clientId,
                client_secret: 'correct-secret',
                redirect_uri: authCode.redirectUri,
              },
            ),
          ).rejects.toMatchObject({
            code: 'invalid_request',
            description: expect.stringContaining('code_challenge'),
          });
        } finally {
          process.env = env;
        }
      });

      it('should throw invalid_request when code has PKCE but code_verifier is missing', async () => {
        setupValidClient();
        // update succeeds (code exists, not used, not expired) and returns the pkce code
        prisma.authorizationCode.update.mockResolvedValue({
          ...pkceAuthCode,
          used: true,
        });

        await expectOAuthError(
          service.handleTokenRequest(realm, {
            grant_type: 'authorization_code',
            code: 'valid-auth-code',
            client_id: 'my-client',
            client_secret: 'correct-secret',
            redirect_uri: 'https://app.example.com/callback',
          }),
          'invalid_request',
          400,
        );
      });

      it('should throw invalid_grant when code_verifier does not match', async () => {
        setupValidClient();
        // update succeeds and returns the pkce code
        prisma.authorizationCode.update.mockResolvedValue({
          ...pkceAuthCode,
          used: true,
        });
        // sha256 returns a hex string; the base64url of its buffer will not match the stored challenge
        crypto.sha256.mockReturnValue('aabbccdd');

        await expectOAuthError(
          service.handleTokenRequest(realm, {
            grant_type: 'authorization_code',
            code: 'valid-auth-code',
            client_id: 'my-client',
            client_secret: 'correct-secret',
            redirect_uri: 'https://app.example.com/callback',
            code_verifier: 'wrong-verifier',
          }),
          'invalid_grant',
          400,
        );
      });

      it('should succeed when code_verifier is valid', async () => {
        const hexHash = 'aabbccdd';
        const expectedChallenge = Buffer.from(hexHash, 'hex').toString(
          'base64url',
        );

        setupForTokenIssuance();
        prisma.authorizationCode.update.mockResolvedValue({
          ...pkceAuthCode,
          codeChallenge: expectedChallenge,
          used: true,
        });
        prisma.user.findUnique.mockResolvedValue(dbUser);
        crypto.sha256.mockReturnValue(hexHash);

        const result = await service.handleTokenRequest(realm, {
          grant_type: 'authorization_code',
          code: 'valid-auth-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
          code_verifier: 'correct-verifier',
        });

        expect(result.access_token).toBeDefined();
      });
    });
  });

  // -----------------------------------------------------------------------
  // Device code grant — polling interval enforcement (RFC 8628 §3.5)
  // -----------------------------------------------------------------------

  describe('handleTokenRequest - device_code grant', () => {
    const deviceClientId = 'device-client';
    const deviceClientSecret = 'device-secret';

    const deviceClient = {
      ...dbClient,
      clientId: deviceClientId,
      clientSecret: '$argon2id$hashed-device-secret',
      grantTypes: ['urn:ietf:params:oauth:grant-type:device_code'],
    };

    function makeDeviceCode(overrides: Record<string, unknown> = {}) {
      return {
        id: 'dc-1',
        deviceCode: 'test-device-code',
        userCode: 'ABCD-EFGH',
        clientId: deviceClient.id,
        realmId: realm.id,
        scope: 'openid',
        userId: dbUser.id,
        approved: true,
        denied: false,
        interval: 5,
        lastPolledAt: null as Date | null,
        expiresAt: new Date(Date.now() + 600_000),
        createdAt: new Date(),
        ...overrides,
      };
    }

    function setupDeviceClient() {
      prisma.client.findUnique.mockResolvedValue(deviceClient as any);
      crypto.verifyPassword.mockResolvedValue(true);
    }

    it('should throw slow_down when polled before the interval elapses', async () => {
      setupDeviceClient();
      prisma.deviceCode.findUnique.mockResolvedValue(
        makeDeviceCode({
          // lastPolledAt is only 2 seconds ago — interval is 5 s, so too soon
          lastPolledAt: new Date(Date.now() - 2_000),
        }) as any,
      );
      prisma.deviceCode.update.mockResolvedValue({} as any);

      const promise = service.handleTokenRequest(realm, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: 'test-device-code',
        client_id: deviceClientId,
        client_secret: deviceClientSecret,
      });
      await expectOAuthError(promise, 'slow_down', 400);
      // RFC 8628 §3.5 codes carry no error_description.
      try {
        await promise;
      } catch (err) {
        expect((err as OAuthTokenError).getResponse()).toEqual({
          error: 'slow_down',
        });
      }
    });

    it('refuses a device code issued to another client (invalid_grant)', async () => {
      setupDeviceClient();
      prisma.deviceCode.findUnique.mockResolvedValue(
        makeDeviceCode({ clientId: 'some-other-client' }) as any,
      );

      await expect(
        service.handleTokenRequest(realm, {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: 'test-device-code',
          client_id: deviceClientId,
          client_secret: deviceClientSecret,
        }),
      ).rejects.toThrow('The device code was issued to another client');
      expect(prisma.deviceCode.update).not.toHaveBeenCalled();
    });

    it('should increase the polling interval by 5 seconds when returning slow_down', async () => {
      setupDeviceClient();
      const dc = makeDeviceCode({
        lastPolledAt: new Date(Date.now() - 2_000),
        interval: 5,
      });
      prisma.deviceCode.findUnique.mockResolvedValue(dc as any);
      prisma.deviceCode.update.mockResolvedValue({} as any);

      await expect(
        service.handleTokenRequest(realm, {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: 'test-device-code',
          client_id: deviceClientId,
          client_secret: deviceClientSecret,
        }),
      ).rejects.toThrow('slow_down');

      // The update must bump the interval by 5
      expect(prisma.deviceCode.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            interval: 10,
            lastPolledAt: expect.any(Date),
          }),
        }),
      );
    });

    it('should not throw slow_down when polled after the full interval has elapsed', async () => {
      setupForTokenIssuance(deviceClient);
      const dc = makeDeviceCode({
        // 6 seconds ago — safely past the 5 s interval
        lastPolledAt: new Date(Date.now() - 6_000),
      });
      prisma.deviceCode.findUnique.mockResolvedValue(dc as any);
      prisma.deviceCode.update.mockResolvedValue({} as any);
      prisma.user.findUnique.mockResolvedValue(dbUser as any);

      const result = await service.handleTokenRequest(realm, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: 'test-device-code',
        client_id: deviceClientId,
        client_secret: deviceClientSecret,
      });

      expect(result.access_token).toBeDefined();
    });

    it('should not throw slow_down on the very first poll (no lastPolledAt)', async () => {
      setupForTokenIssuance(deviceClient);
      const dc = makeDeviceCode({ lastPolledAt: null });
      prisma.deviceCode.findUnique.mockResolvedValue(dc as any);
      prisma.deviceCode.update.mockResolvedValue({} as any);
      prisma.user.findUnique.mockResolvedValue(dbUser as any);

      const result = await service.handleTokenRequest(realm, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: 'test-device-code',
        client_id: deviceClientId,
        client_secret: deviceClientSecret,
      });

      expect(result.access_token).toBeDefined();
    });

    it('should record the poll timestamp on a normal (non-slow) poll', async () => {
      setupForTokenIssuance(deviceClient);
      const dc = makeDeviceCode({ lastPolledAt: null });
      prisma.deviceCode.findUnique.mockResolvedValue(dc as any);
      prisma.deviceCode.update.mockResolvedValue({} as any);
      prisma.user.findUnique.mockResolvedValue(dbUser as any);

      await service.handleTokenRequest(realm, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: 'test-device-code',
        client_id: deviceClientId,
        client_secret: deviceClientSecret,
      });

      // The first update call must set lastPolledAt without changing interval
      expect(prisma.deviceCode.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ lastPolledAt: expect.any(Date) }),
        }),
      );
      // The session records its realm and the device client.
      expect(prisma.session.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          realmId: realm.id,
          clientId: deviceClientId,
        }),
      });
    });

    it.each([
      { scope: '', requireApiScope: false },
      { scope: 'profile', requireApiScope: true },
    ])(
      'refuses an approved device without a qualifying scope ($scope)',
      async ({ scope, requireApiScope }) => {
        setupForTokenIssuance(deviceClient);
        const resource = 'https://api.example.com';
        prisma.client.findMany.mockResolvedValue([
          {
            resourceIdentifier: resource,
            requireApiScope,
            apiScopes: [{ clientScope: { name: 'orders:read' } }],
          },
        ]);
        prisma.deviceCode.findUnique.mockResolvedValue(
          makeDeviceCode({ scope }),
        );
        prisma.user.findUnique.mockResolvedValue(dbUser);

        await expectOAuthError(
          service.handleTokenRequest(realm, {
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            device_code: 'test-device-code',
            client_id: deviceClientId,
            client_secret: deviceClientSecret,
            resource,
          }),
          'invalid_scope',
          400,
        );
        expect(prisma.deviceCode.deleteMany).not.toHaveBeenCalled();
        expect(jwkService.signJwt).not.toHaveBeenCalled();
        expect(metrics.authTokenIssuedTotal.inc).not.toHaveBeenCalled();
      },
    );

    it('carries the acr, amr and auth_time of the approving sign-in into the session and tokens', async () => {
      setupForTokenIssuance(deviceClient);
      const authTime = new Date(Date.now() - 60_000);
      prisma.deviceCode.findUnique.mockResolvedValue(
        makeDeviceCode({
          satisfiedAcr: ACR_MFA,
          amr: ['pwd', 'otp'],
          authTime,
        }) as any,
      );
      prisma.deviceCode.update.mockResolvedValue({} as any);
      prisma.user.findUnique.mockResolvedValue(dbUser as any);
      // A user with a second factor: an MFA-level approval is enough.
      (service as any).mfaService.isMfaRequired.mockResolvedValue(true);

      const result = await service.handleTokenRequest(realm, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: 'test-device-code',
        client_id: deviceClientId,
        client_secret: deviceClientSecret,
      });

      expect(result.access_token).toBeDefined();
      expect(prisma.session.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          satisfiedAcr: ACR_MFA,
          amr: ['pwd', 'otp'],
          authTime,
        }),
      });
      expect(jwkService.signJwt.mock.calls[0][0]).toMatchObject({
        acr: ACR_MFA,
        amr: ['pwd', 'otp'],
      });
      // Redeemed once, conditionally.
      expect(prisma.deviceCode.deleteMany).toHaveBeenCalledWith({
        where: { id: 'dc-1', approved: true },
      });
    });

    it('refuses an approval without the second factor the user needs', async () => {
      setupForTokenIssuance(deviceClient);
      prisma.deviceCode.findUnique.mockResolvedValue(
        makeDeviceCode({ satisfiedAcr: null, amr: [] }) as any,
      );
      prisma.deviceCode.update.mockResolvedValue({} as any);
      prisma.user.findUnique.mockResolvedValue(dbUser as any);
      (service as any).mfaService.isMfaRequired.mockResolvedValue(true);

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: 'test-device-code',
          client_id: deviceClientId,
          client_secret: deviceClientSecret,
        }),
        'invalid_grant',
        400,
      );
      expect(prisma.deviceCode.deleteMany).not.toHaveBeenCalled();
      expect(prisma.session.create).not.toHaveBeenCalled();
    });

    it.each([true, false])(
      'rechecks the category at device redemption, including declined defaults (enabled=%s)',
      async (enabled) => {
        setupForTokenIssuance(deviceClient);
        prisma.deviceCode.findUnique.mockResolvedValue(
          makeDeviceCode({ scope: 'openid profile' }) as never,
        );
        prisma.deviceCode.update.mockResolvedValue({} as never);
        prisma.user.findUnique.mockResolvedValue(dbUser);
        prisma.deviceCode.deleteMany.mockResolvedValue({ count: 1 });
        prisma.userConsentHistory.findMany.mockResolvedValue([
          {
            action: 'updated',
            metadata: {
              declinedCategories: {
                private: { scopes: ['reports', 'profile'] },
              },
            },
          },
        ]);
        prisma.consentCategory.findMany.mockResolvedValue(
          enabled
            ? [
                {
                  id: 'private',
                  key: 'private',
                  scopes: ['profile', 'reports'],
                },
              ]
            : [],
        );
        scopesService.parseAndValidate.mockReturnValue(['openid', 'profile']);
        scopesService.resolveClientScopes.mockResolvedValue([
          'reports',
          'groups',
        ]);
        const result = await service.handleTokenRequest(realm, {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: 'test-device-code',
          client_id: deviceClientId,
          client_secret: deviceClientSecret,
        });
        const expected = enabled
          ? 'openid groups'
          : 'openid profile reports groups';
        expect(result.scope).toBe(expected);
        expect(prisma.userConsentHistory.findMany).toHaveBeenCalledTimes(1);
        expect(prisma.consentCategory.findMany).toHaveBeenCalledTimes(1);
        expect(
          prisma.session.create.mock.calls[0][0].data.refreshTokens.create
            .scope,
        ).toBe(expected);
      },
    );

    it('issues tokens for an approved code once: a concurrent redemption is refused', async () => {
      setupForTokenIssuance(deviceClient);
      prisma.deviceCode.findUnique.mockResolvedValue(makeDeviceCode() as any);
      prisma.deviceCode.update.mockResolvedValue({} as any);
      prisma.user.findUnique.mockResolvedValue(dbUser as any);
      prisma.deviceCode.deleteMany.mockResolvedValue({ count: 0 });

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: 'test-device-code',
          client_id: deviceClientId,
          client_secret: deviceClientSecret,
        }),
        'invalid_grant',
        400,
      );
      expect(prisma.session.create).not.toHaveBeenCalled();
    });

    it.each([
      ['disabled', { enabled: false }],
      ['locked', {}],
    ])(
      'refuses tokens to a user %s after approving the device',
      async (state, userOverrides) => {
        setupDeviceClient();
        prisma.deviceCode.findUnique.mockResolvedValue(makeDeviceCode() as any);
        prisma.deviceCode.update.mockResolvedValue({} as any);
        prisma.user.findUnique.mockResolvedValue({
          ...dbUser,
          ...userOverrides,
        });
        if (state === 'locked') {
          bruteForceService.checkLocked.mockReturnValue({ locked: true });
        }

        await expectOAuthError(
          service.handleTokenRequest(realm, {
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            device_code: 'test-device-code',
            client_id: deviceClientId,
            client_secret: deviceClientSecret,
          }),
          'invalid_grant',
          400,
        );
        expect(prisma.session.create).not.toHaveBeenCalled();
      },
    );

    it('should throw authorization_pending when not yet approved', async () => {
      setupDeviceClient();
      prisma.deviceCode.findUnique.mockResolvedValue(
        makeDeviceCode({ approved: false, userId: null }) as any,
      );
      prisma.deviceCode.update.mockResolvedValue({} as any);

      const promise = service.handleTokenRequest(realm, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: 'test-device-code',
        client_id: deviceClientId,
        client_secret: deviceClientSecret,
      });
      await expectOAuthError(promise, 'authorization_pending', 400);
      try {
        await promise;
      } catch (err) {
        expect((err as OAuthTokenError).getResponse()).toEqual({
          error: 'authorization_pending',
        });
      }
    });

    it('should throw access_denied when device is denied', async () => {
      setupDeviceClient();
      prisma.deviceCode.findUnique.mockResolvedValue(
        makeDeviceCode({ denied: true }) as any,
      );
      prisma.deviceCode.update.mockResolvedValue({} as any);

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: 'test-device-code',
          client_id: deviceClientId,
          client_secret: deviceClientSecret,
        }),
        'access_denied',
        400,
      );
    });

    it('should throw expired_token when device code is expired', async () => {
      setupDeviceClient();
      prisma.deviceCode.findUnique.mockResolvedValue(
        makeDeviceCode({ expiresAt: new Date(Date.now() - 1_000) }) as any,
      );

      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: 'test-device-code',
          client_id: deviceClientId,
          client_secret: deviceClientSecret,
        }),
        'expired_token',
        400,
      );
    });

    it('should throw invalid_request when device_code parameter is missing', async () => {
      await expectOAuthError(
        service.handleTokenRequest(realm, {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          client_id: deviceClientId,
          client_secret: deviceClientSecret,
        }),
        'invalid_request',
        400,
      );
    });
  });

  // -----------------------------------------------------------------------
  // issueTokens - ID token generation and scope filtering
  // -----------------------------------------------------------------------

  describe('issueTokens', () => {
    it('should include id_token when openid scope is present', async () => {
      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);
      scopesService.hasOpenidScope.mockReturnValue(true);

      // signJwt returns different tokens for access vs. id
      jwkService.signJwt
        .mockResolvedValueOnce(FAKE_ACCESS_TOKEN)
        .mockResolvedValueOnce(FAKE_ID_TOKEN);

      const result = await codeGrant({ scope: 'openid' });

      expect(result.id_token).toBe(FAKE_ID_TOKEN);
      // signJwt should be called twice: access token + id token
      expect(jwkService.signJwt).toHaveBeenCalledTimes(2);

      // The second call (id token) should include at_hash and typ: 'ID'
      const idTokenPayload = jwkService.signJwt.mock.calls[1][0];
      expect(idTokenPayload).toEqual(
        expect.objectContaining({
          typ: 'ID',
          at_hash: FAKE_AT_HASH,
        }),
      );
    });

    it('should not include id_token when openid scope is absent', async () => {
      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);
      scopesService.hasOpenidScope.mockReturnValue(false);

      const result = await codeGrant({ scope: 'profile' });

      expect(result.id_token).toBeUndefined();
      // signJwt should be called only once (access token)
      expect(jwkService.signJwt).toHaveBeenCalledTimes(1);
    });

    it('should include nonce in id_token when provided via authorization_code grant', async () => {
      const codeWithNonce = {
        id: 'authcode-1',
        code: 'valid-auth-code',
        clientId: dbClient.id,
        userId: dbUser.id,
        redirectUri: 'https://app.example.com/callback',
        scope: 'openid',
        nonce: 'my-nonce-value',
        codeChallenge: null,
        codeChallengeMethod: null,
        acrValues: null,
        satisfiedAcr: null,
        amr: [] as string[],
        used: false,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
      };

      setupForTokenIssuance();
      prisma.authorizationCode.findUnique.mockResolvedValue(codeWithNonce);
      prisma.authorizationCode.update.mockResolvedValue({
        ...codeWithNonce,
        used: true,
      });
      prisma.user.findUnique.mockResolvedValue(dbUser);
      jwkService.signJwt
        .mockResolvedValueOnce(FAKE_ACCESS_TOKEN)
        .mockResolvedValueOnce(FAKE_ID_TOKEN);

      await service.handleTokenRequest(realm, {
        grant_type: 'authorization_code',
        code: 'valid-auth-code',
        client_id: 'my-client',
        client_secret: 'correct-secret',
        redirect_uri: 'https://app.example.com/callback',
      });

      // The second signJwt call (id token) should include the nonce
      const idTokenPayload = jwkService.signJwt.mock.calls[1][0];
      expect(idTokenPayload).toEqual(
        expect.objectContaining({
          nonce: 'my-nonce-value',
        }),
      );
    });

    it('should default scopes to ["openid"] when no scope is provided', async () => {
      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);
      scopesService.parseAndValidate.mockReturnValue([]);
      scopesService.toString.mockReturnValue('openid');

      const result = await codeGrant();

      expect(result.scope).toBe('openid');
      expect(scopesService.getClaimsForScopes).toHaveBeenCalledWith(['openid']);
    });

    it('should throw when no active signing key exists', async () => {
      setupValidClient();
      setupSessionCreate();
      prisma.user.findUnique.mockResolvedValue(dbUser);
      prisma.realmSigningKey.findFirst.mockResolvedValue(null);

      await expect(codeGrant({ scope: 'openid' })).rejects.toThrow(
        'No active signing key found for realm',
      );
    });

    it('should include realm_access and resource_access when roles scope grants them', async () => {
      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);

      scopesService.getClaimsForScopes.mockReturnValue(
        new Set(['sub', 'realm_access', 'resource_access']),
      );

      prisma.userRole.findMany.mockResolvedValue([
        {
          userId: dbUser.id,
          roleId: 'role-1',
          role: { id: 'role-1', name: 'admin', clientId: null, client: null },
        },
        {
          userId: dbUser.id,
          roleId: 'role-2',
          role: {
            id: 'role-2',
            name: 'viewer',
            clientId: dbClient.id,
            client: { clientId: 'my-client' },
          },
        },
      ]);

      await codeGrant({ scope: 'openid roles' });

      const accessTokenPayload = jwkService.signJwt.mock.calls[0][0];
      expect(accessTokenPayload.realm_access).toEqual({
        roles: ['admin'],
      });
      expect(accessTokenPayload.resource_access).toEqual({
        'my-client': { roles: ['viewer'] },
      });
    });

    it('should include roles by default when scope parameter is not provided', async () => {
      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);
      scopesService.getClaimsForScopes.mockReturnValue(new Set(['sub']));
      scopesService.parseAndValidate.mockReturnValue([]);
      scopesService.toString.mockReturnValue('openid');

      prisma.userRole.findMany.mockResolvedValue([
        {
          userId: dbUser.id,
          roleId: 'role-1',
          role: { id: 'role-1', name: 'user', clientId: null, client: null },
        },
      ]);

      await codeGrant();

      const accessTokenPayload = jwkService.signJwt.mock.calls[0][0];
      expect(accessTokenPayload.realm_access).toEqual({
        roles: ['user'],
      });
    });

    it('should exclude roles when explicit scope is provided without roles scope', async () => {
      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);
      scopesService.parseAndValidate.mockReturnValue(['openid', 'profile']);
      scopesService.toString.mockReturnValue('openid profile');
      scopesService.getClaimsForScopes.mockReturnValue(
        new Set(['sub', 'name', 'preferred_username']),
      );

      prisma.userRole.findMany.mockResolvedValue([
        {
          userId: dbUser.id,
          roleId: 'role-1',
          role: { id: 'role-1', name: 'admin', clientId: null, client: null },
        },
      ]);

      await codeGrant({ scope: 'openid profile' });

      const accessTokenPayload = jwkService.signJwt.mock.calls[0][0];
      // scope is provided and realm_access is NOT in allowedClaims, so roles excluded
      expect(accessTokenPayload.realm_access).toBeUndefined();
      expect(accessTokenPayload.resource_access).toBeUndefined();
    });
  });

  // -----------------------------------------------------------------------
  // Scope filtering of claims
  // -----------------------------------------------------------------------

  describe('scope filtering of claims', () => {
    it('should pass the correct scopes through to getClaimsForScopes', async () => {
      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);
      scopesService.parseAndValidate.mockReturnValue(['openid', 'email']);
      scopesService.toString.mockReturnValue('openid email');
      scopesService.getClaimsForScopes.mockReturnValue(
        new Set(['sub', 'email', 'email_verified']),
      );

      await codeGrant({ scope: 'openid email' });

      expect(scopesService.parseAndValidate).toHaveBeenCalledWith(
        'openid email',
      );
      expect(scopesService.getClaimsForScopes).toHaveBeenCalledWith([
        'openid',
        'email',
      ]);
    });

    it('should call getClaimsForScopes twice when openid scope triggers id token', async () => {
      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);
      scopesService.parseAndValidate.mockReturnValue(['openid', 'profile']);
      scopesService.toString.mockReturnValue('openid profile');
      scopesService.getClaimsForScopes.mockReturnValue(
        new Set([
          'sub',
          'name',
          'preferred_username',
          'given_name',
          'family_name',
        ]),
      );
      scopesService.hasOpenidScope.mockReturnValue(true);

      jwkService.signJwt
        .mockResolvedValueOnce(FAKE_ACCESS_TOKEN)
        .mockResolvedValueOnce(FAKE_ID_TOKEN);

      await codeGrant({ scope: 'openid profile' });

      // Called once for access token claims, once for id token claims
      expect(scopesService.getClaimsForScopes).toHaveBeenCalledTimes(2);
    });

    it('should set the validated scope string on the token response', async () => {
      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);
      scopesService.parseAndValidate.mockReturnValue(['openid', 'profile']);
      scopesService.toString.mockReturnValue('openid profile');

      const result = await codeGrant({ scope: 'openid profile bogus' });

      expect(result.scope).toBe('openid profile');
    });
  });

  // -----------------------------------------------------------------------
  // getIssuer
  // -----------------------------------------------------------------------

  describe('issuer', () => {
    it('should build the issuer from BASE_URL and realm name', async () => {
      process.env['BASE_URL'] = 'https://auth.example.com';

      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);

      await codeGrant({ scope: 'openid' });

      const accessTokenPayload = jwkService.signJwt.mock.calls[0][0];
      expect(accessTokenPayload.iss).toBe(
        'https://auth.example.com/realms/test-realm',
      );

      delete process.env['BASE_URL'];
    });

    it('should default to http://localhost:3000 when BASE_URL is not set', async () => {
      delete process.env['BASE_URL'];

      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);

      await codeGrant({ scope: 'openid' });

      const accessTokenPayload = jwkService.signJwt.mock.calls[0][0];
      expect(accessTokenPayload.iss).toBe(
        'http://localhost:3000/realms/test-realm',
      );
    });
  });

  // -----------------------------------------------------------------------
  // Protecting an API: client scopes, audiences and resources (0.19.0)
  // -----------------------------------------------------------------------

  describe('protecting an API', () => {
    const API = 'https://api.example.com';
    const accessPayload = () =>
      jwkService.signJwt.mock.calls[0][0] as Record<string, unknown>;
    const audienceMapper = (config: Record<string, unknown>) => ({
      id: 'mapper-aud',
      clientScopeId: 'scope-orders',
      protocol: 'openid-connect',
      mapperType: 'oidc-audience-mapper',
      name: 'orders audience',
      config,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    /** A user's tokens; the resource is the authorization request's too. */
    const userRequest = (extra: { resource?: string } = {}) =>
      codeGrant({
        scope: 'openid',
        resource: extra.resource ? [extra.resource] : [],
        body: extra.resource ? { resource: extra.resource } : {},
      });
    /** A service account's tokens: the token request's scope is checked. */
    const serviceAccountRequest = (scope: string) => {
      setupValidClient({
        ...dbClient,
        serviceAccountUserId: dbUser.id,
      } as typeof dbClient);
      return service.handleTokenRequest(realm, {
        grant_type: 'client_credentials',
        client_id: 'my-client',
        client_secret: 'correct-secret',
        scope,
      });
    };

    beforeEach(() => {
      setupForTokenIssuance();
      prisma.user.findUnique.mockResolvedValue(dbUser);
      crypto.verifyPassword.mockResolvedValue(true);
      prisma.client.findMany.mockResolvedValue([{ resourceIdentifier: API }]);
    });

    it('issues the same access token as before to a client without resource or audience mapper', async () => {
      await userRequest();

      const payload = accessPayload();
      // The client itself, as a string, and the scope as requested.
      expect(payload['aud']).toBe('my-client');
      expect(payload['azp']).toBe('my-client');
      expect(payload['scope']).toBe('openid');
      // No resource is looked up and none is stored with the refresh token.
      expect(prisma.client.findMany).not.toHaveBeenCalled();
      const stored = (prisma.session.create.mock.calls[0][0] as any).data
        .refreshTokens.create;
      expect(stored).not.toHaveProperty('resource');
    });

    it('adds the audiences of the audience mappers, keeping the client first', async () => {
      scopesService.getScopeMappers.mockResolvedValue([
        audienceMapper({ 'included.client.audience': 'orders-api' }),
        audienceMapper({ 'included.custom.audience': API }),
        // Not for the access token: left out.
        audienceMapper({
          'included.custom.audience': 'https://id-only.example.com',
          'access.token.claim': 'false',
        }),
      ]);

      await userRequest();

      expect(accessPayload()['aud']).toEqual(['my-client', 'orders-api', API]);
      expect(accessPayload()['azp']).toBe('my-client');
    });

    it('checks a mapped resource URI unless explicit resources replace the mapper', async () => {
      const other = 'https://billing.example.com';
      scopesService.getScopeMappers.mockResolvedValue([
        audienceMapper({ 'included.custom.audience': other }),
      ]);
      prisma.client.findMany.mockResolvedValueOnce([
        {
          resourceIdentifier: other,
          requireApiScope: true,
          apiScopes: [{ clientScope: { name: 'billing:read' } }],
        },
      ]);

      await expectOAuthError(userRequest(), 'invalid_scope', 400);
      expect(jwkService.signJwt).not.toHaveBeenCalled();
      await userRequest({ resource: API });
      expect(accessPayload()['aud']).toBe(API);
    });

    it('checks mapper audiences on service account tokens before signing', async () => {
      scopesService.resolveClientScopes.mockResolvedValue(['profile']);
      scopesService.getScopeMappers.mockResolvedValue([
        audienceMapper({ 'included.custom.audience': API }),
      ]);
      prisma.client.findMany.mockResolvedValue([
        {
          resourceIdentifier: API,
          requireApiScope: true,
          apiScopes: [{ clientScope: { name: 'orders:read' } }],
        },
      ]);
      await expectOAuthError(
        serviceAccountRequest('profile'),
        'invalid_scope',
        400,
      );
      expect(jwkService.signJwt).not.toHaveBeenCalled();
    });

    async function expectConnectorDenial(body: Record<string, string>) {
      const env = process.env;
      try {
        process.env = {
          ...env,
          MCP_REMOTE_ENABLED: 'true',
          MCP_PUBLIC_URL: API,
        };
        const connector = {
          ...dbClient,
          tokenEndpointAuthMethod: 'client_secret_post',
          registrationMetadata: { idenplaneMcp: 'connector' },
          serviceAccountUserId: dbUser.id,
        };
        setupValidClient(connector);
        scopesService.resolveClientScopes.mockResolvedValue([
          'idenplane-mcp:read',
          'orders:read',
        ]);
        prisma.client.findMany.mockResolvedValue([
          {
            resourceIdentifier: API,
            requireApiScope: true,
            apiScopes: [{ clientScope: { name: 'orders:read' } }],
          },
        ]);
        await expectOAuthError(
          service.handleTokenRequest(
            { ...realm, name: 'master' },
            {
              client_id: connector.clientId,
              client_secret: 'correct-secret',
              ...body,
            },
          ),
          'invalid_scope',
          400,
        );
        expect(jwkService.signJwt).not.toHaveBeenCalled();
      } finally {
        process.env = env;
      }
    }

    it('checks the API against the final MCP grant after removing unapproved defaults', async () => {
      await expectConnectorDenial({
        grant_type: 'client_credentials',
        resource: API,
        scope: 'idenplane-mcp:read',
      });
    });

    it('lets no other mapper set the audience', async () => {
      scopesService.getScopeMappers.mockResolvedValue([
        {
          ...audienceMapper({ 'claim.name': 'aud', 'claim.value': 'evil' }),
          mapperType: 'oidc-hardcoded-claim-mapper',
        },
      ]);

      await userRequest();

      expect(accessPayload()['aud']).toBe('my-client');
    });

    it('issues the token for the requested resource (RFC 8707)', async () => {
      scopesService.getScopeMappers.mockResolvedValue([
        audienceMapper({ 'included.client.audience': 'orders-api' }),
      ]);

      await userRequest({ resource: API });

      expect(prisma.client.findMany).toHaveBeenCalledWith({
        where: {
          realmId: realm.id,
          resourceIdentifier: { in: [API] },
          enabled: true,
        },
        select: {
          resourceIdentifier: true,
          registrationMetadata: true,
          clientId: true,
        },
      });
      // The resource alone: the token is for that API.
      expect(accessPayload()['aud']).toBe(API);
      expect(accessPayload()['azp']).toBe('my-client');
      // The refresh token keeps it for the tokens it is refreshed into.
      const stored = (prisma.session.create.mock.calls[0][0] as any).data
        .refreshTokens.create;
      expect(stored.resource).toEqual([API]);
    });

    it('refuses a resource the realm has no resource server for, before issuing anything', async () => {
      prisma.client.findMany.mockResolvedValue([]);

      await expectOAuthError(
        userRequest({ resource: 'https://unknown.example.com' }),
        'invalid_target',
        400,
      );
      expect(jwkService.signJwt).not.toHaveBeenCalled();
    });

    it('refuses a resource that is not an absolute URI', async () => {
      await expectOAuthError(
        userRequest({ resource: 'orders-api' }),
        'invalid_target',
      );
      expect(prisma.client.findMany).not.toHaveBeenCalled();
    });

    it("refuses a client scope that is not the client's with invalid_scope", async () => {
      const { InvalidScopeError } = await import('../scopes/scope-names.js');
      scopesService.resolveClientScopes.mockRejectedValue(
        new InvalidScopeError(['orders:write']),
      );

      await expectOAuthError(
        serviceAccountRequest('openid orders:write'),
        'invalid_scope',
        400,
      );
      expect(scopesService.resolveClientScopes).toHaveBeenCalledWith(
        expect.objectContaining({ id: dbClient.id }),
        'openid orders:write',
        { strict: true },
      );
      expect(jwkService.signJwt).not.toHaveBeenCalled();
    });

    it("runs only the granted client scopes' mappers for a service account", async () => {
      scopesService.resolveClientScopes.mockResolvedValue([
        'openid',
        'orders:read',
      ]);

      const result = await serviceAccountRequest('openid orders:read');

      expect(accessPayload()['scope']).toBe('orders:read');
      expect(result.scope).toBe('orders:read');
      // Their mappers run too.
      expect(scopesService.getScopeMappers).toHaveBeenCalledWith(
        ['orders:read'],
        realm.id,
      );
    });

    describe.each([
      { kind: 'plain client', sub: dbClient.id, serviceAccountUserId: null },
      {
        kind: 'service account',
        sub: dbUser.id,
        serviceAccountUserId: dbUser.id,
      },
    ])('client_credentials ($kind)', ({ sub, serviceAccountUserId }) => {
      const read = { clientScope: { name: 'orders:read', builtIn: false } };
      beforeEach(() => {
        const client = { ...dbClient, serviceAccountUserId };
        setupValidClient(client);
        (service as any).scopesService = new ScopesService(prisma as any);
        prisma.clientDefaultScope.findMany.mockResolvedValue([]);
        prisma.clientOptionalScope.findMany.mockResolvedValue([read]);
        prisma.clientScope.findMany.mockResolvedValue([]);
      });

      const ccRequest = (extra: Record<string, unknown> = {}) =>
        service.handleTokenRequest(realm, {
          grant_type: 'client_credentials',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          ...extra,
        } as Record<string, string>);

      it.each([undefined, '', ' ', 'openid offline_access', 'unknown'])(
        'refuses a resource when no scope survives (requested: %s)',
        async (scope) => {
          const request = ccRequest({
            resource: API,
            ...(scope === undefined ? {} : { scope }),
          });
          await expectOAuthError(request, 'invalid_scope', 400);
          await expect(request).rejects.toMatchObject({
            description: expect.stringContaining('Assign a client scope'),
          });
          expect(events.recordLoginEvent).toHaveBeenCalledWith(
            expect.objectContaining({
              type: 'CLIENT_LOGIN_ERROR',
              clientId: dbClient.clientId,
              error: 'invalid_scope',
              details: { grant_type: 'client_credentials' },
            }),
          );
          expect(metrics.authTokenIssuedTotal.inc).not.toHaveBeenCalled();
          expect(jwkService.signJwt).not.toHaveBeenCalled();
        },
      );

      it('issues a token for the resource with the requested permission', async () => {
        const result = await ccRequest({ resource: API, scope: 'orders:read' });

        expect(result.scope).toBe('orders:read');
        expect(accessPayload()).toMatchObject({
          aud: API,
          azp: 'my-client',
          sub,
          scope: 'orders:read',
        });
      });

      it('keeps the client as aud and omits scope without a resource', async () => {
        const result = await ccRequest();

        expect(accessPayload()['aud']).toBe('my-client');
        expect(accessPayload()).not.toHaveProperty('scope');
        expect(result).not.toHaveProperty('scope');
      });

      it('refuses an unscoped token if the client ID is a registered resource URI', async () => {
        const client = { ...dbClient, clientId: API, serviceAccountUserId };
        setupValidClient(client);
        await expectOAuthError(
          ccRequest({ client_id: API }),
          'invalid_scope',
          400,
        );
        expect(jwkService.signJwt).not.toHaveBeenCalled();
      });

      it('grants a default scope for the resource when scope is omitted', async () => {
        prisma.clientDefaultScope.findMany.mockResolvedValue([read]);
        prisma.clientOptionalScope.findMany.mockResolvedValue([]);

        const result = await ccRequest({ resource: API });

        expect(result.scope).toBe('orders:read');
        expect(accessPayload()).toMatchObject({
          sub,
          aud: API,
          scope: 'orders:read',
        });
      });
    });

    it.each([
      { resource: [API, 'https://billing.example.com'], body: undefined },
      { resource: [], body: { resource: API } },
    ])(
      'refuses an empty grant when the code or token request names a resource ($resource)',
      async ({ resource, body }) => {
        await expectOAuthError(
          codeGrant({ scope: '', resource, body }),
          'invalid_scope',
          400,
        );
        expect(jwkService.signJwt).not.toHaveBeenCalled();
        expect(prisma.session.create).not.toHaveBeenCalled();
        expect(metrics.authTokenIssuedTotal.inc).not.toHaveBeenCalled();
      },
    );

    it('refuses an empty grant when the client ID is a registered resource URI', async () => {
      setupValidClient({ ...dbClient, clientId: API });
      await expectOAuthError(
        codeGrant({ scope: '', body: { client_id: API } }),
        'invalid_scope',
        400,
      );
      expect(jwkService.signJwt).not.toHaveBeenCalled();
    });

    it('omits scope for a code granted no scopes without a resource', async () => {
      scopesService.hasOpenidScope.mockReturnValue(false);
      const result = await codeGrant({ scope: '' });

      expect(result).not.toHaveProperty('scope');
      expect(result).not.toHaveProperty('id_token');
      expect(accessPayload()).not.toHaveProperty('scope');
      expect(accessPayload().aud).toBe(dbClient.clientId);
      expect(scopesService.getClaimsForScopes).toHaveBeenCalledWith([]);
    });

    describe('refresh', () => {
      const stored = {
        id: 'rt-1',
        sessionId: 'session-1',
        tokenHash: FAKE_REFRESH_TOKEN_HASH,
        clientId: 'my-client',
        scope: 'openid',
        revoked: false,
        resource: [API],
        expiresAt: new Date(Date.now() + 3600 * 1000),
        session: {
          id: 'session-1',
          user: dbUser,
          satisfiedAcr: null as string | null,
          amr: [] as string[],
        },
      };
      const refresh = (extra: Record<string, unknown> = {}) =>
        service.handleTokenRequest(realm, {
          grant_type: 'refresh_token',
          refresh_token: 'orig-opaque-rt',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          ...extra,
        } as Record<string, string>);

      beforeEach(() => {
        prisma.refreshToken.findUnique.mockResolvedValue(stored);
        prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      });

      it('checks the current API policy on the stored resource before rotation', async () => {
        prisma.client.findMany.mockResolvedValue([
          {
            resourceIdentifier: API,
            requireApiScope: true,
            apiScopes: [{ clientScope: { name: 'orders:read' } }],
          },
        ]);
        await expectOAuthError(refresh(), 'invalid_scope', 400);
        expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
        expect(jwkService.signJwt).not.toHaveBeenCalled();
      });

      it('does not rotate a connector grant if only an unapproved default would qualify', async () => {
        prisma.refreshToken.findUnique.mockResolvedValue({
          ...stored,
          scope: 'idenplane-mcp:read',
        });
        await expectConnectorDenial({
          grant_type: 'refresh_token',
          refresh_token: 'orig-opaque-rt',
        });
        expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      });

      it('keeps the resources of the refresh token', async () => {
        await refresh();

        expect(accessPayload()['aud']).toBe(API);
        expect(prisma.refreshToken.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ resource: [API] }),
        });
      });

      it.each([
        { resource: [API], request: {} },
        { resource: [], request: { resource: API } },
        { resource: [API], request: { scope: ' ' } },
      ])(
        'refuses an empty grant before rotation (stored $resource, request $request)',
        async ({ resource, request }) => {
          prisma.refreshToken.findUnique.mockResolvedValue({
            ...stored,
            scope: '',
            resource,
          });
          await expectOAuthError(refresh(request), 'invalid_scope', 400);
          expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
          expect(prisma.refreshToken.create).not.toHaveBeenCalled();
          expect(jwkService.signJwt).not.toHaveBeenCalled();
          expect(metrics.authTokenIssuedTotal.inc).not.toHaveBeenCalled();
        },
      );

      it('keeps the existing user defaults for a legacy untracked scope', async () => {
        prisma.refreshToken.findUnique.mockResolvedValue({
          ...stored,
          scope: null,
        });
        scopesService.parseAndValidate.mockReturnValue([]);
        await refresh();

        expect(accessPayload()).toMatchObject({ aud: API, scope: 'openid' });
      });

      it('preserves an empty grant on rotation without a resource', async () => {
        prisma.refreshToken.findUnique.mockResolvedValue({
          ...stored,
          scope: '',
          resource: [],
        });
        scopesService.hasOpenidScope.mockReturnValue(false);
        const result = await refresh();

        expect(result).not.toHaveProperty('scope');
        expect(accessPayload()).not.toHaveProperty('scope');
        expect(accessPayload().aud).toBe(dbClient.clientId);
        expect(prisma.userConsentHistory.findMany).not.toHaveBeenCalled();
        expect(prisma.consentCategory.findMany).not.toHaveBeenCalled();
        expect(prisma.refreshToken.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ scope: '' }),
        });
      });

      it('refuses a resource the refresh token was not issued for', async () => {
        prisma.client.findMany.mockResolvedValue([
          { resourceIdentifier: 'https://other.example.com' },
        ]);

        await expectOAuthError(
          refresh({ resource: 'https://other.example.com' }),
          'invalid_target',
        );
        // Refused before the token is rotated.
        expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      });
    });

    describe('authorization_code', () => {
      const code = {
        id: 'authcode-1',
        code: 'valid-auth-code',
        clientId: dbClient.id,
        userId: dbUser.id,
        redirectUri: 'https://app.example.com/callback',
        scope: 'openid',
        nonce: null,
        codeChallenge: null,
        codeChallengeMethod: null,
        acrValues: null as string | null,
        satisfiedAcr: null as string | null,
        amr: [] as string[],
        resource: [API, 'https://billing.example.com'],
        used: true,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
      };
      const exchange = (extra: Record<string, unknown> = {}) =>
        service.handleTokenRequest(realm, {
          grant_type: 'authorization_code',
          code: 'valid-auth-code',
          client_id: 'my-client',
          client_secret: 'correct-secret',
          redirect_uri: 'https://app.example.com/callback',
          ...extra,
        } as Record<string, string>);

      beforeEach(() => {
        prisma.authorizationCode.update.mockResolvedValue(code);
      });

      it('issues the token for the resources of the authorization request', async () => {
        await exchange();

        expect(accessPayload()['aud']).toEqual([
          API,
          'https://billing.example.com',
        ]);
      });

      it('narrows them to the resource of the token request', async () => {
        await exchange({ resource: API });

        expect(accessPayload()['aud']).toBe(API);
      });
    });
  });
});
