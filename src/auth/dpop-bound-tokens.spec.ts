import { lookupsBackedBy } from '../cache/cached-lookups.mock.js';
// Mock modules that transitively import jose (ESM-only) to avoid parse errors
jest.mock('../crypto/jwk.service.js', () => ({
  JwkService: jest.fn(),
}));

import { AuthService, dpopBindingFor } from './auth.service.js';
import { OAuthTokenError } from './oauth-token-error.js';
import { ClientAuthenticator } from '../client-auth/client-authenticator.js';
import { ClientCertificateResolverRegistry } from '../client-auth/client-certificate-resolver.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';

/**
 * RFC 9449 DPoP-bound access tokens at the token endpoint: `cnf.jkt` and
 * `token_type: DPoP` on every grant when the request carried a proof (the
 * token endpoint checked it), set after mappers and plugins; refresh tokens
 * of public clients bound to the key (§5); codes bound by `dpop_jkt`
 * (§10); and `requireDpopBoundTokens` (§5.2).
 */

const JKT = '0ZcOCORZNYy-DWpqq30jZyJGHTN0d2HglBV3uiguA4I';
const OTHER_JKT = 'AAAAAORZNYy-DWpqq30jZyJGHTN0d2HglBV3uiguA4I';
const proof = (jkt = JKT) => ({
  dpop: { jkt, jti: 'jti-1', iat: Math.floor(Date.now() / 1000) },
});
const CNF = { jkt: JKT };
// Never matched: no certificate in these tests.
const X5T = 'n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg';

const realm = {
  id: 'realm-1',
  name: 'test-realm',
  enabled: true,
  accessTokenLifespan: 300,
  refreshTokenLifespan: 1800,
  offlineTokenLifespan: 86400,
  mtlsClientAuthEnabled: true,
} as Realm;

const signingKey = {
  id: 'key-1',
  realmId: realm.id,
  kid: 'kid-1',
  publicKey: 'pub',
  privateKey: 'priv',
  active: true,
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
  updatedAt: new Date('2026-01-01'),
};

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

const boundClient = {
  id: 'client-db-id',
  realmId: realm.id,
  clientId: 'bound-client',
  clientSecret: '$argon2id$hashed-secret',
  clientType: 'CONFIDENTIAL',
  enabled: true,
  grantTypes: [
    'password',
    'client_credentials',
    'refresh_token',
    'authorization_code',
    DEVICE_GRANT,
  ],
  redirectUris: ['https://app.example.com/callback'],
  serviceAccountUserId: null as string | null,
  tokenEndpointAuthMethod: null,
  tlsClientCertificateBoundAccessTokens: false,
  requireDpopBoundTokens: false,
};

const publicBoundClient = {
  ...boundClient,
  id: 'public-db-id',
  clientId: 'public-bound',
  clientType: 'PUBLIC',
  clientSecret: null as string | null,
};

const requiringClient = {
  ...boundClient,
  clientId: 'dpop-client',
  requireDpopBoundTokens: true,
};

async function expectOAuthError(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  const err = await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(OAuthTokenError);
  expect((err as OAuthTokenError).code).toBe(code);
}

describe('DPoP-bound access tokens (RFC 9449)', () => {
  let service: AuthService;
  let prisma: MockPrismaService;
  let signJwt: jest.Mock;
  let executeMappers: jest.Mock;
  let getScopeMappers: jest.Mock;
  let enrichToken: jest.Mock;
  let mfaService: Record<string, jest.Mock>;
  let smsOtp: { sendCode: jest.Mock };

  beforeEach(() => {
    prisma = createMockPrismaService();
    signJwt = jest.fn().mockResolvedValue('signed.jwt.token');
    executeMappers = jest.fn().mockReturnValue({});
    getScopeMappers = jest.fn().mockResolvedValue([]);
    enrichToken = jest.fn(async (payload: Record<string, unknown>) => payload);
    mfaService = {
      isMfaEnabled: jest.fn().mockResolvedValue(false),
      isMfaRequired: jest.fn().mockReturnValue(false),
      validateMfaChallengeWithAttemptCheck: jest.fn(),
      verifySecondFactor: jest.fn(),
      consumeMfaChallenge: jest.fn().mockResolvedValue(true),
    };
    const crypto = {
      verifyPassword: jest.fn().mockResolvedValue(true),
      generateSecret: jest.fn().mockReturnValue('raw-refresh-token'),
      sha256: jest.fn().mockReturnValue('refresh-token-hash'),
    };
    const scopesService = {
      parseAndValidate: jest.fn().mockReturnValue(['openid']),
      getClaimsForScopes: jest.fn().mockReturnValue(new Set(['sub'])),
      hasOpenidScope: jest.fn().mockReturnValue(false),
      toString: jest.fn((scopes: string[]) => scopes.join(' ')),
      getScopeMappers,
      resolveClientScopes: jest.fn().mockResolvedValue([]),
    };
    const lookups = lookupsBackedBy(prisma as any) as any;
    // Accepts exactly one certificate (X5T) for the self-signed client.
    const resolvers = new ClientCertificateResolverRegistry();
    resolvers.register({
      name: 'test',
      resolve: async ({ client, method, certificate }) =>
        certificate.x5tS256 === X5T
          ? { clientId: client.clientId, method, bindToCertificate: false }
          : { rejected: 'unknown certificate' },
    });
    smsOtp = {
      sendCode: jest.fn().mockResolvedValue({
        maskedPhone: '+1 ••• •• 42',
        expiresAt: new Date(Date.now() + 300_000),
        resendAvailableAt: new Date(Date.now() + 30_000),
      }),
    };

    prisma.realmSigningKey.findFirst.mockResolvedValue(signingKey);
    prisma.userRole.findMany.mockResolvedValue([]);
    (prisma as any).userGroup.findMany.mockResolvedValue([]);
    prisma.session.create.mockResolvedValue({ id: 'session-1' });
    prisma.refreshToken.create.mockResolvedValue({ id: 'rt-new' });
    prisma.user.findUnique.mockResolvedValue(dbUser);

    service = new AuthService(
      lookups,
      prisma as any,
      crypto as any,
      { signJwt, computeAtHash: jest.fn() } as any,
      scopesService as any,
      {
        checkLocked: jest.fn().mockReturnValue({ locked: false }),
        checkIpLocked: jest.fn().mockResolvedValue({ locked: false }),
        recordIpFailure: jest.fn().mockResolvedValue(undefined),
        resetFailures: jest.fn(),
        checkTotpRateLimit: jest.fn().mockResolvedValue({ blocked: false }),
        recordTotpFailure: jest.fn().mockResolvedValue(undefined),
        resetTotpFailures: jest.fn().mockResolvedValue(undefined),
      } as any,
      { isExpired: jest.fn().mockReturnValue(false) } as any,
      mfaService as any,
      { executeMappers } as any,
      { recordLoginEvent: jest.fn().mockResolvedValue(undefined) } as any,
      {
        authLoginTotal: { inc: jest.fn() },
        authTokenIssuedTotal: { inc: jest.fn() },
      } as any,
      { getOidcClaimsForUser: jest.fn().mockResolvedValue({}) } as any,
      { authenticateViaFederation: jest.fn() } as any,
      new ClientAuthenticator(
        lookups,
        {
          verify: (client: { clientSecret: string | null }, secret: string) =>
            crypto.verifyPassword(client.clientSecret, secret),
        } as any,
        resolvers,
        { enabled: true },
        { retryAfter: async () => null, recordFailure: async () => {} } as any,
      ),
      // The user password check (PasswordVerificationService has its own
      // spec) defers to the same crypto mock.
      {
        verifyUserPassword: (user: { passwordHash: string }, pw: string) =>
          crypto.verifyPassword(user.passwordHash, pw),
        equalizeTiming: async () => {},
      } as any,
      { record: jest.fn().mockResolvedValue(undefined) } as any,
      {} as any,
      undefined,
      { enrichToken } as any,
      smsOtp as any,
    );
  });

  /** The payload of the access token, the first JWT signed. */
  const accessTokenPayload = () =>
    signJwt.mock.calls[0][0] as Record<string, unknown>;

  const useClient = (client: object) =>
    prisma.client.findUnique.mockResolvedValue(client as any);

  const secretOf = (client: { clientId: string; clientType: string }) =>
    client.clientType === 'PUBLIC'
      ? { client_id: client.clientId }
      : { client_id: client.clientId, client_secret: 'secret' };

  /** Prepares the mocks of each grant and returns its request body. */
  const grants: Record<
    string,
    (client: typeof boundClient) => Record<string, string>
  > = {
    password: (client) => ({
      grant_type: 'password',
      username: 'testuser',
      password: 'pw',
      ...secretOf(client),
    }),
    client_credentials: (client) => ({
      grant_type: 'client_credentials',
      ...secretOf(client),
    }),
    'client_credentials (service account)': (client) => {
      useClient({ ...client, serviceAccountUserId: dbUser.id });
      return { grant_type: 'client_credentials', ...secretOf(client) };
    },
    authorization_code: (client) => {
      prisma.authorizationCode.update.mockResolvedValue({
        id: 'code-1',
        code: 'the-code',
        clientId: client.id,
        userId: dbUser.id,
        redirectUri: 'https://app.example.com/callback',
        scope: 'openid',
        nonce: null,
        codeChallenge: null,
        codeChallengeMethod: null,
        amr: [],
        used: true,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
      } as any);
      return {
        grant_type: 'authorization_code',
        code: 'the-code',
        redirect_uri: 'https://app.example.com/callback',
        ...secretOf(client),
      };
    },
    refresh_token: (client) => {
      prisma.refreshToken.findUnique.mockResolvedValue(storedRefresh(client));
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      return {
        grant_type: 'refresh_token',
        refresh_token: 'raw-old',
        ...secretOf(client),
      };
    },
    device_code: (client) => {
      prisma.deviceCode.findUnique.mockResolvedValue({
        id: 'dc-1',
        deviceCode: 'dev-code',
        clientId: client.id,
        realmId: realm.id,
        scope: 'openid',
        userId: dbUser.id,
        approved: true,
        denied: false,
        interval: 5,
        lastPolledAt: null,
        expiresAt: new Date(Date.now() + 600_000),
      } as any);
      prisma.deviceCode.update.mockResolvedValue({} as any);
      prisma.deviceCode.delete.mockResolvedValue({} as any);
      return {
        grant_type: DEVICE_GRANT,
        device_code: 'dev-code',
        ...secretOf(client),
      };
    },
    mfa_otp: (client) => {
      mfaService.validateMfaChallengeWithAttemptCheck.mockResolvedValue({
        userId: dbUser.id,
        realmId: realm.id,
        clientId: client.clientId,
      });
      mfaService.verifySecondFactor.mockResolvedValue({
        verified: true,
        factor: 'otp',
      });
      return {
        grant_type: 'mfa_otp',
        mfa_token: 'mfa-token',
        otp: '123456',
        ...secretOf(client),
      };
    },
  };

  function storedRefresh(
    client: { clientId: string },
    cnfJkt: string | null = null,
  ) {
    return {
      id: 'rt-1',
      sessionId: 'session-1',
      tokenHash: 'refresh-token-hash',
      clientId: client.clientId,
      scope: 'openid',
      revoked: false,
      isOffline: false,
      cnfX5tS256: null,
      cnfJkt,
      expiresAt: new Date(Date.now() + 3600_000),
      session: {
        id: 'session-1',
        user: dbUser,
        satisfiedAcr: null,
        amr: [],
        createdAt: new Date(),
      },
    } as any;
  }

  describe.each(Object.keys(grants))('the %s grant', (grant) => {
    it('binds the access token to the proof key and answers token_type DPoP', async () => {
      useClient(boundClient);
      const body = grants[grant](boundClient);

      const res = await service.handleTokenRequest(
        realm,
        body,
        '127.0.0.1',
        'ua',
        proof(),
      );

      expect(accessTokenPayload()['cnf']).toEqual(CNF);
      expect(res.token_type).toBe('DPoP');
    });

    it('issues an unbound Bearer token without a proof', async () => {
      useClient(boundClient);
      const body = grants[grant](boundClient);

      const res = await service.handleTokenRequest(
        realm,
        body,
        '127.0.0.1',
        'ua',
        {},
      );

      expect(accessTokenPayload()).not.toHaveProperty('cnf');
      expect(res.token_type).toBe('Bearer');
    });

    it('is invalid_dpop_proof without a proof when the client requires DPoP (§5.2)', async () => {
      useClient(requiringClient);
      const body = grants[grant](requiringClient);

      await expectOAuthError(
        service.handleTokenRequest(realm, body, '127.0.0.1', 'ua', {}),
        'invalid_dpop_proof',
      );
      expect(signJwt).not.toHaveBeenCalled();
    });

    it('binds the token of a client that requires DPoP when it sends a proof', async () => {
      useClient(requiringClient);
      const body = grants[grant](requiringClient);

      await service.handleTokenRequest(realm, body, '127.0.0.1', 'ua', proof());

      expect(accessTokenPayload()['cnf']).toEqual(CNF);
    });
  });

  describe('refresh tokens (§5)', () => {
    /** The refresh token row written with a new session. */
    const newRefreshToken = () =>
      (prisma.session.create.mock.calls[0][0] as any).data.refreshTokens.create;

    it('binds a public client’s refresh token to the key', async () => {
      useClient(publicBoundClient);
      await service.handleTokenRequest(
        realm,
        grants.password(publicBoundClient),
        undefined,
        undefined,
        proof(),
      );
      expect(newRefreshToken().cnfJkt).toBe(JKT);
    });

    it('leaves a confidential client’s refresh token unbound', async () => {
      useClient(boundClient);
      await service.handleTokenRequest(
        realm,
        grants.password(boundClient),
        undefined,
        undefined,
        proof(),
      );
      expect(newRefreshToken()).not.toHaveProperty('cnfJkt');
    });

    const refresh = (client: typeof boundClient, cnfJkt: string | null) => {
      useClient(client);
      prisma.refreshToken.findUnique.mockResolvedValue(
        storedRefresh(client, cnfJkt),
      );
      prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      return {
        grant_type: 'refresh_token',
        refresh_token: 'raw-old',
        ...secretOf(client),
      };
    };

    it('refreshes a bound token with a proof of the same key, and keeps the binding', async () => {
      const body = refresh(publicBoundClient, JKT);
      const res = await service.handleTokenRequest(
        realm,
        body,
        undefined,
        undefined,
        proof(),
      );
      expect(res.token_type).toBe('DPoP');
      expect(accessTokenPayload()['cnf']).toEqual(CNF);
      expect(prisma.refreshToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ cnfJkt: JKT }),
      });
    });

    it('refuses a bound token proved with another key, without using it up', async () => {
      const body = refresh(publicBoundClient, JKT);
      await expectOAuthError(
        service.handleTokenRequest(
          realm,
          body,
          undefined,
          undefined,
          proof(OTHER_JKT),
        ),
        'invalid_grant',
      );
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
      expect(signJwt).not.toHaveBeenCalled();
    });

    it('refuses a bound token without a proof', async () => {
      const body = refresh(publicBoundClient, JKT);
      await expectOAuthError(
        service.handleTokenRequest(realm, body, undefined, undefined, {}),
        'invalid_grant',
      );
      expect(signJwt).not.toHaveBeenCalled();
    });

    it('binds a confidential client’s refreshed access token to the key of each refresh', async () => {
      const body = refresh(boundClient, null);
      await service.handleTokenRequest(
        realm,
        body,
        undefined,
        undefined,
        proof(OTHER_JKT),
      );
      expect(accessTokenPayload()['cnf']).toEqual({ jkt: OTHER_JKT });
    });
  });

  describe('authorization codes bound by dpop_jkt (§10)', () => {
    const redeem = (dpopJkt: string | null) => {
      useClient(boundClient);
      const body = grants.authorization_code(boundClient);
      const stored = {
        id: 'code-1',
        code: 'the-code',
        clientId: boundClient.id,
        userId: dbUser.id,
        redirectUri: 'https://app.example.com/callback',
        scope: 'openid',
        nonce: null,
        codeChallenge: null,
        codeChallengeMethod: null,
        amr: [],
        used: true,
        dpopJkt,
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
      };
      prisma.authorizationCode.update.mockResolvedValue(stored as any);
      return body;
    };

    it('is redeemed with a proof of the key', async () => {
      const body = redeem(JKT);
      const res = await service.handleTokenRequest(
        realm,
        body,
        undefined,
        undefined,
        proof(),
      );
      expect(res.token_type).toBe('DPoP');
    });

    it('is invalid_grant with a proof of another key', async () => {
      const body = redeem(JKT);
      await expectOAuthError(
        service.handleTokenRequest(
          realm,
          body,
          undefined,
          undefined,
          proof(OTHER_JKT),
        ),
        'invalid_grant',
      );
      expect(signJwt).not.toHaveBeenCalled();
    });

    it('is invalid_grant without a proof', async () => {
      const body = redeem(JKT);
      await expectOAuthError(
        service.handleTokenRequest(realm, body, undefined, undefined, {}),
        'invalid_grant',
      );
      expect(signJwt).not.toHaveBeenCalled();
    });
  });

  describe('mappers and plugins', () => {
    beforeEach(() => {
      useClient({ ...boundClient, serviceAccountUserId: dbUser.id });
      getScopeMappers.mockResolvedValue([{ id: 'mapper-1' }]);
    });

    const issue = () =>
      service.handleTokenRequest(
        realm,
        {
          grant_type: 'client_credentials',
          client_id: 'bound-client',
          client_secret: 'secret',
        },
        undefined,
        undefined,
        proof(),
      );

    it('cannot rebind the token through a mapper claim', async () => {
      executeMappers.mockReturnValue({ cnf: { jkt: OTHER_JKT } });
      await issue();
      expect(accessTokenPayload()['cnf']).toEqual(CNF);
    });

    it('cannot rebind or remove the binding in a plugin', async () => {
      enrichToken.mockImplementation(async (payload) => ({
        ...payload,
        cnf: { jkt: OTHER_JKT },
      }));
      await issue();
      expect(accessTokenPayload()['cnf']).toEqual(CNF);

      signJwt.mockClear();
      enrichToken.mockImplementation(async (payload) => {
        const { cnf: _cnf, ...rest } = payload as Record<string, unknown>;
        return rest;
      });
      await issue();
      expect(accessTokenPayload()['cnf']).toEqual(CNF);
    });
  });
});

describe('dpopBindingFor', () => {
  const p = { jkt: JKT, jti: 'j', iat: 0 };

  it('binds to the proof key, the refresh token too for a public client', () => {
    expect(
      dpopBindingFor(
        { clientType: 'PUBLIC', requireDpopBoundTokens: false },
        p,
      ),
    ).toEqual({ jkt: JKT, refreshToken: true });
    expect(
      dpopBindingFor(
        { clientType: 'CONFIDENTIAL', requireDpopBoundTokens: false },
        p,
      ),
    ).toEqual({ jkt: JKT, refreshToken: false });
  });

  it('is no binding without a proof, unless the client requires one', () => {
    expect(
      dpopBindingFor(
        { clientType: 'CONFIDENTIAL', requireDpopBoundTokens: false },
        null,
      ),
    ).toBeNull();
    expect(() =>
      dpopBindingFor(
        { clientType: 'CONFIDENTIAL', requireDpopBoundTokens: true },
        undefined,
      ),
    ).toThrow(OAuthTokenError);
  });
});
