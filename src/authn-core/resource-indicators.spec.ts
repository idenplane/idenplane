import {
  InvalidTargetError,
  isResourceUri,
  missingResourceScope,
  narrowResources,
  resolveResources,
  resourceValues,
} from './resource-indicators.js';

const API = 'https://api.example.com';
const BILLING = 'https://billing.example.com/v1';

describe('resource indicators (RFC 8707)', () => {
  describe('resourceValues', () => {
    it('reads one value, repeated values and space-separated values', () => {
      expect(resourceValues(undefined)).toEqual([]);
      expect(resourceValues(API)).toEqual([API]);
      expect(resourceValues([API, BILLING, API])).toEqual([API, BILLING]);
      expect(resourceValues(`${API} ${BILLING}`)).toEqual([API, BILLING]);
    });

    it('refuses a value that is not a string', () => {
      expect(() => resourceValues({ a: 1 })).toThrow(InvalidTargetError);
    });
  });

  describe('isResourceUri', () => {
    it.each([API, BILLING, 'urn:example:orders'])('accepts %s', (uri) => {
      expect(isResourceUri(uri)).toBe(true);
    });

    it.each(['orders-api', '/api', `${API}#frag`, '', 'https://a b'])(
      'refuses %p',
      (uri) => {
        expect(isResourceUri(uri)).toBe(false);
      },
    );
  });

  const db = (known: string[]) => ({
    client: {
      findMany: jest
        .fn()
        .mockResolvedValue(known.map((r) => ({ resourceIdentifier: r }))),
    },
  });

  describe('missingResourceScope', () => {
    const server = (uri: string, names: string[], requireApiScope = true) => ({
      resourceIdentifier: uri,
      requireApiScope,
      apiScopes: names.map((name) => ({ clientScope: { name } })),
    });

    it.each<[string[], boolean]>([
      [['profile'], true],
      [['orders:read'], true],
      [['orders:read', 'billing:read'], false],
      [['profile', 'billing:read', 'orders:write'], false],
      [['orders:write billing:read'], false],
    ])('checks every enforcing API against %j', async (scopes, missing) => {
      const prisma = db([]);
      prisma.client.findMany.mockResolvedValue([
        server(API, ['orders:read', 'orders:write']),
        server(BILLING, ['billing:read']),
        server('urn:other', ['unrelated'], false),
      ]);
      await expect(
        missingResourceScope(prisma as never, 'realm-1', [...scopes], {
          clientId: 'app',
          resources: [API, BILLING, 'urn:other'],
        }),
      ).resolves.toBe(missing);
    });

    it('fails closed after the last API scope is deleted', async () => {
      const prisma = db([]);
      prisma.client.findMany.mockResolvedValue([server(API, [])]);
      await expect(
        missingResourceScope(prisma as never, 'realm-1', ['orders:read'], {
          clientId: API,
        }),
      ).resolves.toBe(true);
    });

    it.each([
      { clientId: API },
      { clientId: 'app', mappedAudiences: [API] },
      { clientId: 'exchange-target', resourceIdentifier: API },
      { clientId: 'app', resources: [API] },
    ])('requires a listed permission only on opt-in for %j', async (target) => {
      const prisma = db([]);
      for (const required of [false, true]) {
        prisma.client.findMany.mockResolvedValue([
          server(API, ['orders:read'], required),
        ]);
        await expect(
          missingResourceScope(prisma as never, 'realm-1', ['profile'], target),
        ).resolves.toBe(required);
        expect(prisma.client.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              realmId: 'realm-1',
              resourceIdentifier: { in: [API] },
            },
          }),
        );
      }
    });

    it('checks only explicit resources when they replace the usual audiences', async () => {
      const prisma = db([BILLING]);
      await expect(
        missingResourceScope(prisma as never, 'realm-1', ['profile'], {
          clientId: API,
          resources: [BILLING],
          mappedAudiences: [API],
        }),
      ).resolves.toBe(false);
      expect(prisma.client.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            realmId: 'realm-1',
            resourceIdentifier: { in: [BILLING] },
          },
        }),
      );
    });

    it('checks a URI used as the client ID against resource servers of this realm', async () => {
      const prisma = db([API]);
      await expect(
        missingResourceScope(prisma as never, 'realm-1', [], { clientId: API }),
      ).resolves.toBe(true);
      expect(prisma.client.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            realmId: 'realm-1',
            resourceIdentifier: { in: [API] },
            enabled: true,
          },
        }),
      );
      await expect(
        missingResourceScope(db([]) as never, 'realm-2', [], { clientId: API }),
      ).resolves.toBe(false);
    });

    it('needs no lookup for an empty grant to an explicit resource or an ordinary ID', async () => {
      const prisma = db([]);
      const check = (
        clientId: string,
        scopes: string[],
        resources: string[] = [],
      ) =>
        missingResourceScope(prisma as never, 'realm-1', scopes, {
          clientId,
          resources,
        });
      await expect(check('app', [' ', ''], [API])).resolves.toBe(true);
      await expect(check('app', [])).resolves.toBe(false);
      await expect(check('app', ['profile'])).resolves.toBe(false);
      expect(prisma.client.findMany).not.toHaveBeenCalled();
    });
  });

  describe('resolveResources', () => {
    it("returns the values that name the realm's enabled resource servers", async () => {
      const prisma = db([API]);

      await expect(
        resolveResources(prisma as any, 'realm-1', API),
      ).resolves.toEqual([API]);
      expect(prisma.client.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          resourceIdentifier: { in: [API] },
          enabled: true,
        },
        select: {
          resourceIdentifier: true,
          registrationMetadata: true,
          clientId: true,
        },
      });
    });

    it('does not resolve a previous MCP seed when the switch is off', async () => {
      const env = process.env;
      const prisma = db([]);
      prisma.client.findMany.mockResolvedValue([
        {
          resourceIdentifier: API,
          registrationMetadata: { idenplaneMcp: 'server' },
        },
      ]);
      try {
        process.env = { ...env, MCP_REMOTE_ENABLED: 'false' };
        await expect(
          resolveResources(prisma as never, 'master', API),
        ).rejects.toThrow(InvalidTargetError);
      } finally {
        process.env = env;
      }
    });

    it('asks nothing when the request names no resource', async () => {
      const prisma = db([]);

      await expect(
        resolveResources(prisma as any, 'realm-1', undefined),
      ).resolves.toEqual([]);
      expect(prisma.client.findMany).not.toHaveBeenCalled();
    });

    it('refuses an unknown resource', async () => {
      await expect(
        resolveResources(db([API]) as any, 'realm-1', [API, BILLING]),
      ).rejects.toThrow(`Unknown resource: ${BILLING}`);
    });

    it('refuses a malformed resource without a lookup', async () => {
      const prisma = db([]);

      await expect(
        resolveResources(prisma as any, 'realm-1', 'orders-api'),
      ).rejects.toBeInstanceOf(InvalidTargetError);
      expect(prisma.client.findMany).not.toHaveBeenCalled();
    });
  });

  describe('narrowResources', () => {
    it('keeps what was granted when the request names nothing', () => {
      expect(narrowResources([API, BILLING], [])).toEqual([API, BILLING]);
    });

    it('narrows to what the request names', () => {
      expect(narrowResources([API, BILLING], [BILLING])).toEqual([BILLING]);
    });

    it('takes the request as is when nothing was granted before', () => {
      expect(narrowResources([], [API])).toEqual([API]);
    });

    it('never widens', () => {
      expect(() => narrowResources([API], [BILLING])).toThrow(
        InvalidTargetError,
      );
    });
  });
});
