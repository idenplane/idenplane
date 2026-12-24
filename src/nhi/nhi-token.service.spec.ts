import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { NhiTokenService } from './nhi-token.service.js';
import { ClientJwksService } from '../client-auth/client-jwks.service.js';
import { OAuthTokenError } from '../auth/oauth-token-error.js';

const REALM = {
  id: 'realm-1',
  name: 'acme',
  accessTokenLifespan: 300,
} as never;
const ISSUER = `${process.env['BASE_URL'] ?? 'http://localhost:3000'}/realms/acme`;
const KEY = 'a'.repeat(8) + 'b'.repeat(56);
const OTHER_KEY = 'a'.repeat(8) + 'c'.repeat(56);
const sha = (v: string) =>
  'sha256$' + createHash('sha256').update(v).digest('hex');

const identity = (over: Record<string, unknown> = {}) => ({
  id: 'nhi-1',
  name: 'billing-bot',
  enabled: true,
  lifecycleStatus: 'ACTIVE',
  permissionScopes: ['orders:read', 'orders:write'],
  ...over,
});

const credential = (over: Record<string, unknown> = {}) => ({
  id: 'cred-1',
  realmId: 'realm-1',
  nhiIdentityId: 'nhi-1',
  credentialType: 'API_KEY',
  keyHash: sha(KEY),
  enabled: true,
  revoked: false,
  expiresAt: null,
  certNotBefore: null,
  certNotAfter: null,
  supersededById: null,
  rotationGraceUntil: null,
  allowedIpRanges: [] as string[],
  jwtSigningAlgorithm: null,
  jwtIssuer: null,
  jwtSubject: null,
  jwtAudience: null,
  jwtMaxAssertionLifetime: null,
  jwks: null,
  jwksUri: null,
  createdAt: new Date(),
  nhiIdentity: identity(),
  ...over,
});

const KNOWN_RESOURCES = new Set([
  'https://api.example.com',
  'https://api.example.com/orders',
  'https://api.example.com/a',
  'https://api.example.com/b',
]);

describe('NhiTokenService', () => {
  let prisma: {
    nhiCredential: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    nhiCredentialPolicy: { findFirst: jest.Mock };
    client: { findMany: jest.Mock };
    nhiUsageStats: { upsert: jest.Mock };
  };
  let crypto: { verifySecret: jest.Mock };
  let jwk: { signJwt: jest.Mock };
  let lookups: { client: jest.Mock; tokenSigningKey: jest.Mock };
  let events: { recordLoginEvent: jest.Mock };
  let audit: { recordAudit: jest.Mock };
  let replay: { claimForNhiIdentity: jest.Mock };
  let metrics: { authTokenIssuedTotal: { inc: jest.Mock } };
  let service: NhiTokenService;

  /** The payload of the last token signed. */
  const signed = () =>
    jwk.signJwt.mock.calls.at(-1)![0] as Record<string, unknown>;
  const lifetime = () => jwk.signJwt.mock.calls.at(-1)![3] as number;

  beforeEach(() => {
    prisma = {
      nhiCredential: {
        findMany: jest.fn().mockResolvedValue([credential()]),
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({ id: 'cred-1' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      nhiCredentialPolicy: { findFirst: jest.fn().mockResolvedValue(null) },
      // The realm's resource servers (RFC 8707).
      client: {
        findMany: jest.fn(async ({ where }: any) =>
          (where.resourceIdentifier.in as string[])
            .filter((r) => KNOWN_RESOURCES.has(r))
            .map((resourceIdentifier) => ({ resourceIdentifier })),
        ),
      },
      nhiUsageStats: { upsert: jest.fn().mockResolvedValue({ id: 'u' }) },
    };
    crypto = {
      verifySecret: jest.fn(async (stored: string, presented: string) =>
        stored === sha(presented)
          ? { valid: true }
          : stored === `$argon2id$${presented}`
            ? { valid: true, rehash: sha(presented) }
            : { valid: false },
      ),
    };
    jwk = { signJwt: jest.fn().mockResolvedValue('signed.jwt') };
    lookups = {
      client: jest.fn().mockResolvedValue(null),
      tokenSigningKey: jest
        .fn()
        .mockResolvedValue({ privateKey: 'pk', kid: 'kid-1' }),
    };
    events = { recordLoginEvent: jest.fn().mockResolvedValue(undefined) };
    audit = { recordAudit: jest.fn().mockResolvedValue(undefined) };
    replay = { claimForNhiIdentity: jest.fn().mockResolvedValue(true) };
    metrics = { authTokenIssuedTotal: { inc: jest.fn() } };
    service = new NhiTokenService(
      prisma as never,
      crypto as never,
      jwk as never,
      lookups as never,
      { isAvailable: () => false } as never,
      events as never,
      metrics as never,
      audit as never,
      new ClientJwksService(),
      replay as never,
    );
  });

  const denied = () => audit.recordAudit.mock.calls.at(-1)![0];

  const rejects = async (promise: Promise<unknown>) => {
    const err = await promise.then(
      () => {
        throw new Error('expected a refusal');
      },
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(OAuthTokenError);
    return err as OAuthTokenError;
  };

  const expectScopeDenial = async (request: Promise<unknown>) => {
    const error = await rejects(request);
    expect(error).toMatchObject({ code: 'invalid_scope', httpStatus: 400 });
    expect(denied()).toMatchObject({
      action: 'ACCESS_DENIED',
      errorCode: 'invalid_scope',
    });
    expect(events.recordLoginEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'CLIENT_LOGIN_ERROR',
        error: 'invalid_scope',
      }),
    );
    expect(jwk.signJwt).not.toHaveBeenCalled();
    expect(metrics.authTokenIssuedTotal.inc).not.toHaveBeenCalled();
  };

  describe('API_KEY', () => {
    const exchange = (body: Record<string, string> = {}, ip?: string) =>
      service.apiKeyGrant(REALM, { api_key: KEY, ...body }, ip);

    it('issues a token for the identity, with the credential it used', async () => {
      const res = await exchange();
      expect(res).toEqual({
        access_token: 'signed.jwt',
        token_type: 'Bearer',
        expires_in: 300,
        scope: 'orders:read orders:write',
      });
      expect(signed()).toEqual({
        iss: ISSUER,
        sub: 'nhi:nhi-1',
        aud: 'nhi:nhi-1',
        azp: 'nhi:nhi-1',
        client_id: 'nhi:nhi-1',
        typ: 'Bearer',
        scope: 'orders:read orders:write',
        nhi_cid: 'cred-1',
      });
      expect(prisma.nhiCredential.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            realmId: 'realm-1',
            credentialType: 'API_KEY',
            keyPrefix: 'aaaaaaaa',
            keyHash: { not: null },
          },
        }),
      );
    });

    it('records the use, the audit entry and the event', async () => {
      await exchange({}, '203.0.113.7');
      expect(prisma.nhiCredential.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'cred-1', realmId: 'realm-1' },
          data: {
            lastUsedAt: expect.any(Date),
            requestCount: { increment: 1 },
          },
        }),
      );
      expect(audit.recordAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'ACCESS_GRANTED',
          nhiIdentityId: 'nhi-1',
          credentialId: 'cred-1',
          ipAddress: '203.0.113.7',
        }),
      );
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'CLIENT_LOGIN',
          clientId: 'nhi:nhi-1',
          details: expect.objectContaining({
            grant_type: 'urn:idenplane:params:oauth:grant-type:api-key',
            credential_type: 'API_KEY',
            nhi_identity_id: 'nhi-1',
          }),
        }),
      );
      expect(prisma.nhiUsageStats.upsert).toHaveBeenCalled();
    });

    it('answers null for a key that is no NHI key, so the service-account path decides', async () => {
      await expect(
        service.apiKeyGrant(REALM, { api_key: OTHER_KEY }),
      ).resolves.toBeNull();
      prisma.nhiCredential.findMany.mockResolvedValue([]);
      await expect(exchange()).resolves.toBeNull();
      await expect(
        service.apiKeyGrant(REALM, { api_key: 'short' }),
      ).resolves.toBeNull();
      expect(jwk.signJwt).not.toHaveBeenCalled();
    });

    it('replaces a pre-0.25.0 Argon2 hash with the fast one on first use', async () => {
      prisma.nhiCredential.findMany.mockResolvedValue([
        credential({ keyHash: `$argon2id$${KEY}` }),
      ]);
      await exchange();
      expect(prisma.nhiCredential.updateMany).toHaveBeenCalledWith({
        where: { id: 'cred-1', keyHash: `$argon2id$${KEY}` },
        data: { keyHash: sha(KEY) },
      });
    });

    it.each([
      ['revoked', { revoked: true }, 'credential_revoked'],
      ['disabled', { enabled: false }, 'credential_disabled'],
      [
        'expired',
        { expiresAt: new Date(Date.now() - 1000) },
        'credential_expired',
      ],
      [
        'of a suspended identity',
        { nhiIdentity: identity({ lifecycleStatus: 'SUSPENDED' }) },
        'identity_inactive',
      ],
      [
        'of a disabled identity',
        { nhiIdentity: identity({ enabled: false }) },
        'identity_inactive',
      ],
    ])('refuses a key that is %s', async (_n, over, reason) => {
      prisma.nhiCredential.findMany.mockResolvedValue([credential(over)]);
      const err = await rejects(exchange());
      expect(err.code).toBe('invalid_grant');
      expect(err.description).toBe('Invalid or expired API key');
      expect(denied()).toMatchObject({
        action: 'ACCESS_DENIED',
        success: false,
        errorCode: reason,
        credentialId: 'cred-1',
      });
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'CLIENT_LOGIN_ERROR', error: reason }),
      );
      expect(jwk.signJwt).not.toHaveBeenCalled();
    });

    it('narrows the scope on request and refuses to widen it', async () => {
      await expect(exchange({ scope: 'orders:read' })).resolves.toMatchObject({
        scope: 'orders:read',
      });
      const err = await rejects(exchange({ scope: 'orders:read admin' }));
      expect(err.code).toBe('invalid_scope');
      expect(denied().errorCode).toBe('invalid_scope');
    });

    it('puts the requested resource servers in aud (RFC 8707), so they may introspect the token', async () => {
      await exchange({ resource: 'https://api.example.com/orders' });
      expect(signed()).toMatchObject({
        aud: 'https://api.example.com/orders',
        azp: 'nhi:nhi-1',
        client_id: 'nhi:nhi-1',
      });
      await exchange({
        resource: 'https://api.example.com/a https://api.example.com/b',
      });
      expect(signed().aud).toEqual([
        'https://api.example.com/a',
        'https://api.example.com/b',
      ]);
    });

    it('refuses a resource that is no resource server of the realm, before counting a use', async () => {
      prisma.nhiCredentialPolicy.findFirst.mockResolvedValue({
        maxCredentialAgeDays: 0,
        rateLimitPerMinute: 1,
      });
      const err = await rejects(
        exchange({ resource: 'https://elsewhere.example.com' }),
      );
      expect(err.code).toBe('invalid_target');
      expect(denied().errorCode).toBe('invalid_target');
      expect(jwk.signJwt).not.toHaveBeenCalled();
      await expect(exchange()).resolves.toBeTruthy();
    });

    it('issues no scope for an identity without permission scopes', async () => {
      prisma.nhiCredential.findMany.mockResolvedValue([
        credential({ nhiIdentity: identity({ permissionScopes: [] }) }),
      ]);
      const res = await exchange();
      expect(res).not.toHaveProperty('scope');
      expect(signed()).not.toHaveProperty('scope');
    });

    it('refuses a resource for a key whose identity has no permissions', async () => {
      prisma.nhiCredential.findMany.mockResolvedValue([
        credential({ nhiIdentity: identity({ permissionScopes: [] }) }),
      ]);
      await expectScopeDenial(
        exchange({ resource: 'https://api.example.com' }),
      );
    });

    it('refuses an unscoped token when the identity subject is a resource URI', async () => {
      prisma.client.findMany.mockResolvedValue([
        { resourceIdentifier: 'nhi:nhi-1' },
      ]);
      await expectScopeDenial(exchange({ scope: '' }));
    });

    it('never outlives the credential', async () => {
      prisma.nhiCredential.findMany.mockResolvedValue([
        credential({ expiresAt: new Date(Date.now() + 60_000) }),
      ]);
      const res = await exchange();
      expect(res.expires_in).toBeLessThanOrEqual(60);
      expect(res.expires_in).toBeGreaterThan(55);
      expect(lifetime()).toBe(res.expires_in);
    });

    describe('the credential allowedIpRanges', () => {
      beforeEach(() => {
        prisma.nhiCredential.findMany.mockResolvedValue([
          credential({ allowedIpRanges: ['203.0.113.0/24', '2001:db8::/32'] }),
        ]);
      });

      it('allows an address inside them', async () => {
        await expect(exchange({}, '203.0.113.9')).resolves.toBeTruthy();
        await expect(exchange({}, '::ffff:203.0.113.9')).resolves.toBeTruthy();
        await expect(exchange({}, '2001:db8::5')).resolves.toBeTruthy();
      });

      it('refuses any other address, and a request with none', async () => {
        for (const ip of ['198.51.100.1', undefined]) {
          const err = await rejects(exchange({}, ip));
          expect(err.code).toBe('invalid_grant');
          expect(denied().errorCode).toBe('ip_not_allowed');
        }
      });
    });

    describe('the credential policy', () => {
      const policy = (over: Record<string, unknown>) =>
        prisma.nhiCredentialPolicy.findFirst.mockResolvedValue({
          id: 'p-1',
          maxCredentialAgeDays: 0,
          requireCertificate: false,
          requireIpRestriction: false,
          rateLimitPerMinute: null,
          maxRequestsPerDay: null,
          maxRequestsPerMonth: null,
          ...over,
        });

      it("is the realm's highest-priority enabled policy for the credential type", async () => {
        await exchange();
        expect(prisma.nhiCredentialPolicy.findFirst).toHaveBeenCalledWith({
          where: {
            realmId: 'realm-1',
            enabled: true,
            credentialType: 'API_KEY',
          },
          orderBy: { priority: 'asc' },
        });
      });

      it('requireCertificate refuses a non-certificate credential', async () => {
        policy({ requireCertificate: true });
        const err = await rejects(exchange());
        expect(err.code).toBe('invalid_grant');
        expect(denied().errorCode).toBe('certificate_required');
      });

      it('maxCredentialAgeDays refuses an older credential', async () => {
        policy({ maxCredentialAgeDays: 30 });
        prisma.nhiCredential.findMany.mockResolvedValue([
          credential({ createdAt: new Date(Date.now() - 31 * 86_400_000) }),
        ]);
        await rejects(exchange());
        expect(denied().errorCode).toBe('credential_too_old');

        prisma.nhiCredential.findMany.mockResolvedValue([
          credential({ createdAt: new Date(Date.now() - 29 * 86_400_000) }),
        ]);
        await expect(exchange()).resolves.toBeTruthy();
      });

      it('requireIpRestriction with no ranges allows nothing', async () => {
        policy({ requireIpRestriction: true });
        await rejects(exchange({}, '203.0.113.9'));
        expect(denied().errorCode).toBe('ip_not_allowed');

        prisma.nhiCredential.findMany.mockResolvedValue([
          credential({ allowedIpRanges: ['203.0.113.9'] }),
        ]);
        await expect(exchange({}, '203.0.113.9')).resolves.toBeTruthy();
      });

      it('rateLimitPerMinute is 429 with Retry-After once used up', async () => {
        policy({ rateLimitPerMinute: 2 });
        await exchange();
        await exchange();
        const err = await rejects(exchange());
        expect(err.getStatus()).toBe(429);
        expect(err.code).toBe('invalid_grant');
        expect(err.retryAfterSeconds).toBeGreaterThan(0);
        expect(err.headers).toMatchObject({
          'X-RateLimit-Limit': '2',
          'X-RateLimit-Remaining': '0',
        });
        expect(denied().errorCode).toBe('rate_limited');
      });

      it('counts per identity, across its credentials', async () => {
        policy({ maxRequestsPerDay: 1 });
        await exchange();
        prisma.nhiCredential.findMany.mockResolvedValue([
          credential({ id: 'cred-2' }),
        ]);
        const err = await rejects(exchange());
        expect(err.getStatus()).toBe(429);
        expect(err.headers).toMatchObject({ 'X-RateLimit-Reset': 'daily' });
        expect(denied().errorCode).toBe('daily_quota_exceeded');
      });

      it('maxRequestsPerMonth', async () => {
        policy({ maxRequestsPerMonth: 1 });
        await exchange();
        await rejects(exchange());
        expect(denied().errorCode).toBe('monthly_quota_exceeded');
      });

      it('a refused scope does not count against the limits', async () => {
        policy({ rateLimitPerMinute: 1 });
        await rejects(exchange({ scope: 'admin' }));
        await expect(exchange()).resolves.toBeTruthy();
      });
    });
  });

  describe('JWT', () => {
    let privateKey: CryptoKey;
    let publicJwk: JWK;
    let otherKey: CryptoKey;

    beforeAll(async () => {
      const pair = await generateKeyPair('ES256', { extractable: true });
      privateKey = pair.privateKey;
      publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1' };
      otherKey = (await generateKeyPair('ES256')).privateKey;
    });

    const jwtCredential = (over: Record<string, unknown> = {}) =>
      credential({
        credentialType: 'JWT',
        keyHash: null,
        jwks: { keys: [publicJwk] },
        ...over,
      });

    let jtiCounter = 0;
    const assertion = (
      claims: Record<string, unknown> = {},
      key: CryptoKey = privateKey,
    ) =>
      new SignJWT({
        iss: 'nhi-1',
        sub: 'nhi-1',
        aud: `${ISSUER}/protocol/openid-connect/token`,
        jti: `jti-${++jtiCounter}`,
        exp: Math.floor(Date.now() / 1000) + 120,
        ...claims,
      })
        .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
        .sign(key);

    const exchange = async (
      claims: Record<string, unknown> = {},
      key?: CryptoKey,
      body: Record<string, string> = {},
    ) =>
      service.jwtBearerGrant(
        REALM,
        { assertion: await assertion(claims, key), ...body },
        '203.0.113.7',
      );

    beforeEach(() => {
      prisma.nhiCredential.findMany.mockResolvedValue([jwtCredential()]);
    });

    it('issues a token for a JWT signed with a key of the credential', async () => {
      const res = await exchange();
      expect(res.access_token).toBe('signed.jwt');
      expect(signed()).toMatchObject({
        sub: 'nhi:nhi-1',
        client_id: 'nhi:nhi-1',
        nhi_cid: 'cred-1',
      });
      expect(prisma.nhiCredential.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            realmId: 'realm-1',
            credentialType: 'JWT',
            OR: [
              { nhiIdentityId: 'nhi-1', jwtSubject: null },
              { jwtSubject: 'nhi-1' },
            ],
          },
        }),
      );
      expect(replay.claimForNhiIdentity).toHaveBeenCalledWith(
        'nhi-1',
        expect.stringMatching(/^jti-/),
        expect.any(Date),
      );
      expect(audit.recordAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ACCESS_GRANTED' }),
      );
    });

    it('accepts the realm issuer as the audience too', async () => {
      await expect(exchange({ aud: ISSUER })).resolves.toBeTruthy();
    });

    it('requires a scope only for a named resource, before spending the assertion', async () => {
      prisma.nhiCredential.findMany.mockResolvedValue([
        jwtCredential({ nhiIdentity: identity({ permissionScopes: [] }) }),
      ]);
      await expectScopeDenial(
        exchange({}, undefined, { resource: 'https://api.example.com' }),
      );
      expect(replay.claimForNhiIdentity).not.toHaveBeenCalled();

      const result = await exchange();
      expect(result).not.toHaveProperty('scope');
      expect(signed()).not.toHaveProperty('scope');
    });

    it('grants a resource with a held scope', async () => {
      const resource = 'https://api.example.com';
      const result = await exchange({}, undefined, {
        resource,
        scope: 'orders:read',
      });
      expect(result.scope).toBe('orders:read');
      expect(signed()).toMatchObject({ aud: resource, scope: 'orders:read' });
    });

    it('requires the assertion', async () => {
      const err = await rejects(service.jwtBearerGrant(REALM, {}));
      expect(err.code).toBe('invalid_request');
    });

    it('refuses a replayed jti', async () => {
      replay.claimForNhiIdentity.mockResolvedValue(false);
      const err = await rejects(exchange());
      expect(err.code).toBe('invalid_grant');
      expect(denied().errorCode).toBe('assertion_replayed');
      expect(jwk.signJwt).not.toHaveBeenCalled();
    });

    it.each([
      [
        'a key the credential does not hold',
        {},
        true,
        'assertion_bad_signature',
      ],
      [
        'another issuer',
        { iss: 'someone-else' },
        false,
        'assertion_issuer_mismatch',
      ],
      [
        'another audience',
        { aud: 'https://api.example.com' },
        false,
        'assertion_audience_mismatch',
      ],
      ['no jti', { jti: undefined }, false, 'assertion_missing_jti'],
      [
        'an exp too far ahead',
        { exp: Math.floor(Date.now() / 1000) + 3600 },
        false,
        'assertion_exp_too_far',
      ],
      [
        'an expired exp',
        { exp: Math.floor(Date.now() / 1000) - 600 },
        false,
        'assertion_expired',
      ],
    ])(
      'refuses an assertion with %s',
      async (_n, claims, otherSigner, reason) => {
        const err = await rejects(
          exchange(claims, otherSigner ? otherKey : undefined),
        );
        expect(err.code).toBe('invalid_grant');
        expect(err.description).toBe('The assertion was rejected');
        expect(denied()).toMatchObject({
          action: 'ACCESS_DENIED',
          errorCode: reason,
        });
        expect(replay.claimForNhiIdentity).not.toHaveBeenCalled();
      },
    );

    it('refuses a subject with no JWT credential, without an audit entry', async () => {
      prisma.nhiCredential.findMany.mockResolvedValue([]);
      const err = await rejects(exchange({ sub: 'nobody', iss: 'nobody' }));
      expect(err.code).toBe('invalid_grant');
      expect(audit.recordAudit).not.toHaveBeenCalled();
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'CLIENT_LOGIN_ERROR',
          error: 'unknown_subject',
        }),
      );
    });

    it("uses the credential's jwtIssuer and jwtAudience", async () => {
      prisma.nhiCredential.findMany.mockResolvedValue([
        jwtCredential({
          jwtIssuer: 'https://workload.example.com',
          jwtAudience: 'idenplane-acme',
        }),
      ]);
      await expect(
        exchange({
          iss: 'https://workload.example.com',
          aud: 'idenplane-acme',
        }),
      ).resolves.toBeTruthy();
      await rejects(exchange({ aud: 'idenplane-acme' }));
      expect(denied().errorCode).toBe('assertion_issuer_mismatch');
      await rejects(exchange({ iss: 'https://workload.example.com' }));
      expect(denied().errorCode).toBe('assertion_audience_mismatch');
    });

    describe('workload tokens issued elsewhere (Kubernetes service account tokens)', () => {
      const K8S_ISSUER = 'https://oidc.k8s.example.com';
      const K8S_SUB = 'system:serviceaccount:payments:billing';
      const now = () => Math.floor(Date.now() / 1000);
      const k8s = (claims: Record<string, unknown> = {}) =>
        exchange({ iss: K8S_ISSUER, sub: K8S_SUB, ...claims });

      beforeEach(() => {
        prisma.nhiCredential.findMany.mockResolvedValue([
          jwtCredential({
            jwtIssuer: K8S_ISSUER,
            jwtSubject: K8S_SUB,
            jwtMaxAssertionLifetime: 3600,
          }),
        ]);
      });

      it('looks the credential up by its jwtSubject and issues the token to its identity', async () => {
        await expect(k8s({ exp: now() + 3500 })).resolves.toBeTruthy();
        expect(prisma.nhiCredential.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              OR: [
                { nhiIdentityId: K8S_SUB, jwtSubject: null },
                { jwtSubject: K8S_SUB },
              ],
            }),
          }),
        );
        expect(signed()).toMatchObject({ sub: 'nhi:nhi-1', nhi_cid: 'cred-1' });
      });

      it('refuses the identity id as the sub of a credential with a jwtSubject', async () => {
        await rejects(k8s({ sub: 'nhi-1' }));
        expect(denied().errorCode).toBe('assertion_subject_mismatch');
      });

      it('accepts an exp up to jwtMaxAssertionLifetime ahead, not further', async () => {
        await expect(k8s({ exp: now() + 3600 })).resolves.toBeTruthy();
        await rejects(k8s({ exp: now() + 3600 + 120 }));
        expect(denied().errorCode).toBe('assertion_exp_too_far');
      });

      it('remembers the jti for the whole lifetime of the assertion, so it is used once', async () => {
        const exp = now() + 3000;
        await k8s({ exp });
        const until = replay.claimForNhiIdentity.mock.calls.at(-1)![2] as Date;
        // Until exp plus the clock skew, not five minutes.
        expect(until.getTime()).toBe((exp + 60) * 1000);

        replay.claimForNhiIdentity.mockResolvedValue(false);
        await rejects(k8s({ exp }));
        expect(denied().errorCode).toBe('assertion_replayed');
      });

      it('still refuses an assertion without a jti', async () => {
        await rejects(k8s({ jti: undefined }));
        expect(denied().errorCode).toBe('assertion_missing_jti');
      });
    });

    it('holds the assertion to jwtSigningAlgorithm', async () => {
      prisma.nhiCredential.findMany.mockResolvedValue([
        jwtCredential({ jwtSigningAlgorithm: 'RS256' }),
      ]);
      await rejects(exchange());
      expect(denied().errorCode).toBe('assertion_algorithm_not_allowed');
    });

    it('refuses a credential without keys', async () => {
      prisma.nhiCredential.findMany.mockResolvedValue([
        jwtCredential({ jwks: null }),
      ]);
      await rejects(exchange());
      expect(denied().errorCode).toBe('assertion_no_keys');
    });

    it('prefers a live credential, and says why when only a revoked one verifies', async () => {
      prisma.nhiCredential.findMany.mockResolvedValue([
        jwtCredential({ id: 'old', revoked: true }),
        jwtCredential({ id: 'new' }),
      ]);
      await exchange();
      expect(signed().nhi_cid).toBe('new');

      prisma.nhiCredential.findMany.mockResolvedValue([
        jwtCredential({ id: 'old', revoked: true }),
      ]);
      await rejects(exchange());
      expect(denied()).toMatchObject({
        errorCode: 'credential_revoked',
        credentialId: 'old',
      });
    });

    it('runs the policy and scope checks like the other types', async () => {
      prisma.nhiCredentialPolicy.findFirst.mockResolvedValue({
        requireCertificate: true,
      });
      await rejects(exchange());
      expect(prisma.nhiCredentialPolicy.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ credentialType: 'JWT' }),
        }),
      );
      expect(denied().errorCode).toBe('certificate_required');
      // A refused request does not use up the jti.
      expect(replay.claimForNhiIdentity).not.toHaveBeenCalled();
    });
  });

  describe('OAUTH (client_credentials)', () => {
    const SECRET = 'd'.repeat(64);
    const nhiClient = (over: Record<string, unknown> = {}) => ({
      id: 'client-row',
      clientId: 'nhi-worker',
      enabled: true,
      nhiIdentityId: 'nhi-1',
      tokenEndpointAuthMethod: 'client_secret_basic',
      ...over,
    });
    const basic = (id: string, secret: string) =>
      'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64');

    beforeEach(() => {
      lookups.client.mockResolvedValue(nhiClient());
      prisma.nhiCredential.findMany.mockResolvedValue([
        credential({ credentialType: 'OAUTH', keyHash: sha(SECRET) }),
      ]);
    });

    const grant = (
      body: Record<string, string> = {},
      authorization: string | null = basic('nhi-worker', SECRET),
    ) =>
      service.clientCredentialsGrant(
        REALM,
        { grant_type: 'client_credentials', ...body },
        '203.0.113.7',
        authorization ?? undefined,
      );

    it('issues a token to the client for a secret of an OAUTH credential', async () => {
      const res = await grant();
      expect(res).toMatchObject({
        access_token: 'signed.jwt',
        expires_in: 300,
      });
      expect(signed()).toMatchObject({
        sub: 'nhi:nhi-1',
        aud: 'nhi-worker',
        azp: 'nhi-worker',
        client_id: 'nhi-worker',
        nhi_cid: 'cred-1',
      });
      expect(prisma.nhiCredential.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            credentialType: 'OAUTH',
            nhiIdentityId: 'nhi-1',
            keyPrefix: 'dddddddd',
          }),
        }),
      );
    });

    it('excludes openid from configured and requested client credentials scopes', async () => {
      prisma.nhiCredential.findMany.mockResolvedValue([
        credential({
          credentialType: 'OAUTH',
          keyHash: sha(SECRET),
          nhiIdentity: identity({
            permissionScopes: ['openid', 'orders:read'],
          }),
        }),
      ]);

      const all = await grant();
      expect(all?.scope).toBe('orders:read');
      expect(signed().scope).toBe(all?.scope);

      const narrowed = await grant({ scope: 'openid' });
      expect(narrowed).not.toHaveProperty('scope');
      expect(signed()).not.toHaveProperty('scope');
    });

    it('accepts client_secret_post for a client registered with it', async () => {
      lookups.client.mockResolvedValue(
        nhiClient({ tokenEndpointAuthMethod: 'client_secret_post' }),
      );
      await expect(
        grant({ client_id: 'nhi-worker', client_secret: SECRET }, null),
      ).resolves.toBeTruthy();
    });

    it.each([
      ['an unknown client', null],
      ['a client without an identity', nhiClient({ nhiIdentityId: null })],
      [
        'an NHI client with a certificate method',
        nhiClient({ tokenEndpointAuthMethod: 'self_signed_tls_client_auth' }),
      ],
    ])('answers null for %s', async (_n, client) => {
      lookups.client.mockResolvedValue(client);
      await expect(grant()).resolves.toBeNull();
      expect(prisma.nhiCredential.findMany).not.toHaveBeenCalled();
    });

    it('answers null without a client_id', async () => {
      await expect(grant({}, null)).resolves.toBeNull();
    });

    it('is invalid_client (401) for a wrong secret', async () => {
      const err = await rejects(grant({}, basic('nhi-worker', 'e'.repeat(64))));
      expect(err.code).toBe('invalid_client');
      expect(err.getStatus()).toBe(401);
      expect(denied()).toMatchObject({
        action: 'ACCESS_DENIED',
        errorCode: 'invalid_secret',
        nhiIdentityId: 'nhi-1',
      });
    });

    it('is invalid_client for the method the client did not register', async () => {
      const err = await rejects(
        grant({ client_id: 'nhi-worker', client_secret: SECRET }, null),
      );
      expect(err.code).toBe('invalid_client');
      expect(prisma.nhiCredential.findMany).not.toHaveBeenCalled();
    });

    it('is invalid_client for a disabled client', async () => {
      lookups.client.mockResolvedValue(nhiClient({ enabled: false }));
      const err = await rejects(grant());
      expect(err.code).toBe('invalid_client');
    });

    it('is invalid_request for Basic together with client_secret', async () => {
      const err = await rejects(grant({ client_secret: SECRET }));
      expect(err.code).toBe('invalid_request');
    });

    it('is invalid_client (401) for a revoked credential', async () => {
      prisma.nhiCredential.findMany.mockResolvedValue([
        credential({
          credentialType: 'OAUTH',
          keyHash: sha(SECRET),
          revoked: true,
        }),
      ]);
      const err = await rejects(grant());
      expect(err.code).toBe('invalid_client');
      expect(err.getStatus()).toBe(401);
      expect(denied().errorCode).toBe('credential_revoked');
    });

    it('is unauthorized_client for a policy refusal', async () => {
      prisma.nhiCredentialPolicy.findFirst.mockResolvedValue({
        requireCertificate: true,
      });
      const err = await rejects(grant());
      expect(err.code).toBe('unauthorized_client');
      expect(denied().errorCode).toBe('certificate_required');
    });

    it.each([{ permissionScopes: [] }, { permissionScopes: ['openid'] }])(
      'requires a permission for a named resource ($permissionScopes)',
      async ({ permissionScopes }) => {
        prisma.nhiCredential.findMany.mockResolvedValue([
          credential({
            credentialType: 'OAUTH',
            keyHash: sha(SECRET),
            nhiIdentity: identity({ permissionScopes }),
          }),
        ]);
        await expectScopeDenial(grant({ resource: 'https://api.example.com' }));

        const result = await grant();
        expect(result).not.toHaveProperty('scope');
        expect(signed()).not.toHaveProperty('scope');
        expect(signed().aud).toBe('nhi-worker');
      },
    );

    it.each([undefined, 'orders:read'])(
      'issues the granted permissions for the resource (requested: %s)',
      async (scope) => {
        const resource = 'https://api.example.com';
        const result = await grant({ resource, ...(scope ? { scope } : {}) });
        expect(result?.scope).toBe(scope ?? 'orders:read orders:write');
        expect(signed()).toMatchObject({
          aud: resource,
          azp: 'nhi-worker',
          scope: result?.scope,
        });
      },
    );
  });

  describe('certificate credentials (certificateGrant)', () => {
    const nhiClient = { clientId: 'nhi-device', nhiIdentityId: 'nhi-1' };
    const certCredential = (over: Record<string, unknown> = {}) =>
      credential({
        id: 'cert-1',
        credentialType: 'CERTIFICATE',
        keyHash: null,
        ...over,
      });
    const policy = (over: Record<string, unknown>) =>
      prisma.nhiCredentialPolicy.findFirst.mockResolvedValue({
        maxCredentialAgeDays: 0,
        requireCertificate: false,
        requireIpRestriction: false,
        rateLimitPerMinute: null,
        maxRequestsPerDay: null,
        maxRequestsPerMonth: null,
        ...over,
      });
    const grant = (
      body: Record<string, string> = {},
      ip: string | undefined = '203.0.113.7',
      credentialId: unknown = 'cert-1',
    ) =>
      service.certificateGrant(
        REALM,
        nhiClient as never,
        credentialId,
        { grant_type: 'client_credentials', ...body },
        ip,
      );

    beforeEach(() => {
      prisma.nhiCredential.findFirst.mockResolvedValue(certCredential());
    });

    it("grants the identity's permissionScopes and records the grant only once it is signed", async () => {
      const decision = await grant();
      expect(decision).toMatchObject({
        scopes: ['orders:read', 'orders:write'],
        resources: [],
      });
      expect(prisma.nhiCredential.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'cert-1', realmId: 'realm-1', nhiIdentityId: 'nhi-1' },
        }),
      );
      expect(prisma.nhiCredentialPolicy.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ credentialType: 'CERTIFICATE' }),
        }),
      );
      expect(audit.recordAudit).not.toHaveBeenCalled();
      expect(prisma.nhiCredential.update).not.toHaveBeenCalled();

      decision.granted();
      expect(prisma.nhiCredential.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'cert-1', realmId: 'realm-1' },
          data: {
            lastUsedAt: expect.any(Date),
            requestCount: { increment: 1 },
          },
        }),
      );
      expect(audit.recordAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'ACCESS_GRANTED',
          credentialId: 'cert-1',
          ipAddress: '203.0.113.7',
          details: expect.objectContaining({
            grant_type: 'client_credentials',
            credential_type: 'CERTIFICATE',
            client_id: 'nhi-device',
          }),
        }),
      );
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'CLIENT_LOGIN',
          clientId: 'nhi-device',
          details: expect.objectContaining({ nhi_identity_id: 'nhi-1' }),
        }),
      );
      expect(prisma.nhiUsageStats.upsert).toHaveBeenCalled();
      // AuthService signs the token.
      expect(jwk.signJwt).not.toHaveBeenCalled();
    });

    it('leaves openid out of certificate grants even if configured', async () => {
      prisma.nhiCredential.findFirst.mockResolvedValue(
        certCredential({
          nhiIdentity: identity({ permissionScopes: ['orders:read openid'] }),
        }),
      );

      expect((await grant()).scopes).toEqual(['orders:read']);
    });

    it.each([{ permissionScopes: [] }, { permissionScopes: ['openid'] }])(
      'requires a permission for a named resource ($permissionScopes)',
      async ({ permissionScopes }) => {
        prisma.nhiCredential.findFirst.mockResolvedValue(
          certCredential({ nhiIdentity: identity({ permissionScopes }) }),
        );
        await expectScopeDenial(grant({ resource: 'https://api.example.com' }));
        expect(denied().credentialId).toBe('cert-1');

        await expect(grant()).resolves.toMatchObject({
          scopes: [],
          resources: [],
        });
      },
    );

    it('narrows the scope on request, refuses to widen it, and resolves resources', async () => {
      const resource = 'https://api.example.com';
      await expect(
        grant({ resource, scope: 'orders:read' }),
      ).resolves.toMatchObject({
        scopes: ['orders:read'],
        resources: [resource],
      });
      const err = await rejects(grant({ scope: 'openid' }));
      expect(err.code).toBe('invalid_scope');
      expect(denied()).toMatchObject({
        action: 'ACCESS_DENIED',
        errorCode: 'invalid_scope',
        credentialId: 'cert-1',
      });
      await expect(grant({ resource })).resolves.toMatchObject({
        scopes: ['orders:read', 'orders:write'],
        resources: [resource],
      });
    });

    it("enforces the credential's allowedIpRanges", async () => {
      prisma.nhiCredential.findFirst.mockResolvedValue(
        certCredential({ allowedIpRanges: ['203.0.113.0/24'] }),
      );
      await expect(grant({}, '203.0.113.9')).resolves.toBeTruthy();
      const err = await rejects(grant({}, '198.51.100.1'));
      expect(err.code).toBe('unauthorized_client');
      expect(denied().errorCode).toBe('ip_not_allowed');
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'CLIENT_LOGIN_ERROR',
          error: 'ip_not_allowed',
          clientId: 'nhi-device',
        }),
      );
    });

    it('enforces requireIpRestriction and maxCredentialAgeDays', async () => {
      policy({ requireIpRestriction: true });
      await rejects(grant());
      expect(denied().errorCode).toBe('ip_not_allowed');

      policy({ maxCredentialAgeDays: 30 });
      prisma.nhiCredential.findFirst.mockResolvedValue(
        certCredential({ createdAt: new Date(Date.now() - 31 * 86_400_000) }),
      );
      await rejects(grant());
      expect(denied().errorCode).toBe('credential_too_old');
    });

    it('enforces the rate limit (429)', async () => {
      policy({ rateLimitPerMinute: 1 });
      await grant();
      const err = await rejects(grant());
      expect(err.getStatus()).toBe(429);
      expect(denied().errorCode).toBe('rate_limited');
    });

    it('requireCertificate is met by a certificate credential', async () => {
      policy({ requireCertificate: true });
      await expect(grant()).resolves.toBeTruthy();
    });

    it('is invalid_client (401) when the credential no longer authenticates', async () => {
      prisma.nhiCredential.findFirst.mockResolvedValue(
        certCredential({
          nhiIdentity: identity({ lifecycleStatus: 'SUSPENDED' }),
        }),
      );
      const err = await rejects(grant());
      expect(err.code).toBe('invalid_client');
      expect(err.getStatus()).toBe(401);
      expect(denied().errorCode).toBe('identity_inactive');
    });

    it('fails closed without the credential the certificate matched', async () => {
      prisma.nhiCredential.findFirst.mockResolvedValue(null);
      const err = await rejects(grant());
      expect(err.code).toBe('invalid_client');
      const none = await rejects(grant({}, undefined, null));
      expect(none.code).toBe('invalid_client');
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'CLIENT_LOGIN_ERROR',
          error: 'credential_not_found',
        }),
      );
    });
  });
});
