import {
  NetworkContextService,
  type NetworkContextRecord,
} from './network-context.service.js';

const FIELDS =
  'status,message,country,countryCode,city,lat,lon,as,isp,org,hosting,proxy';

/** A row as Prisma returns it (note `ipReputationScore`, not `ipReputation`). */
const dbRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'nc-1',
  sessionId: 's-1',
  realmId: 'r-1',
  userId: 'u-1',
  ipAddress: '8.8.8.8',
  ipVersion: 4,
  geoCountry: 'Germany',
  geoCity: 'Berlin',
  geoLatitude: 52.52,
  geoLongitude: 13.405,
  asn: 'AS3320',
  isp: 'Deutsche Telekom',
  networkType: null,
  ispCategory: 'ISP',
  isVpn: false,
  isProxy: false,
  isTor: false,
  connectionType: null,
  ipReputationScore: 'GOOD',
  geoVelocity: null,
  isDatacenter: false,
  geoChanged: false,
  geoChangeDetails: null,
  capturedAt: new Date('2026-06-01T10:00:00Z'),
  ...overrides,
});

/** The public (mapped) record shape. */
const ctx = (
  overrides: Partial<NetworkContextRecord> = {},
): NetworkContextRecord => ({
  id: 'nc-1',
  ipAddress: '8.8.8.8',
  geoCountry: 'Germany',
  geoCity: 'Berlin',
  geoLatitude: 52.52,
  geoLongitude: 13.405,
  asn: 'AS3320',
  isp: 'Deutsche Telekom',
  networkType: null,
  ispCategory: 'ISP',
  isVpn: false,
  isProxy: false,
  isTor: false,
  connectionType: null,
  ipReputation: 'GOOD',
  geoVelocity: null,
  isDatacenter: false,
  geoChanged: false,
  capturedAt: new Date('2026-06-01T10:00:00Z'),
  ...overrides,
});

const okResponse = (body: Record<string, unknown>) => ({
  ok: true,
  json: jest.fn().mockResolvedValue(body),
});

describe('NetworkContextService', () => {
  let service: NetworkContextService;
  let prisma: any;
  let fetchMock: jest.Mock;
  const originalFetch = global.fetch;
  const originalProvider = process.env['GEOIP_PROVIDER'];
  const originalKey = process.env['GEOIP_API_KEY'];

  beforeEach(() => {
    prisma = {
      networkContextRecord: {
        create: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
        findUniqueOrThrow: jest.fn(),
      },
    };
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    delete process.env['GEOIP_PROVIDER'];
    delete process.env['GEOIP_API_KEY'];
    service = new NetworkContextService(prisma);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalProvider === undefined) delete process.env['GEOIP_PROVIDER'];
    else process.env['GEOIP_PROVIDER'] = originalProvider;
    if (originalKey === undefined) delete process.env['GEOIP_API_KEY'];
    else process.env['GEOIP_API_KEY'] = originalKey;
  });

  // ── IP lookup ──────────────────────────────────────────────────────────────

  describe('lookupIp', () => {
    it('checks the current Tor list even when the geo-IP answer is cached', async () => {
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockResolvedValue(
        okResponse({ status: 'success', country: 'Germany' }),
      );
      const isTorExit = jest
        .fn()
        .mockReturnValueOnce(false)
        .mockReturnValueOnce(true)
        .mockReturnValueOnce(null);
      service = new NetworkContextService(prisma, { isTorExit } as never);

      const first = await service.lookupIp('8.8.8.8');
      expect(await service.lookupIp('8.8.8.8')).toMatchObject({
        country: 'Germany',
        isTor: true,
      });
      expect((await service.lookupIp('8.8.8.8')).isTor).toBe(false);
      expect(first.isTor).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('checks public addresses with no provider or a failed lookup', async () => {
      const isTorExit = jest.fn().mockReturnValue(true);
      service = new NetworkContextService(prisma, { isTorExit } as never);
      expect((await service.lookupIp('10.1.1.1')).isTor).toBe(false);
      expect(isTorExit).not.toHaveBeenCalled();
      expect((await service.lookupIp('8.8.8.8')).isTor).toBe(true);
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockRejectedValue(new Error('timeout'));
      expect((await service.lookupIp('1.1.1.1')).isTor).toBe(true);
      expect((await service.lookupIp('1.1.1.1')).isTor).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      '127.0.0.1',
      '::1',
      'localhost',
      '10.1.2.3',
      '192.168.1.6',
      '172.16.0.1',
      '172.19.0.1',
      '172.25.3.4',
      '172.31.255.254',
    ])('treats %s as private without any lookup', async (ip) => {
      process.env['GEOIP_PROVIDER'] = 'ip-api';

      const result = await service.lookupIp(ip);

      expect(result).toEqual(
        expect.objectContaining({
          ipAddress: ip,
          networkType: 'PRIVATE',
          ipReputation: 'GOOD',
          country: null,
          isVpn: false,
        }),
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns the private result for an empty address', async () => {
      const result = await service.lookupIp('');
      expect(result.networkType).toBe('PRIVATE');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('looks up a public 172.217.x.x address', async () => {
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockResolvedValue(okResponse({ status: 'success' }));

      const result = await service.lookupIp('172.217.16.142');

      expect(fetchMock).toHaveBeenCalled();
      expect(result.networkType).not.toBe('PRIVATE');
    });

    it('returns UNKNOWN and sends nothing when no geo-IP provider is configured', async () => {
      const result = await service.lookupIp('8.8.8.8');

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result).toEqual(
        expect.objectContaining({
          ipAddress: '8.8.8.8',
          ipVersion: 4,
          networkType: null,
          ipReputation: 'UNKNOWN',
        }),
      );
    });

    it('does not cache the no-provider result', async () => {
      await service.lookupIp('8.8.8.8');

      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockResolvedValue(
        okResponse({ status: 'success', country: 'United States' }),
      );
      const result = await service.lookupIp('8.8.8.8');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result.country).toBe('United States');
    });

    it('returns UNKNOWN for ip-api-pro without an API key', async () => {
      process.env['GEOIP_PROVIDER'] = 'ip-api-pro';
      const result = await service.lookupIp('8.8.8.8');
      expect(result.ipReputation).toBe('UNKNOWN');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('queries ip-api-pro over TLS with the key', async () => {
      process.env['GEOIP_PROVIDER'] = 'ip-api-pro';
      process.env['GEOIP_API_KEY'] = 'k3y';
      fetchMock.mockResolvedValue(okResponse({ status: 'success' }));

      await service.lookupIp('8.8.8.8');

      expect(fetchMock.mock.calls[0][0]).toBe(
        `https://pro.ip-api.com/json/8.8.8.8?fields=${FIELDS}&key=k3y`,
      );
    });

    it('maps a successful ip-api answer and caches it', async () => {
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockResolvedValue(
        okResponse({
          status: 'success',
          country: 'Germany',
          countryCode: 'DE',
          city: 'Berlin',
          lat: 52.52,
          lon: 13.405,
          as: 'AS3320 Deutsche Telekom AG',
          isp: 'Deutsche Telekom AG',
        }),
      );

      const first = await service.lookupIp('8.8.8.8');
      const second = await service.lookupIp('8.8.8.8');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        `http://ip-api.com/json/8.8.8.8?fields=${FIELDS}`,
        expect.objectContaining({ signal: expect.anything() }),
      );
      expect(first).toEqual({
        ipAddress: '8.8.8.8',
        ipVersion: 4,
        country: 'Germany',
        city: 'Berlin',
        latitude: 52.52,
        longitude: 13.405,
        asn: 'AS3320',
        isp: 'Deutsche Telekom AG',
        networkType: null,
        ispCategory: 'ISP',
        isVpn: false,
        isProxy: false,
        isTor: false,
        connectionType: null,
        ipReputation: 'GOOD',
        geoVelocity: null,
        isDatacenter: false,
      });
      expect(second).toBe(first);
    });

    it('nulls out fields missing from the answer and detects IPv6', async () => {
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockResolvedValue(okResponse({ status: 'success' }));

      const result = await service.lookupIp('2001:db8::1');

      expect(result).toEqual(
        expect.objectContaining({
          ipVersion: 6,
          country: null,
          city: null,
          latitude: null,
          longitude: null,
          asn: null,
          isp: null,
          ispCategory: null,
        }),
      );
    });

    it('treats a Tor exit reported by ip-api as a proxy on a hosting network', async () => {
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockResolvedValue(
        okResponse({ status: 'success', proxy: true, hosting: true }),
      );

      const result = await service.lookupIp('203.0.113.8');

      expect(result).toMatchObject({
        networkType: 'PROXY',
        ipReputation: 'SUSPICIOUS',
        isProxy: true,
        isDatacenter: true,
        isVpn: false,
        isTor: false,
      });
      expect(service.evaluateNetworkRisk(ctx(result))).toMatchObject({
        score: 40,
        reason: 'Datacenter IP; Proxy detected; Suspicious ASN reputation',
      });
    });

    it.each([
      [{ proxy: true }, 'PROXY', 'SUSPICIOUS'],
      [{ hosting: true }, 'DATACENTER', 'NEUTRAL'],
      [{}, null, 'GOOD'],
    ])(
      'flags %j as network type %s with reputation %s',
      async (rawFlags, networkType, reputation) => {
        const flags = rawFlags as Record<string, boolean | undefined>;
        process.env['GEOIP_PROVIDER'] = 'ip-api';
        fetchMock.mockResolvedValue(
          okResponse({ status: 'success', ...flags }),
        );

        const result = await service.lookupIp('1.1.1.1');

        expect(result.networkType).toBe(networkType);
        expect(result.ipReputation).toBe(reputation);
        expect(result.isVpn).toBe(false);
        expect(result.isTor).toBe(false);
        expect(result.isProxy).toBe(flags.proxy === true);
        expect(result.isDatacenter).toBe(flags.hosting === true);
      },
    );

    it.each([
      ['Technical University of Munich', 'EDUCATIONAL'],
      ['Springfield College', 'EDUCATIONAL'],
      ['City School Net', 'EDUCATIONAL'],
      ['US Government Network', 'GOVERNMENT'],
      ['GovNet', 'GOVERNMENT'],
      ['Acme Enterprise Fiber', 'ENTERPRISE'],
      ['Business Broadband Ltd', 'ENTERPRISE'],
      ['Comcast Cable', 'ISP'],
    ])('categorises ISP %s as %s', async (isp, category) => {
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockResolvedValue(okResponse({ status: 'success', isp }));

      const result = await service.lookupIp('1.1.1.1');
      expect(result.ispCategory).toBe(category);
    });

    it('caches UNKNOWN when the provider answers with an HTTP error', async () => {
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockResolvedValue({ ok: false, json: jest.fn() });

      const first = await service.lookupIp('8.8.4.4');
      await service.lookupIp('8.8.4.4');

      expect(first.ipReputation).toBe('UNKNOWN');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('caches UNKNOWN when the provider reports status=fail', async () => {
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockResolvedValue(
        okResponse({ status: 'fail', message: 'reserved range' }),
      );

      const first = await service.lookupIp('8.8.4.4');
      await service.lookupIp('8.8.4.4');

      expect(first.ipReputation).toBe('UNKNOWN');
      expect(first.country).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('caches UNKNOWN when the lookup throws (timeout, DNS, ...)', async () => {
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockRejectedValue(new Error('The operation was aborted'));

      const first = await service.lookupIp('8.8.4.4');
      await service.lookupIp('8.8.4.4');

      expect(first.ipReputation).toBe('UNKNOWN');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('evicts the oldest entry once 1000 addresses are cached', async () => {
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockImplementation(() =>
        Promise.resolve(okResponse({ status: 'success' })),
      );

      const ips = Array.from(
        { length: 1001 },
        (_, i) => `8.${Math.floor(i / 256)}.${i % 256}.1`,
      );
      for (const ip of ips) await service.lookupIp(ip);
      expect(fetchMock).toHaveBeenCalledTimes(1001);

      // second-oldest is still cached; the oldest was evicted
      await service.lookupIp(ips[1]);
      expect(fetchMock).toHaveBeenCalledTimes(1001);
      await service.lookupIp(ips[0]);
      expect(fetchMock).toHaveBeenCalledTimes(1002);
    });
  });

  // ── Capture ────────────────────────────────────────────────────────────────

  describe('captureNetworkContext', () => {
    it('fills missing metadata and combines risk flags without overriding the lookup', async () => {
      process.env['GEOIP_PROVIDER'] = 'ip-api';
      fetchMock.mockResolvedValue(
        okResponse({
          status: 'success',
          country: 'Germany',
          as: '',
          proxy: true,
        }),
      );
      prisma.networkContextRecord.create.mockResolvedValue(dbRow());
      prisma.networkContextRecord.findFirst.mockResolvedValue(null);
      await service.captureNetworkContext('s-1', 'r-1', 'u-1', '8.8.8.8', {
        isp: 'Example',
        asn: 'AS1',
        vpnDetected: true,
        proxyDetected: false,
        torExitNode: true,
        datacenter: true,
        country: 'US',
        city: 'Berlin',
        latitude: 0,
        longitude: 13,
      });
      expect(
        prisma.networkContextRecord.create.mock.calls[0][0].data,
      ).toMatchObject({
        isp: 'Example',
        asn: 'AS1',
        isVpn: true,
        isProxy: true,
        isTor: true,
        isDatacenter: true,
        geoCountry: 'Germany',
        geoCity: 'Berlin',
        geoLatitude: 0,
        geoLongitude: 13,
      });
    });

    it('persists the lookup result and returns the mapped record', async () => {
      const created = dbRow({
        ipAddress: '10.0.0.5',
        geoCountry: null,
        geoCity: null,
        geoLatitude: null,
        geoLongitude: null,
        asn: null,
        isp: null,
        networkType: 'PRIVATE',
        ispCategory: null,
      });
      prisma.networkContextRecord.create.mockResolvedValue(created);
      // As in the DB: the newest record of the session is the one just created.
      prisma.networkContextRecord.findFirst.mockResolvedValue(created);

      const result = await service.captureNetworkContext(
        's-1',
        'r-1',
        'u-1',
        '10.0.0.5',
      );

      expect(prisma.networkContextRecord.create).toHaveBeenCalledWith({
        data: {
          sessionId: 's-1',
          realmId: 'r-1',
          userId: 'u-1',
          ipAddress: '10.0.0.5',
          ipVersion: 4,
          geoCountry: null,
          geoCity: null,
          geoLatitude: null,
          geoLongitude: null,
          asn: null,
          isp: null,
          networkType: 'PRIVATE',
          ispCategory: null,
          isVpn: false,
          isProxy: false,
          isTor: false,
          connectionType: null,
          ipReputationScore: 'GOOD',
          geoVelocity: null,
          isDatacenter: false,
          geoChanged: false,
        },
      });
      expect(prisma.networkContextRecord.findFirst).toHaveBeenCalledWith({
        where: { sessionId: 's-1' },
        orderBy: { capturedAt: 'desc' },
      });
      expect(prisma.networkContextRecord.update).not.toHaveBeenCalled();
      expect(result.ipReputation).toBe('GOOD');
      expect(result).not.toHaveProperty('ipReputationScore');
      expect(result).not.toHaveProperty('sessionId');
    });

    it('marks the new record geoChanged when an older record is from another country', async () => {
      const created = dbRow({ id: 'nc-2', geoCountry: 'France' });
      const updated = { ...created, geoChanged: true };
      prisma.networkContextRecord.create.mockResolvedValue(created);
      prisma.networkContextRecord.findFirst.mockResolvedValue(ctx());
      prisma.networkContextRecord.findUniqueOrThrow.mockResolvedValue(updated);

      const result = await service.captureNetworkContext(
        's-1',
        'r-1',
        'u-1',
        '10.0.0.5',
      );

      expect(prisma.networkContextRecord.update).toHaveBeenCalledWith({
        where: { id: 'nc-2' },
        data: { geoChanged: true, geoChangeDetails: expect.any(String) },
      });
      const details = JSON.parse(
        prisma.networkContextRecord.update.mock.calls[0][0].data
          .geoChangeDetails,
      );
      expect(details).toEqual({
        previousCountry: 'Germany',
        previousCity: 'Berlin',
        previousLatitude: 52.52,
        previousLongitude: 13.405,
        newCountry: 'France',
        newCity: 'Berlin',
        newLatitude: 52.52,
        newLongitude: 13.405,
      });
      expect(
        prisma.networkContextRecord.findUniqueOrThrow,
      ).toHaveBeenCalledWith({ where: { id: 'nc-2' } });
      expect(result.id).toBe('nc-2');
      expect(result.geoChanged).toBe(true);
    });

    it('does not mark a change when the older record is from the same place', async () => {
      prisma.networkContextRecord.create.mockResolvedValue(
        dbRow({ id: 'nc-2' }),
      );
      prisma.networkContextRecord.findFirst.mockResolvedValue(ctx());

      const result = await service.captureNetworkContext(
        's-1',
        'r-1',
        'u-1',
        '10.0.0.5',
      );

      expect(prisma.networkContextRecord.update).not.toHaveBeenCalled();
      expect(result.geoChanged).toBe(false);
    });

    it('detects a country change against the previous record (DB-like ordering)', async () => {
      const rows: any[] = [dbRow({ id: 'nc-1', geoCountry: 'Germany' })];
      prisma.networkContextRecord.create.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) => {
          const row = dbRow({
            ...data,
            id: 'nc-2',
            geoCountry: 'France',
            capturedAt: new Date('2026-06-01T11:00:00Z'),
          });
          rows.push(row);
          return Promise.resolve(row);
        },
      );
      prisma.networkContextRecord.findFirst.mockImplementation(() =>
        Promise.resolve(
          [...rows].sort(
            (a, b) => b.capturedAt.getTime() - a.capturedAt.getTime(),
          )[0],
        ),
      );
      prisma.networkContextRecord.findUniqueOrThrow.mockResolvedValue(
        dbRow({ id: 'nc-2', geoChanged: true }),
      );

      await service.captureNetworkContext('s-1', 'r-1', 'u-1', '10.0.0.5');

      expect(prisma.networkContextRecord.update).toHaveBeenCalled();
    });
  });

  // ── Reads ──────────────────────────────────────────────────────────────────

  describe('history reads', () => {
    it('getLastNetworkContext returns null for a session without records', async () => {
      await expect(service.getLastNetworkContext('s-1')).resolves.toBeNull();
    });

    it('getNetworkContextHistory lists the session newest first', async () => {
      const rows = [dbRow()];
      prisma.networkContextRecord.findMany.mockResolvedValue(rows);

      const history = await service.getNetworkContextHistory('s-1');
      // rows are mapped: ipReputationScore -> ipReputation
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ id: 'nc-1', ipReputation: 'GOOD' });
      expect(history[0]).not.toHaveProperty('ipReputationScore');
      expect(prisma.networkContextRecord.findMany).toHaveBeenCalledWith({
        where: { sessionId: 's-1' },
        orderBy: { capturedAt: 'desc' },
      });
    });

    it('getUserNetworkHistory lists the user records since a date', async () => {
      const since = new Date('2026-05-01T00:00:00Z');
      prisma.networkContextRecord.findMany.mockResolvedValue([dbRow()]);
      const history = await service.getUserNetworkHistory('u-1', since);
      expect(history[0]).toMatchObject({ ipReputation: 'GOOD' });
      expect(prisma.networkContextRecord.findMany).toHaveBeenCalledWith({
        where: { userId: 'u-1', capturedAt: { gte: since } },
        orderBy: { capturedAt: 'desc' },
      });
    });
  });

  // ── Geo change ─────────────────────────────────────────────────────────────

  describe('detectGeoChange', () => {
    it('is false when either country is unknown', () => {
      expect(service.detectGeoChange(ctx({ geoCountry: null }), ctx())).toBe(
        false,
      );
      expect(service.detectGeoChange(ctx(), ctx({ geoCountry: null }))).toBe(
        false,
      );
    });

    it('is true for a different country', () => {
      expect(
        service.detectGeoChange(ctx({ geoCountry: 'France' }), ctx()),
      ).toBe(true);
    });

    it('is false for the same city', () => {
      expect(service.detectGeoChange(ctx(), ctx())).toBe(false);
    });

    it('is false when a city is unknown', () => {
      expect(service.detectGeoChange(ctx({ geoCity: null }), ctx())).toBe(
        false,
      );
    });

    it('is true for another city more than 100 km away (Berlin -> Munich)', () => {
      const munich = ctx({
        geoCity: 'Munich',
        geoLatitude: 48.137,
        geoLongitude: 11.575,
      });
      expect(service.detectGeoChange(munich, ctx())).toBe(true);
    });

    it('is false for a neighbouring city under 100 km (Berlin -> Potsdam)', () => {
      const potsdam = ctx({
        geoCity: 'Potsdam',
        geoLatitude: 52.39,
        geoLongitude: 13.064,
      });
      expect(service.detectGeoChange(potsdam, ctx())).toBe(false);
    });
  });

  // ── Risk evaluation ────────────────────────────────────────────────────────

  describe('evaluateNetworkRisk', () => {
    it('reports a clean context as normal under the default policies', () => {
      expect(service.evaluateNetworkRisk(ctx())).toEqual({
        name: 'network_context',
        score: 0,
        weight: 1,
        reason: 'Network context is normal',
        triggered: false,
      });
    });

    it.each([
      ['GOOD', 0],
      ['trusted', 0],
      ['UNKNOWN', 0],
      ['SUSPICIOUS', 20],
      ['BAD', 40],
    ])('reputation %s adds %d points', (ipReputation, score) => {
      expect(service.evaluateNetworkRisk(ctx({ ipReputation })).score).toBe(
        score,
      );
    });

    it('sums TOR, datacenter and proxy indicators when not blocked', () => {
      const signal = service.evaluateNetworkRisk(
        ctx({ isTor: true, isDatacenter: true, isProxy: true }),
      );
      expect(signal.score).toBe(35);
      expect(signal.reason).toBe(
        'TOR exit node; Datacenter IP; Proxy detected',
      );
      expect(signal.triggered).toBe(true);
    });

    it('applies blocking policies, allowed countries and blocked ASNs', () => {
      const policies = {
        allowVPNAcrossCountries: false,
        blockTorNodes: true,
        blockDatacenterIPs: false,
        allowedCountries: ['DE'],
        blockedASNs: ['AS3320'],
      };

      expect(
        service.evaluateNetworkRisk(ctx({ isTor: true }), policies),
      ).toEqual(
        expect.objectContaining({
          score: 50,
          reason: 'TOR exit node detected (blocked by policy)',
        }),
      );

      // blocked ASN 30 + VPN 15; "Germany" is not in ["DE"] -> +20
      const signal = service.evaluateNetworkRisk(
        ctx({ isVpn: true }),
        policies,
      );
      expect(signal.score).toBe(65);
      expect(signal.reason).toBe(
        'Blocked ASN detected; VPN detected in restricted context; Country not allowed: Germany',
      );
    });
  });

  describe('buildNetworkContextData', () => {
    it('returns null for a session without records', async () => {
      await expect(service.buildNetworkContextData('s-1')).resolves.toBeNull();
    });

    it('builds the signal data from the latest stored record', async () => {
      prisma.networkContextRecord.findFirst.mockResolvedValue(
        dbRow({
          ipReputationScore: 'SUSPICIOUS',
          isVpn: true,
          geoLatitude: null,
        }),
      );

      await expect(service.buildNetworkContextData('s-1')).resolves.toEqual({
        ipAddress: '8.8.8.8',
        isp: 'Deutsche Telekom',
        asn: 'AS3320',
        vpnDetected: true,
        proxyDetected: false,
        torExitNode: false,
        datacenter: false,
        asnReputation: 'SUSPICIOUS',
        country: 'Germany',
        city: 'Berlin',
        latitude: null,
        longitude: 13.405,
      });
    });

    it('maps a real Prisma row (ipReputationScore)', async () => {
      prisma.networkContextRecord.findFirst.mockResolvedValue(
        dbRow({ ipReputationScore: 'SUSPICIOUS' }),
      );

      const data = await service.buildNetworkContextData('s-1');
      expect(data!.asnReputation).toBe('SUSPICIOUS');
    });
  });
});
