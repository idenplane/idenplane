import {
  InvalidTargetError,
  isResourceUri,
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

  describe('resolveResources', () => {
    const db = (known: string[]) => ({
      client: {
        findMany: jest
          .fn()
          .mockResolvedValue(known.map((r) => ({ resourceIdentifier: r }))),
      },
    });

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
