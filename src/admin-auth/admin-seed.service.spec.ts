jest.mock('../crypto/jwk.service.js', () => ({
  JwkService: jest.fn(),
}));

import { AdminSeedService } from './admin-seed.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';

describe('AdminSeedService', () => {
  let service: AdminSeedService;
  let prisma: MockPrismaService;
  let crypto: { hashPassword: jest.Mock; encryptSecret: jest.Mock };
  let jwkService: { generateRsaKeyPair: jest.Mock };
  let config: { get: jest.Mock };
  let scopeSeedService: { seedDefaultScopes: jest.Mock };

  const keyPair = {
    kid: 'kid-1',
    publicKeyPem: '-----BEGIN PUBLIC KEY-----\nfake\n-----END PUBLIC KEY-----',
    privateKeyPem:
      '-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----',
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    // The seed runs in one transaction; run it against the same mock.
    (prisma.$transaction as jest.Mock).mockImplementation(
      async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma),
    );
    (prisma as any).$executeRawUnsafe = jest.fn().mockResolvedValue(0);
    crypto = {
      hashPassword: jest.fn().mockResolvedValue('hashed-password'),
      encryptSecret: jest.fn((v: string) => `sealed:${v}`),
    };
    jwkService = { generateRsaKeyPair: jest.fn().mockResolvedValue(keyPair) };
    config = {
      get: jest.fn((key: string, defaultValue?: string) => {
        if (key === 'ADMIN_USER') return 'admin';
        if (key === 'ADMIN_PASSWORD') return 'configured-dev-password';
        return defaultValue;
      }),
    };
    scopeSeedService = {
      seedDefaultScopes: jest.fn().mockResolvedValue(undefined),
    };

    service = new AdminSeedService(
      prisma as any,
      crypto as any,
      jwkService as any,
      config as any,
      scopeSeedService as any,
    );
  });

  describe('admin MFA requirement', () => {
    beforeEach(() => {
      prisma.realm.findUnique.mockResolvedValue(null);
      prisma.realm.create.mockResolvedValue({ id: 'master-id' } as never);
      prisma.role.create.mockResolvedValue({ id: 'role-id' } as never);
      prisma.user.create.mockResolvedValue({ id: 'admin-id' } as never);
    });

    it('requires a second factor for every admin on a new install', async () => {
      await service.onApplicationBootstrap();
      expect((prisma as any).adminSecurityPolicy.upsert).toHaveBeenCalledWith({
        where: { id: 1 },
        create: { id: 1, mfaRequired: true, updatedBy: 'seed' },
        update: {},
      });
    });

    it('does not require it on a shared demo (DEMO_MODE=true)', async () => {
      config.get.mockImplementation((key: string, defaultValue?: string) => {
        if (key === 'DEMO_MODE') return 'true';
        if (key === 'ADMIN_USER') return 'admin';
        if (key === 'ADMIN_PASSWORD') return 'configured-dev-password';
        return defaultValue;
      });
      await service.onApplicationBootstrap();
      expect(
        (prisma as any).adminSecurityPolicy.upsert.mock.calls[0][0].create
          .mfaRequired,
      ).toBe(false);
    });

    it('writes nothing when the master realm already exists (an upgrade)', async () => {
      prisma.realm.findUnique.mockResolvedValue({ id: 'master-id' } as never);
      await service.onApplicationBootstrap();
      expect((prisma as any).adminSecurityPolicy.upsert).not.toHaveBeenCalled();
    });
  });

  describe('onApplicationBootstrap', () => {
    it('does nothing when another instance seeded while this one waited for the lock', async () => {
      const prev = process.env['DATABASE_URL'];
      process.env['DATABASE_URL'] = 'postgresql://x@db/idp';
      prisma.realm.findUnique
        .mockResolvedValueOnce(null) // before the lock
        .mockResolvedValueOnce({ id: 'master-id' } as never); // inside it
      try {
        await service.onApplicationBootstrap();
      } finally {
        process.env['DATABASE_URL'] = prev;
      }
      expect((prisma as any).$executeRawUnsafe).toHaveBeenCalledWith(
        expect.stringContaining('pg_advisory_xact_lock'),
      );
      expect(prisma.realm.create).not.toHaveBeenCalled();
      expect(scopeSeedService.seedDefaultScopes).not.toHaveBeenCalled();
    });

    it('treats a unique-name conflict as seeded by another instance', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      (prisma.$transaction as jest.Mock).mockRejectedValue(
        Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
      );
      await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
      expect(scopeSeedService.seedDefaultScopes).not.toHaveBeenCalled();
    });

    it('should skip if master realm already exists', async () => {
      prisma.realm.findUnique.mockResolvedValue({
        id: 'existing',
        name: 'master',
      });

      await service.onApplicationBootstrap();

      expect(prisma.realm.create).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('should create master realm, roles, and admin user when not existing', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      prisma.realm.create.mockResolvedValue({
        id: 'new-realm',
        name: 'master',
      });
      prisma.role.create
        .mockResolvedValueOnce({ id: 'role-super', name: 'super-admin' })
        .mockResolvedValueOnce({ id: 'role-realm', name: 'realm-admin' })
        .mockResolvedValueOnce({ id: 'role-view', name: 'view-only' });
      prisma.user.create.mockResolvedValue({ id: 'admin-user' });
      prisma.userRole.create.mockResolvedValue({});

      await service.onApplicationBootstrap();

      expect(prisma.realm.create).toHaveBeenCalledTimes(1);
      // A fresh install's master realm has brute-force protection on, with a
      // temporary lockout only (a permanent one could lock admins out), and
      // no self-registration: the admin realm's users come from admins.
      expect(prisma.realm.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'master',
            registrationAllowed: false,
            bruteForceEnabled: true,
            permanentLockoutAfter: 0,
            adminEventsEnabled: true,
          }),
        }),
      );
      expect(prisma.role.create).toHaveBeenCalledTimes(3);
      expect(prisma.user.create).toHaveBeenCalledTimes(1);
      expect(prisma.userRole.create).toHaveBeenCalledWith({
        data: { userId: 'admin-user', roleId: 'role-super' },
      });
      expect(scopeSeedService.seedDefaultScopes).toHaveBeenCalledWith(
        'new-realm',
      );
      expect(crypto.hashPassword).toHaveBeenCalledWith(
        'configured-dev-password',
      );
    });

    it('should use configured admin credentials', async () => {
      config.get.mockImplementation((key: string) => {
        if (key === 'ADMIN_USER') return 'myadmin';
        if (key === 'ADMIN_PASSWORD') return 'secret123';
        return undefined;
      });

      prisma.realm.findUnique.mockResolvedValue(null);
      prisma.realm.create.mockResolvedValue({
        id: 'new-realm',
        name: 'master',
      });
      prisma.role.create
        .mockResolvedValueOnce({ id: 'role-1', name: 'super-admin' })
        .mockResolvedValueOnce({ id: 'role-2', name: 'realm-admin' })
        .mockResolvedValueOnce({ id: 'role-3', name: 'view-only' });
      prisma.user.create.mockResolvedValue({ id: 'admin-user' });
      prisma.userRole.create.mockResolvedValue({});

      await service.onApplicationBootstrap();

      expect(crypto.hashPassword).toHaveBeenCalledWith('secret123');
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ username: 'myadmin' }),
        }),
      );
    });

    it('should generate RSA key pair for the realm', async () => {
      prisma.realm.findUnique.mockResolvedValue(null);
      prisma.realm.create.mockResolvedValue({
        id: 'new-realm',
        name: 'master',
      });
      prisma.role.create.mockResolvedValue({ id: 'role-1' });
      prisma.user.create.mockResolvedValue({ id: 'admin-user' });
      prisma.userRole.create.mockResolvedValue({});

      await service.onApplicationBootstrap();

      expect(jwkService.generateRsaKeyPair).toHaveBeenCalled();
      expect(prisma.realm.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            signingKeys: {
              create: expect.objectContaining({
                kid: 'kid-1',
                algorithm: 'RS256',
              }),
            },
          }),
        }),
      );
    });
  });
  describe('initial admin password in production', () => {
    const configure = (password: string | undefined, nodeEnv: string) => {
      config.get.mockImplementation((key: string, defaultValue?: string) => {
        if (key === 'ADMIN_USER') return 'admin';
        if (key === 'ADMIN_PASSWORD') return password;
        if (key === 'NODE_ENV') return nodeEnv;
        return defaultValue;
      });
      prisma.realm.findUnique.mockResolvedValue(null);
    };

    it.each([
      undefined,
      '',
      'admin',
      'Admin',
      'change_this_password',
      'short-pass',
      'REPLACE_ME_WITH_A_STRONG_PASSWORD',
    ])('refuses to seed the first admin with %p', async (password) => {
      configure(password, 'production');

      await expect(service.onApplicationBootstrap()).rejects.toThrow(
        /ADMIN_PASSWORD must be set/,
      );
      expect(crypto.hashPassword).not.toHaveBeenCalled();
      expect(prisma.realm.create).not.toHaveBeenCalled();
    });

    it('seeds with a strong configured password', async () => {
      configure('a-unique-strong-password', 'production');
      prisma.realm.create.mockResolvedValue({ id: 'realm-1' });
      prisma.role.create.mockResolvedValue({ id: 'role-1' });
      prisma.user.create.mockResolvedValue({ id: 'user-1' });

      await service.onApplicationBootstrap();

      expect(crypto.hashPassword).toHaveBeenCalledWith(
        'a-unique-strong-password',
      );
    });

    it('does not check the password once the master realm exists', async () => {
      configure(undefined, 'production');
      prisma.realm.findUnique.mockResolvedValue({ id: 'realm-1' });

      await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
    });
  });

  describe('initial admin password outside production', () => {
    let warn: jest.SpyInstance;
    let log: jest.SpyInstance;

    const configure = (
      password: string | undefined,
      nodeEnv: string | undefined,
      extra: Record<string, string> = {},
    ) => {
      config.get.mockImplementation((key: string, defaultValue?: string) => {
        if (key === 'ADMIN_USER') return 'admin';
        if (key === 'ADMIN_PASSWORD') return password;
        if (key === 'NODE_ENV') return nodeEnv;
        if (key in extra) return extra[key];
        return defaultValue;
      });
      prisma.realm.findUnique.mockResolvedValue(null);
      prisma.realm.create.mockResolvedValue({ id: 'realm-1' });
      prisma.role.create.mockResolvedValue({ id: 'role-1' });
      prisma.user.create.mockResolvedValue({ id: 'user-1' });
    };

    const logged = () =>
      [...warn.mock.calls, ...log.mock.calls]
        .map((args) => String(args[0]))
        .join('\n');

    beforeEach(() => {
      const logger = (service as any).logger;
      warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
      log = jest.spyOn(logger, 'log').mockImplementation(() => undefined);
    });

    it.each([undefined, 'development', 'test'])(
      'generates a strong random password when unset (NODE_ENV=%p) and logs it once',
      async (nodeEnv) => {
        configure(undefined, nodeEnv);

        await service.onApplicationBootstrap();

        const password = crypto.hashPassword.mock.calls[0][0] as string;
        expect(password).not.toBe('admin');
        expect(password.length).toBeGreaterThanOrEqual(32);
        const mentions = [...warn.mock.calls, ...log.mock.calls].filter(
          (args) => String(args[0]).includes(password),
        );
        expect(mentions).toHaveLength(1);
        expect(String(mentions[0][0])).toMatch(/change it/i);
      },
    );

    it('generates a different password on each first seed', async () => {
      configure(undefined, undefined);
      await service.onApplicationBootstrap();
      await service.onApplicationBootstrap();

      const [[first], [second]] = crypto.hashPassword.mock.calls;
      expect(first).not.toBe(second);
    });

    it('does not log a generated password when another instance seeded first', async () => {
      configure(undefined, undefined);
      (prisma.$transaction as jest.Mock).mockRejectedValue(
        Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
      );

      await service.onApplicationBootstrap();

      const password = crypto.hashPassword.mock.calls[0][0] as string;
      expect(logged()).not.toContain(password);
    });

    it('generates nothing and logs nothing once the master realm exists', async () => {
      configure(undefined, undefined);
      prisma.realm.findUnique.mockResolvedValue({ id: 'master' });

      await service.onApplicationBootstrap();

      expect(crypto.hashPassword).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it('never logs a configured password', async () => {
      configure('my-own-dev-password', 'development');

      await service.onApplicationBootstrap();

      expect(crypto.hashPassword).toHaveBeenCalledWith('my-own-dev-password');
      expect(logged()).not.toContain('my-own-dev-password');
    });

    it.each([
      'admin',
      'ADMIN',
      'password',
      'changeme',
      'change_this_password',
      'REPLACE_ME_WITH_A_STRONG_PASSWORD',
    ])('refuses the known value %p', async (password) => {
      configure(password, undefined);

      await expect(service.onApplicationBootstrap()).rejects.toThrow(
        /default or placeholder/,
      );
      expect(crypto.hashPassword).not.toHaveBeenCalled();
      expect(prisma.realm.create).not.toHaveBeenCalled();
    });

    it('accepts a known value only with ALLOW_INSECURE_ADMIN_PASSWORD=true', async () => {
      configure('admin', 'development', {
        ALLOW_INSECURE_ADMIN_PASSWORD: 'true',
      });

      await service.onApplicationBootstrap();

      expect(crypto.hashPassword).toHaveBeenCalledWith('admin');
      expect(logged()).toMatch(/ALLOW_INSECURE_ADMIN_PASSWORD/);
    });

    it('ignores ALLOW_INSECURE_ADMIN_PASSWORD in production', async () => {
      configure('admin', 'production', {
        ALLOW_INSECURE_ADMIN_PASSWORD: 'true',
      });

      await expect(service.onApplicationBootstrap()).rejects.toThrow(
        /ADMIN_PASSWORD must be set/,
      );
    });
  });

  it('seeds the same master resources on upgrades and preserves admin edits on restart', async () => {
    const saved = process.env;
    const resource = 'https://auth.example.org/mcp';
    type Upsert<T> = { create: T; update: Record<string, unknown> };
    const clients = new Map<string, Record<string, unknown>>();
    const scopes = new Map<string, Record<string, unknown>>();
    const db = {
      realm: {
        findUnique: jest.fn().mockResolvedValue({ id: 'master' }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'master' }),
      },
      client: {
        findUnique: jest.fn(
          ({ where }: { where: { realmId_clientId: { clientId: string } } }) =>
            clients.get(where.realmId_clientId.clientId),
        ),
        upsert: jest.fn(({ create, update }: Upsert<{ clientId: string }>) => {
          const row = clients.get(create.clientId);
          clients.set(create.clientId, row ? { ...row, ...update } : create);
        }),
      },
      clientScope: {
        upsert: jest.fn(({ create, update }: Upsert<{ name: string }>) => {
          const row = scopes.get(create.name);
          scopes.set(create.name, row ? { ...row, ...update } : create);
        }),
      },
      $executeRaw: jest.fn(),
      $transaction: jest.fn(),
    };
    db.$transaction.mockImplementation((fn) => fn(db));
    const hashSecret = jest.fn().mockResolvedValue('hash');
    const seed = new AdminSeedService(
      db as never,
      { hashSecret } as never,
      jwkService as never,
      config as never,
      scopeSeedService as never,
    );
    try {
      process.env = { ...saved, MCP_REMOTE_ENABLED: 'false' };
      await seed.onApplicationBootstrap();
      expect(db.$transaction).not.toHaveBeenCalled();
      Object.assign(process.env, {
        MCP_REMOTE_ENABLED: 'true',
        MCP_PUBLIC_URL: resource,
        MCP_SERVER_CLIENT_SECRET: 'x'.repeat(32),
        MCP_SERVER_CLIENT_ID: 'server',
        MCP_ADMIN_API_AUDIENCE: 'api',
      });
      await seed.onApplicationBootstrap();
      clients.get('server')!['name'] = 'Local name';
      hashSecret.mockResolvedValue('rotated');
      await seed.onApplicationBootstrap();
      expect(clients.size).toBe(2);
      expect(clients.get('server')).toMatchObject({
        name: 'Local name',
        clientSecret: 'rotated',
        realmId: 'master',
        clientType: 'CONFIDENTIAL',
        grantTypes: ['urn:ietf:params:oauth:grant-type:token-exchange'],
        resourceIdentifier: resource,
        tokenExchangeAudiences: ['api'],
        redirectUris: [],
        serviceAccountUserId: null,
      });
      expect(clients.get('api')).toMatchObject({
        clientSecret: null,
        grantTypes: [],
        redirectUris: [],
      });
      expect([...scopes.keys()]).toEqual([
        'idenplane-mcp:read',
        'idenplane-mcp:write',
      ]);
    } finally {
      process.env = saved;
    }
  });
});
