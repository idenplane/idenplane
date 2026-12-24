import { decodeJwt } from 'jose';
import type { Client, Realm } from '@prisma/client';
import { JwkService } from '../crypto/jwk.service.js';
import { OAuthTokenError } from '../auth/oauth-token-error.js';
import { LoginEventType } from '../events/event-types.js';
import { TokenExchangeService } from './token-exchange.service.js';
import { ACCESS_TOKEN_TYPE } from './token-exchange.js';

const BASE_URL = 'https://auth.example.com';
const ISSUER = `${BASE_URL}/realms/acme`;
const realm = {
  id: 'realm-1',
  name: 'acme',
  accessTokenLifespan: 300,
} as Realm;

const gateway = {
  id: 'c-gw',
  realmId: realm.id,
  clientId: 'gateway',
  clientType: 'CONFIDENTIAL',
  enabled: true,
  tokenExchangeAudiences: ['orders-api'],
} as unknown as Client;
const ordersApi = {
  id: 'c-orders',
  realmId: realm.id,
  clientId: 'orders-api',
  enabled: true,
} as unknown as Client;
const user = {
  id: 'user-1',
  realmId: realm.id,
  username: 'alice',
  email: 'alice@example.com',
  emailVerified: true,
  firstName: 'Alice',
  lastName: 'Doe',
  enabled: true,
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

describe('TokenExchangeService', () => {
  const jwk = new JwkService();
  let key: { kid: string; publicKeyPem: string; privateKeyPem: string };
  let otherKey: { kid: string; publicKeyPem: string; privateKeyPem: string };
  let lookups: Record<string, jest.Mock>;
  let blacklist: { isBlacklisted: jest.Mock };
  let events: { recordLoginEvent: jest.Mock };
  let metrics: { authTokenIssuedTotal: { inc: jest.Mock } };
  let service: TokenExchangeService;
  const consent = jest.fn();
  const resourceServers = jest.fn().mockResolvedValue([]);

  beforeAll(async () => {
    key = await jwk.generateRsaKeyPair();
    otherKey = await jwk.generateRsaKeyPair();
  });

  beforeEach(() => {
    process.env['BASE_URL'] = BASE_URL;
    lookups = {
      client: jest.fn(async (_realmId: string, clientId: string) =>
        clientId === 'orders-api'
          ? ordersApi
          : clientId === 'gateway'
            ? gateway
            : null,
      ),
      verificationKey: jest.fn(async (_realmId: string, token: string) => {
        const { kid } = JSON.parse(
          Buffer.from(token.split('.')[0], 'base64url').toString(),
        ) as { kid: string };
        return kid === key.kid
          ? { kid: key.kid, publicKey: key.publicKeyPem }
          : null;
      }),
      userProfile: jest.fn().mockResolvedValue(user),
      userGrants: jest.fn().mockResolvedValue({
        attributeClaims: {},
        realmRoles: ['user', 'buyer'],
        resourceAccess: { 'orders-api': { roles: ['read'] } },
      }),
      sessionExists: jest.fn().mockResolvedValue(true),
      tokenSigningKey: jest.fn().mockResolvedValue({
        kid: key.kid,
        privateKey: key.privateKeyPem,
      }),
    };
    blacklist = { isBlacklisted: jest.fn().mockResolvedValue(false) };
    events = { recordLoginEvent: jest.fn().mockResolvedValue(undefined) };
    metrics = { authTokenIssuedTotal: { inc: jest.fn() } };
    const scopes = {
      getClaimsForScopes: (granted: string[]) =>
        new Set([
          'sub',
          ...(granted.includes('email') ? ['email', 'email_verified'] : []),
          ...(granted.includes('profile') ? ['preferred_username'] : []),
          ...(granted.includes('roles')
            ? ['realm_access', 'resource_access']
            : []),
        ]),
      toString: (granted: string[]) => granted.join(' '),
    };
    service = new TokenExchangeService(
      lookups as never,
      {
        userConsent: { findFirst: consent },
        client: { findMany: resourceServers },
      } as never,
      jwk,
      scopes as never,
      blacklist as never,
      events as never,
      metrics as never,
      {} as never,
    );
  });

  afterEach(() => {
    delete process.env['BASE_URL'];
  });

  /** An access token of the realm, issued to the gateway by default. */
  function accessToken(
    claims: Record<string, unknown> = {},
    opts: { signer?: typeof key; lifetime?: number } = {},
  ) {
    const signer = opts.signer ?? key;
    return jwk.signJwt(
      {
        iss: ISSUER,
        sub: user.id,
        aud: 'gateway',
        azp: 'gateway',
        typ: 'Bearer',
        scope: 'openid profile email roles',
        sid: 'session-1',
        acr: 'urn:idenplane:acr:mfa',
        amr: ['pwd', 'otp'],
        realm_access: { roles: ['user', 'buyer', 'admin-gone'] },
        resource_access: { 'orders-api': { roles: ['read', 'write'] } },
        ...claims,
      },
      signer.privateKeyPem,
      signer.kid,
      opts.lifetime ?? 600,
    );
  }

  async function exchange(
    body: Record<string, string>,
    client: Client = gateway,
    cnf: Record<string, unknown> = {},
  ) {
    return service.exchange(realm, client, cnf, {
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token_type: ACCESS_TOKEN_TYPE,
      audience: 'orders-api',
      ...body,
    });
  }

  async function refused(promise: Promise<unknown>) {
    const err = await promise.then(
      () => {
        throw new Error('expected a refusal');
      },
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(OAuthTokenError);
    return err as OAuthTokenError;
  }

  it('exchanges an access token for one for the audience, for the same user and session', async () => {
    const res = await exchange({ subject_token: await accessToken() });

    expect(res.issued_token_type).toBe(ACCESS_TOKEN_TYPE);
    expect(res.token_type).toBe('Bearer');
    expect(res.refresh_token).toBeUndefined();
    expect(res.id_token).toBeUndefined();
    const claims = decodeJwt(res.access_token);
    expect(claims).toMatchObject({
      iss: ISSUER,
      sub: user.id,
      aud: 'orders-api',
      azp: 'gateway',
      typ: 'Bearer',
      sid: 'session-1',
      scope: 'openid profile email roles',
      acr: 'urn:idenplane:acr:mfa',
      amr: ['pwd', 'otp'],
      email: 'alice@example.com',
    });
    expect(claims['act']).toBeUndefined();
    expect(events.recordLoginEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: LoginEventType.TOKEN_EXCHANGE,
        userId: user.id,
        clientId: 'gateway',
        sessionId: 'session-1',
        details: expect.objectContaining({ audience: 'orders-api' }),
      }),
    );
    expect(metrics.authTokenIssuedTotal.inc).toHaveBeenCalledWith({
      realm: 'acme',
      grant_type: 'token_exchange',
    });
  });

  it.each([undefined, '', 'leave.read'])(
    'exchanges a service account token without adding openid (scope: %s)',
    async (scope) => {
      lookups.userGrants.mockResolvedValue({
        attributeClaims: { scope: 'orders:write' },
        realmRoles: [],
        resourceAccess: {},
      });
      const subject = await accessToken({
        scope,
        sid: undefined,
        acr: undefined,
        amr: undefined,
        realm_access: undefined,
        resource_access: undefined,
      });

      const result = await exchange({ subject_token: subject });
      for (const value of [result, decodeJwt(result.access_token)]) {
        if (scope) expect(value.scope).toBe(scope);
        else expect(value).not.toHaveProperty('scope');
      }
      await expect(
        exchange({ subject_token: subject, scope: 'openid' }),
      ).rejects.toMatchObject({ code: 'invalid_scope' });
    },
  );

  it.each([undefined, '', '  ', '\t'])(
    'refuses an unscoped subject for a resource server (scope: %s)',
    async (scope) => {
      lookups.client.mockResolvedValueOnce({
        ...ordersApi,
        resourceIdentifier: 'https://orders.example.com',
      });
      const subject = await accessToken({ scope });
      const err = await refused(exchange({ subject_token: subject }));

      expect(err).toMatchObject({ code: 'invalid_scope', httpStatus: 400 });
      expect(lookups.tokenSigningKey).not.toHaveBeenCalled();
      expect(metrics.authTokenIssuedTotal.inc).not.toHaveBeenCalled();
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LoginEventType.TOKEN_EXCHANGE_ERROR,
          error: 'invalid_scope',
        }),
      );
    },
  );

  it('checks the narrowed exchange scopes against the target API', async () => {
    const resourceIdentifier = 'https://orders.example.com';
    lookups.client.mockResolvedValueOnce({ ...ordersApi, resourceIdentifier });
    resourceServers.mockResolvedValueOnce([
      {
        resourceIdentifier,
        requireApiScope: true,
        apiScopes: [{ clientScope: { name: 'orders:read' } }],
      },
    ]);
    const subject = await accessToken({ scope: 'profile orders:read' });
    const err = await refused(
      exchange({ subject_token: subject, scope: 'profile' }),
    );
    expect(err).toMatchObject({
      code: 'invalid_scope',
      description: expect.stringContaining('API scope'),
    });
    expect(lookups.tokenSigningKey).not.toHaveBeenCalled();
  });

  it('allows a scoped exchange for a resource server and keeps its client ID as aud', async () => {
    lookups.client.mockResolvedValueOnce({
      ...ordersApi,
      resourceIdentifier: 'https://orders.example.com',
    });
    const subject = await accessToken({ scope: 'orders:read' });
    const result = await exchange({ subject_token: subject });
    expect(decodeJwt(result.access_token)).toMatchObject({
      aud: ordersApi.clientId,
      scope: 'orders:read',
    });
  });

  it('refuses an unscoped exchange when the client ID matches another resource URI', async () => {
    const audience = 'https://orders.example.com';
    lookups.client.mockResolvedValueOnce({ ...ordersApi, clientId: audience });
    resourceServers.mockResolvedValueOnce([{ resourceIdentifier: audience }]);
    const subject = await accessToken({ scope: undefined, sid: undefined });
    const err = await refused(
      exchange(
        { subject_token: subject, audience },
        { ...gateway, tokenExchangeAudiences: [audience] },
      ),
    );
    expect(err.code).toBe('invalid_scope');
    expect(lookups.tokenSigningKey).not.toHaveBeenCalled();
  });

  it('carries only the roles the subject token had and the user still has', async () => {
    const res = await exchange({ subject_token: await accessToken() });
    const claims = decodeJwt(res.access_token);
    expect(claims['realm_access']).toEqual({ roles: ['user', 'buyer'] });
    expect(claims['resource_access']).toEqual({
      'orders-api': { roles: ['read'] },
    });
  });

  it('gives no roles when the subject token had none', async () => {
    const subject = await accessToken({
      realm_access: undefined,
      resource_access: undefined,
    });
    const claims = decodeJwt(
      (await exchange({ subject_token: subject })).access_token,
    );
    expect(claims['realm_access']).toBeUndefined();
    expect(claims['resource_access']).toBeUndefined();
  });

  it('downscopes to the requested scopes, dropping roles without the roles scope', async () => {
    const res = await exchange({
      subject_token: await accessToken(),
      scope: 'openid email',
    });
    expect(res.scope).toBe('openid email');
    const claims = decodeJwt(res.access_token);
    expect(claims['scope']).toBe('openid email');
    expect(claims['email']).toBe('alice@example.com');
    expect(claims['preferred_username']).toBeUndefined();
    expect(claims['realm_access']).toBeUndefined();
  });

  it('refuses a scope the subject token does not have (invalid_scope)', async () => {
    const err = await refused(
      exchange({ subject_token: await accessToken(), scope: 'openid admin' }),
    );
    expect(err.code).toBe('invalid_scope');
    expect(events.recordLoginEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: LoginEventType.TOKEN_EXCHANGE_ERROR,
        error: 'invalid_scope',
      }),
    );
  });

  it('refuses an audience the client may not exchange for (invalid_target)', async () => {
    const err = await refused(
      exchange({ subject_token: await accessToken(), audience: 'billing' }),
    );
    expect(err.code).toBe('invalid_target');
  });

  it('refuses an allowed audience that is no longer an enabled client', async () => {
    lookups['client'].mockResolvedValueOnce({ ...ordersApi, enabled: false });
    const err = await refused(exchange({ subject_token: await accessToken() }));
    expect(err.code).toBe('invalid_target');
  });

  it('needs an audience', async () => {
    const err = await refused(
      exchange({ subject_token: await accessToken(), audience: '' }),
    );
    expect(err.code).toBe('invalid_request');
  });

  it('refuses resource in place of audience', async () => {
    const err = await refused(
      exchange({
        subject_token: await accessToken(),
        resource: 'https://api.example.com',
      }),
    );
    expect(err.code).toBe('invalid_target');
  });

  it('refuses a token of another realm', async () => {
    const err = await refused(
      exchange({
        subject_token: await accessToken({}, { signer: otherKey }),
      }),
    );
    expect(err.code).toBe('invalid_request');
    expect(err.description).toContain('not an access token of this realm');
  });

  it('refuses a token signed with the realm key but naming another issuer', async () => {
    const err = await refused(
      exchange({
        subject_token: await accessToken({
          iss: `${BASE_URL}/realms/other`,
        }),
      }),
    );
    expect(err.code).toBe('invalid_request');
  });

  it('refuses an expired subject token', async () => {
    const expired = await accessToken({}, { lifetime: -10 });
    const err = await refused(exchange({ subject_token: expired }));
    expect(err.code).toBe('invalid_request');
    expect(err.description).toContain('invalid or expired');
  });

  it('refuses an ID token as the subject token', async () => {
    const err = await refused(
      exchange({ subject_token: await accessToken({ typ: 'ID' }) }),
    );
    expect(err.code).toBe('invalid_request');
  });

  it('refuses a revoked subject token', async () => {
    blacklist.isBlacklisted.mockResolvedValueOnce(true);
    const err = await refused(exchange({ subject_token: await accessToken() }));
    expect(err.description).toContain('revoked');
  });

  it('refuses a subject token whose session ended', async () => {
    lookups['sessionExists'].mockResolvedValueOnce(false);
    const err = await refused(exchange({ subject_token: await accessToken() }));
    expect(err.description).toContain('session');
  });

  it('refuses a subject token that was not issued to or for the client', async () => {
    const err = await refused(
      exchange({
        subject_token: await accessToken({ aud: 'billing', azp: 'billing' }),
      }),
    );
    expect(err.code).toBe('invalid_request');
    expect(err.description).toContain('not issued to or for this client');
  });

  it('accepts a subject token whose audience lists the client', async () => {
    const res = await exchange({
      subject_token: await accessToken({
        aud: ['gateway', 'other'],
        azp: 'web',
      }),
    });
    expect(decodeJwt(res.access_token)['aud']).toBe('orders-api');
  });

  it('refuses a disabled user', async () => {
    lookups['userProfile'].mockResolvedValueOnce({ ...user, enabled: false });
    const err = await refused(exchange({ subject_token: await accessToken() }));
    expect(err.code).toBe('invalid_request');
  });

  it('refuses a public client and a client without audiences (unauthorized_client)', async () => {
    const subject = await accessToken();
    const pub = await refused(
      exchange({ subject_token: subject }, {
        ...gateway,
        clientType: 'PUBLIC',
      } as Client),
    );
    expect(pub.code).toBe('unauthorized_client');
    const none = await refused(
      exchange({ subject_token: subject }, {
        ...gateway,
        tokenExchangeAudiences: [],
      } as unknown as Client),
    );
    expect(none.code).toBe('unauthorized_client');
  });

  it('only exchanges and issues access tokens', async () => {
    const subject = await accessToken();
    expect(
      (
        await refused(
          exchange({
            subject_token: subject,
            subject_token_type: 'urn:ietf:params:oauth:token-type:id_token',
          }),
        )
      ).code,
    ).toBe('invalid_request');
    expect(
      (
        await refused(
          exchange({
            subject_token: subject,
            requested_token_type:
              'urn:ietf:params:oauth:token-type:refresh_token',
          }),
        )
      ).code,
    ).toBe('invalid_request');
    expect((await refused(exchange({ subject_token: '' }))).code).toBe(
      'invalid_request',
    );
  });

  it('names the actor in act, nesting the subject token’s own actor (delegation)', async () => {
    const actor = await accessToken({ sub: 'svc-user', azp: 'batch-job' });
    const subject = await accessToken({ act: { sub: 'earlier-actor' } });
    const res = await exchange({
      subject_token: subject,
      actor_token: actor,
      actor_token_type: ACCESS_TOKEN_TYPE,
    });
    expect(decodeJwt(res.access_token)['act']).toEqual({
      sub: 'svc-user',
      client_id: 'batch-job',
      act: { sub: 'earlier-actor' },
    });
    expect(events.recordLoginEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ actor: 'svc-user' }),
      }),
    );
  });

  it('keeps the subject token’s act when there is no actor token', async () => {
    const res = await exchange({
      subject_token: await accessToken({ act: { sub: 'earlier-actor' } }),
    });
    expect(decodeJwt(res.access_token)['act']).toEqual({
      sub: 'earlier-actor',
    });
  });

  it('refuses an actor token without its type, or an invalid one', async () => {
    const subject = await accessToken();
    expect(
      (await refused(exchange({ subject_token: subject, actor_token: 'x' })))
        .code,
    ).toBe('invalid_request');
    const err = await refused(
      exchange({
        subject_token: subject,
        actor_token: await accessToken({}, { signer: otherKey }),
        actor_token_type: ACCESS_TOKEN_TYPE,
      }),
    );
    expect(err.description).toContain('actor_token');
  });

  it('never outlives the subject token, and binds the new token like the client’s others', async () => {
    const subject = await accessToken({}, { lifetime: 120 });
    const res = await exchange({ subject_token: subject }, gateway, {
      cnf: { 'x5t#S256': 'thumb' },
    });
    expect(res.expires_in).toBeLessThanOrEqual(120);
    expect(res.expires_in).toBeGreaterThan(100);
    const claims = decodeJwt(res.access_token);
    expect(claims['cnf']).toEqual({ 'x5t#S256': 'thumb' });
    expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBeLessThanOrEqual(120);
  });

  it('binds admin exchange to an approved connector and caps both scope and expiry', async () => {
    const env = process.env;
    const uri = 'https://auth.example.com/mcp';
    const server = { ...gateway, resourceIdentifier: uri };
    const master = { ...realm, name: 'master' };
    const run = async (life = 300) => {
      const subject = await accessToken(
        {
          iss: BASE_URL + '/realms/master',
          aud: [uri],
          azp: 'assistant',
          scope: 'openid idenplane-mcp:read',
          auth_time: 1234,
        },
        { lifetime: life },
      );
      return service.exchange(
        master,
        server,
        {},
        {
          audience: 'orders-api',
          subject_token: subject,
          subject_token_type: ACCESS_TOKEN_TYPE,
        },
      );
    };
    try {
      process.env = {
        ...env,
        MCP_REMOTE_ENABLED: 'true',
        MCP_SERVER_CLIENT_ID: 'gateway',
        MCP_ADMIN_API_AUDIENCE: 'orders-api',
        MCP_PUBLIC_URL: uri,
        MCP_ACCESS_TOKEN_TTL: '90',
      };
      consent.mockResolvedValue({ scopes: ['idenplane-mcp:read'] });
      const res = await run();
      expect(res.expires_in).toBe(90);
      expect(decodeJwt(res.access_token)).toMatchObject({
        mcp_client_id: 'assistant',
        azp: 'gateway',
        aud: 'orders-api',
        sub: user.id,
        scope: 'idenplane-mcp:read',
        acr: 'urn:idenplane:acr:mfa',
        amr: ['pwd', 'otp'],
        auth_time: 1234,
      });
      expect((await run(40)).expires_in).toBeLessThanOrEqual(40);
      consent.mockResolvedValue(null);
      expect((await refused(run())).code).toBe('invalid_scope');
      process.env['MCP_REMOTE_ENABLED'] = 'false';
      expect((await refused(run())).code).toBe('invalid_target');
      expect(
        (
          await refused(
            exchange(
              { subject_token: await accessToken({ aud: uri, azp: 'app' }) },
              server,
            ),
          )
        ).code,
      ).toBe('invalid_request');
    } finally {
      process.env = env;
    }
  });
});
