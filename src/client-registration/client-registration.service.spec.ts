jest.mock('../common/security/safe-http-client.js', () => ({
  safeGet: jest.fn(),
}));
import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { exportJWK, generateKeyPair, type JWK } from 'jose';
import type { Realm } from '@prisma/client';
import { safeGet } from '../common/security/safe-http-client.js';
import { LoginEventType, OperationType } from '../events/event-types.js';
import { RegistrationError } from './client-registration-policy.js';
import {
  ClientRegistrationService,
  bearerToken,
} from './client-registration.service.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

const realm = {
  id: 'realm-1',
  name: 'acme',
  clientRegistrationEnabled: true,
  clientRegistrationOpen: false,
  clientRegistrationGrantTypes: [
    'authorization_code',
    'refresh_token',
    'client_credentials',
  ],
  clientRegistrationRedirectHosts: ['app.example.com'],
  clientRegistrationScopes: ['orders:read'],
  clientRegistrationAuthMethods: [
    'private_key_jwt',
    'client_secret_basic',
    'none',
  ],
} as unknown as Realm;

const REDIRECT = 'https://app.example.com/cb';

describe('ClientRegistrationService', () => {
  let prisma: Record<string, Record<string, jest.Mock>>;
  let clients: Record<string, jest.Mock>;
  let events: Record<string, jest.Mock>;
  let iat: Record<string, jest.Mock>;
  let cache: { invalidateClientCache: jest.Mock };
  let service: ClientRegistrationService;
  let stored: Record<string, unknown>;
  let secrets: number;
  let jwk: JWK;

  beforeAll(async () => {
    const pair = await generateKeyPair('ES256', { extractable: true });
    jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1' };
  });

  beforeEach(() => {
    process.env['BASE_URL'] = 'https://auth.example.com';
    secrets = 0;
    stored = {};
    const row = () => ({
      id: 'db-1',
      clientId: stored['clientId'],
      clientType: stored['clientType'] ?? 'CONFIDENTIAL',
      clientSecret: stored['clientSecret'] ?? null,
      name: stored['name'] ?? null,
      redirectUris: stored['redirectUris'] ?? [],
      postLogoutRedirectUris: stored['postLogoutRedirectUris'] ?? [],
      grantTypes: stored['grantTypes'] ?? ['authorization_code'],
      tokenEndpointAuthMethod: stored['tokenEndpointAuthMethod'] ?? null,
      idTokenSignedResponseAlg: stored['idTokenSignedResponseAlg'] ?? null,
      requireSignedRequestObject: stored['requireSignedRequestObject'] ?? false,
      jwks: stored['jwks'] ?? null,
      jwksUri: stored['jwksUri'] ?? null,
      serviceAccountUserId: stored['serviceAccountUserId'] ?? null,
      registrationMetadata: stored['registrationMetadata'] ?? null,
      registrationAccessTokenHash: stored['registrationAccessTokenHash'],
      createdAt: new Date('2026-12-01T00:00:00Z'),
    });
    prisma = {
      client: {
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(stored, data);
          return row();
        }),
        findFirst: jest.fn(
          async ({ where }: { where: Record<string, unknown> }) =>
            stored['clientId'] === where['clientId'] &&
            stored['dynamicallyRegistered'] === true &&
            stored['registrationAccessTokenHash'] ===
              where['registrationAccessTokenHash']
              ? row()
              : null,
        ),
        findUniqueOrThrow: jest.fn(async () => row()),
      },
      clientScope: {
        findMany: jest.fn(
          async ({ where }: { where: { name: { in: string[] } } }) =>
            where.name.in
              .filter((n) => n === 'orders:read')
              .map((name) => ({ id: `scope-${name}`, name })),
        ),
      },
      clientDefaultScope: { deleteMany: jest.fn() },
      clientOptionalScope: { deleteMany: jest.fn(), createMany: jest.fn() },
      user: { create: jest.fn().mockResolvedValue({ id: 'sa-1' }) },
    };
    clients = {
      create: jest.fn(async (_realm: Realm, dto: Record<string, unknown>) => {
        Object.assign(stored, dto);
        const usesSecret =
          typeof dto['tokenEndpointAuthMethod'] === 'string' &&
          dto['tokenEndpointAuthMethod'].startsWith('client_secret_');
        if (usesSecret) stored['clientSecret'] = 'hash:the-secret';
        return {
          id: 'db-1',
          ...dto,
          ...(usesSecret ? { clientSecret: 'the-secret' } : {}),
        };
      }),
      update: jest.fn(
        async (_realm: Realm, _id: string, dto: Record<string, unknown>) => {
          Object.assign(stored, dto);
          return row();
        },
      ),
      remove: jest.fn(),
    };
    events = {
      recordLoginEvent: jest.fn().mockResolvedValue(undefined),
      recordAdminEvent: jest.fn().mockResolvedValue(undefined),
    };
    iat = {
      check: jest.fn().mockResolvedValue('iat-1'),
      consume: jest.fn().mockResolvedValue(true),
    };
    cache = { invalidateClientCache: jest.fn() };
    const crypto = {
      generateSecret: () => `secret-${++secrets}`,
      sha256,
      hashSecret: async (s: string) => `hash:${s}`,
      verifySecret: async (storedHash: string, presented: string) => ({
        valid: storedHash === `hash:${presented}`,
      }),
    };
    service = new ClientRegistrationService(
      prisma as never,
      crypto as never,
      cache as never,
      clients as never,
      events as never,
      iat as never,
    );
  });

  afterEach(() => {
    delete process.env['BASE_URL'];
    (safeGet as jest.Mock).mockReset();
  });

  async function refusal(promise: Promise<unknown>) {
    const err = await promise.then(
      () => {
        throw new Error('expected a refusal');
      },
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RegistrationError);
    return err as RegistrationError;
  }

  const withToken = (token = 'iat-token') => ({
    authorization: `Bearer ${token}`,
    ip: '203.0.113.7',
  });

  it('reads a bearer token', () => {
    expect(bearerToken('Bearer abc')).toBe('abc');
    expect(bearerToken('bearer abc ')).toBe('abc');
    expect(bearerToken('Basic abc')).toBeUndefined();
    expect(bearerToken(undefined)).toBeUndefined();
  });

  describe('register', () => {
    it('warns once with the refusal reason and no credentials', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      try {
        await refusal(
          service.register(
            realm,
            {
              redirect_uris: [
                'https://user:password@app.example.com/cb?token=abc',
              ],
              client_secret: 'secret-value',
            },
            withToken(),
          ),
        );
        expect(warn).toHaveBeenCalledTimes(1);
        const message = String(warn.mock.calls[0][0]);
        expect(message).toContain('acme');
        expect(message).toContain('invalid_redirect_uri');
        expect(message).toContain('must not have user information');
        expect(message).not.toMatch(
          /password|token=abc|secret-value|iat-token/,
        );
      } finally {
        warn.mockRestore();
      }
    });

    it('registers id_token_signed_response_alg when the realm has a key of it', async () => {
      prisma['realmSigningKey'] = { count: jest.fn().mockResolvedValue(1) };
      const res = await service.register(
        realm,
        { redirect_uris: [REDIRECT], id_token_signed_response_alg: 'EdDSA' },
        withToken(),
      );
      expect(prisma['realmSigningKey'].count).toHaveBeenCalledWith({
        where: { realmId: realm.id, algorithm: 'EdDSA', active: true },
      });
      expect(clients.create).toHaveBeenCalledWith(
        realm,
        expect.objectContaining({ idTokenSignedResponseAlg: 'EdDSA' }),
      );
      expect(res['id_token_signed_response_alg']).toBe('EdDSA');
    });

    it('refuses id_token_signed_response_alg without a key of it in the realm', async () => {
      prisma['realmSigningKey'] = { count: jest.fn().mockResolvedValue(0) };
      const err = await refusal(
        service.register(
          realm,
          { redirect_uris: [REDIRECT], id_token_signed_response_alg: 'ES256' },
          withToken(),
        ),
      );
      expect(err.code).toBe('invalid_client_metadata');
      expect(err.description).toMatch(/no active ES256 signing key/);
      expect(clients.create).not.toHaveBeenCalled();
      expect(iat.consume).not.toHaveBeenCalled();
    });

    it('registers a client with an initial access token', async () => {
      const res = await service.register(
        realm,
        {
          client_name: 'Shop',
          redirect_uris: [REDIRECT],
          scope: 'openid orders:read',
          logo_uri: 'https://app.example.com/logo.png',
        },
        withToken(),
      );

      expect(iat.check).toHaveBeenCalledWith(realm, 'iat-token');
      expect(iat.consume).toHaveBeenCalledWith('iat-1');
      expect(clients.create).toHaveBeenCalledWith(
        realm,
        expect.objectContaining({
          clientType: 'CONFIDENTIAL',
          redirectUris: [REDIRECT],
          grantTypes: ['authorization_code'],
          requireConsent: true,
          tokenEndpointAuthMethod: 'client_secret_basic',
        }),
      );
      expect(stored['dynamicallyRegistered']).toBe(true);
      expect(stored['registrationAccessTokenHash']).toBe(
        sha256(res['registration_access_token'] as string),
      );
      // Drop the optional groups assignment made by ClientsService.create
      // before applying the scopes allowed by the registration policy.
      expect(prisma['clientOptionalScope'].deleteMany).toHaveBeenCalledWith({
        where: {
          clientId: 'db-1',
          clientScope: { OR: [{ builtIn: false }, { name: 'groups' }] },
        },
      });
      expect(prisma['clientOptionalScope'].createMany).toHaveBeenCalledWith({
        data: [{ clientId: 'db-1', clientScopeId: 'scope-orders:read' }],
      });
      expect(res).toMatchObject({
        client_id: stored['clientId'],
        client_secret: 'the-secret',
        client_secret_expires_at: 0,
        client_name: 'Shop',
        redirect_uris: [REDIRECT],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_basic',
        scope: 'openid orders:read',
        logo_uri: 'https://app.example.com/logo.png',
        registration_client_uri: `https://auth.example.com/realms/acme/clients-registrations/openid-connect/${stored['clientId'] as string}`,
      });
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LoginEventType.CLIENT_REGISTER,
          clientId: stored['clientId'],
          ipAddress: '203.0.113.7',
        }),
      );
      expect(events.recordAdminEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          adminUserId: 'client-registration',
          operationType: OperationType.CREATE,
        }),
      );
    });

    it('keeps the stored master policy when the switch is off and never opens another realm', async () => {
      const env = process.env;
      const master = {
        ...realm,
        name: 'master',
        clientRegistrationEnabled: false,
      };
      try {
        process.env = { ...env, MCP_REMOTE_ENABLED: 'false' };
        const req = { redirect_uris: [REDIRECT] };
        expect((await refusal(service.register(master, req, {}))).status).toBe(
          403,
        );
        await expect(
          service.register(
            {
              ...master,
              clientRegistrationEnabled: true,
              clientRegistrationOpen: true,
            },
            req,
            {},
          ),
        ).resolves.toMatchObject({
          token_endpoint_auth_method: 'client_secret_basic',
        });
        process.env['MCP_REMOTE_ENABLED'] = 'true';
        expect((await refusal(service.register(realm, req, {}))).status).toBe(
          401,
        );
        expect((await refusal(service.register(master, req, {}))).code).toBe(
          'invalid_redirect_uri',
        );
      } finally {
        process.env = env;
      }
    });

    it('is refused while the realm has registration off', async () => {
      const err = await refusal(
        service.register(
          { ...realm, clientRegistrationEnabled: false },
          { redirect_uris: [REDIRECT] },
          withToken(),
        ),
      );
      expect(err.status).toBe(403);
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LoginEventType.CLIENT_REGISTER_ERROR,
          error: 'access_denied',
        }),
      );
    });

    it('needs an initial access token unless registration is open', async () => {
      const err = await refusal(
        service.register(realm, { redirect_uris: [REDIRECT] }, {}),
      );
      expect(err.status).toBe(401);
      expect(err.code).toBe('invalid_token');

      const res = await service.register(
        { ...realm, clientRegistrationOpen: true },
        { redirect_uris: [REDIRECT] },
        {},
      );
      expect(res['client_id']).toBeDefined();
      expect(iat.consume).not.toHaveBeenCalled();
    });

    it('refuses an invalid or used-up initial access token', async () => {
      iat['check'].mockResolvedValueOnce(null);
      expect(
        (
          await refusal(
            service.register(realm, { redirect_uris: [REDIRECT] }, withToken()),
          )
        ).status,
      ).toBe(401);
      // Used up by a concurrent registration between check and consume.
      iat['consume'].mockResolvedValueOnce(false);
      expect(
        (
          await refusal(
            service.register(realm, { redirect_uris: [REDIRECT] }, withToken()),
          )
        ).status,
      ).toBe(401);
      expect(clients.create).not.toHaveBeenCalled();
    });

    it('does not use the token up on a refused request', async () => {
      const err = await refusal(
        service.register(
          realm,
          { redirect_uris: ['https://evil.example.com/cb'] },
          withToken(),
        ),
      );
      expect(err.code).toBe('invalid_redirect_uri');
      expect(iat.consume).not.toHaveBeenCalled();
    });

    it('registers a public client', async () => {
      const res = await service.register(
        realm,
        { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' },
        withToken(),
      );
      expect(clients.create).toHaveBeenCalledWith(
        realm,
        expect.objectContaining({ clientType: 'PUBLIC' }),
      );
      expect(res['client_secret']).toBeUndefined();
    });

    it('fetches a jwks_uri through the SSRF-safe client before registering', async () => {
      (safeGet as jest.Mock).mockResolvedValueOnce({
        statusCode: 200,
        body: JSON.stringify({ keys: [jwk] }),
      });
      const res = await service.register(
        realm,
        {
          redirect_uris: [REDIRECT],
          token_endpoint_auth_method: 'private_key_jwt',
          jwks_uri: 'https://app.example.com/jwks.json',
        },
        withToken(),
      );
      expect(safeGet).toHaveBeenCalledWith(
        'https://app.example.com/jwks.json',
        expect.any(Object),
        expect.objectContaining({ maxBytes: expect.any(Number) }),
      );
      expect(res['jwks_uri']).toBe('https://app.example.com/jwks.json');
      expect(res['client_secret']).toBeUndefined();
    });

    it.each([
      [{ statusCode: 404, body: '' }, 'HTTP 404'],
      [{ statusCode: 200, body: '{"keys":[]}' }, 'at least one key'],
    ])('refuses a jwks_uri that answers %j', async (response, why) => {
      (safeGet as jest.Mock).mockResolvedValueOnce(response);
      const err = await refusal(
        service.register(
          realm,
          {
            redirect_uris: [REDIRECT],
            token_endpoint_auth_method: 'private_key_jwt',
            jwks_uri: 'https://app.example.com/jwks.json',
          },
          withToken(),
        ),
      );
      expect(err.description).toContain(why);
    });

    it('refuses a jwks_uri the SSRF-safe client will not fetch', async () => {
      (safeGet as jest.Mock).mockRejectedValueOnce(
        new Error('blocked private address'),
      );
      const err = await refusal(
        service.register(
          realm,
          {
            redirect_uris: [REDIRECT],
            token_endpoint_auth_method: 'private_key_jwt',
            jwks_uri: 'https://internal.example.com/jwks.json',
          },
          withToken(),
        ),
      );
      expect(err.description).toContain('blocked private address');
    });
  });

  describe('client configuration (RFC 7592)', () => {
    let clientId: string;
    let rat: string;

    beforeEach(async () => {
      const res = await service.register(
        realm,
        { redirect_uris: [REDIRECT] },
        withToken(),
      );
      clientId = res['client_id'] as string;
      rat = res['registration_access_token'] as string;
      jest.clearAllMocks();
    });

    const auth = (token: string) => ({ authorization: `Bearer ${token}` });

    it('reads the registration with its registration access token', async () => {
      const res = await service.read(realm, clientId, auth(rat));
      expect(res).toMatchObject({
        client_id: clientId,
        registration_access_token: rat,
        redirect_uris: [REDIRECT],
      });
      expect(res['client_secret']).toBeUndefined();
    });

    it('leaves the password grant, removed in 1.0, out of a stored registration', async () => {
      stored['grantTypes'] = ['authorization_code', 'password'];
      const res = await service.read(realm, clientId, auth(rat));
      expect(res['grant_types']).toEqual(['authorization_code']);
    });

    it('refuses a wrong or missing token, and another client’s id', async () => {
      for (const req of [auth('wrong'), {}]) {
        const err = await refusal(service.read(realm, clientId, req));
        expect(err.status).toBe(401);
      }
      expect(
        (await refusal(service.read(realm, 'other-client', auth(rat)))).status,
      ).toBe(401);
    });

    it('updates the registration and rotates the registration access token', async () => {
      const res = await service.update(
        realm,
        clientId,
        {
          client_id: clientId,
          client_name: 'Renamed',
          redirect_uris: [REDIRECT, 'https://app.example.com/cb2'],
          grant_types: ['authorization_code', 'client_credentials'],
        },
        auth(rat),
      );
      const next = res['registration_access_token'] as string;
      expect(next).not.toBe(rat);
      expect(clients.update).toHaveBeenCalledWith(
        realm,
        clientId,
        expect.objectContaining({ name: 'Renamed' }),
      );
      // client_credentials added: the client gets its service account.
      expect(prisma['user'].create).toHaveBeenCalled();
      expect(stored['serviceAccountUserId']).toBe('sa-1');
      // The old token no longer works; the new one does.
      expect(
        (await refusal(service.read(realm, clientId, auth(rat)))).status,
      ).toBe(401);
      expect(
        (await service.read(realm, clientId, auth(next)))['client_name'],
      ).toBe('Renamed');
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: LoginEventType.CLIENT_UPDATE }),
      );
    });

    it('checks the update body', async () => {
      const base = { redirect_uris: [REDIRECT] };
      expect(
        (await refusal(service.update(realm, clientId, base, auth(rat))))
          .description,
      ).toContain('client_id');
      expect(
        (
          await refusal(
            service.update(
              realm,
              clientId,
              { ...base, client_id: clientId, registration_access_token: rat },
              auth(rat),
            ),
          )
        ).description,
      ).toContain('must not be sent');
      expect(
        (
          await refusal(
            service.update(
              realm,
              clientId,
              { ...base, client_id: clientId, client_secret: 'wrong' },
              auth(rat),
            ),
          )
        ).description,
      ).toContain('client_secret');
      expect(
        (
          await refusal(
            service.update(
              realm,
              clientId,
              {
                ...base,
                client_id: clientId,
                token_endpoint_auth_method: 'none',
              },
              auth(rat),
            ),
          )
        ).description,
      ).toContain('public');
      // The token was not rotated by a refused update.
      expect(
        (await service.read(realm, clientId, auth(rat)))['client_id'],
      ).toBe(clientId);
    });

    it('accepts the client’s own secret in an update', async () => {
      const res = await service.update(
        realm,
        clientId,
        {
          client_id: clientId,
          client_secret: 'the-secret',
          redirect_uris: [REDIRECT],
        },
        auth(rat),
      );
      expect(res['client_id']).toBe(clientId);
    });

    it('drops the secret when the client moves to private_key_jwt, and issues one when it moves back', async () => {
      const moved = await service.update(
        realm,
        clientId,
        {
          client_id: clientId,
          redirect_uris: [REDIRECT],
          token_endpoint_auth_method: 'private_key_jwt',
          jwks: { keys: [jwk] },
        },
        auth(rat),
      );
      expect(stored['clientSecret']).toBeNull();
      expect(moved['client_secret']).toBeUndefined();
      expect(moved['jwks']).toEqual({ keys: [jwk] });
      const next = moved['registration_access_token'] as string;
      const back = await service.update(
        realm,
        clientId,
        { client_id: clientId, redirect_uris: [REDIRECT] },
        auth(next),
      );
      expect(back['client_secret']).toEqual(expect.any(String));
      expect(stored['clientSecret']).toBe(
        `hash:${back['client_secret'] as string}`,
      );
    });

    it('deletes the client', async () => {
      await service.remove(realm, clientId, auth(rat));
      expect(clients.remove).toHaveBeenCalledWith(realm, clientId);
      expect(events.recordLoginEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: LoginEventType.CLIENT_DELETE }),
      );
      expect(events.recordAdminEvent).toHaveBeenCalledWith(
        expect.objectContaining({ operationType: OperationType.DELETE }),
      );
    });

    it('is closed while the realm has registration off', async () => {
      const off = { ...realm, clientRegistrationEnabled: false };
      expect(
        (await refusal(service.read(off, clientId, auth(rat)))).status,
      ).toBe(403);
      expect(
        (await refusal(service.remove(off, clientId, auth(rat)))).status,
      ).toBe(403);
    });
  });
});
