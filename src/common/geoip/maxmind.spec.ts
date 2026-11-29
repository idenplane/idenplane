// The maxmind package is mocked: these tests check what is read and how it
// is mapped, not the database format (the package's own tests do that).
const mockOpen = jest.fn();
jest.mock('maxmind', () => ({ open: (...a: unknown[]) => mockOpen(...a) }), {
  virtual: false,
});

import { ImpossibleTravelService } from '../../risk-assessment/impossible-travel.service.js';
import { NetworkContextService } from '../../continuous-verification/network-context.service.js';
import { maxmindLookup, resetMaxmindReaders } from './maxmind.js';

const LONDON = {
  country: {
    iso_code: 'GB',
    names: { en: 'United Kingdom', de: 'Vereinigtes Königreich' },
  },
  city: { names: { en: 'London' } },
  location: { latitude: 51.5142, longitude: -0.0931 },
};
const ASN = {
  autonomous_system_number: 1221,
  autonomous_system_organization: 'Telstra Pty Ltd',
};

const reader = (table: Record<string, unknown>) => ({
  get: jest.fn((ip: string) => table[ip] ?? null),
});

describe('GEOIP_PROVIDER=maxmind', () => {
  const saved = { ...process.env };
  let fetchMock: jest.Mock;
  let originalFetch: typeof global.fetch;

  beforeEach(() => {
    resetMaxmindReaders();
    mockOpen.mockReset();
    originalFetch = global.fetch;
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof global.fetch;
    process.env['GEOIP_PROVIDER'] = 'maxmind';
    process.env['GEOIP_MAXMIND_CITY_DB'] = '/data/GeoLite2-City.mmdb';
    process.env['GEOIP_MAXMIND_ASN_DB'] = '/data/GeoLite2-ASN.mmdb';
    mockOpen.mockImplementation(async (path: string) =>
      path.endsWith('City.mmdb')
        ? reader({ '81.2.69.142': LONDON })
        : reader({ '81.2.69.142': ASN, '1.128.0.1': ASN }),
    );
  });

  afterEach(() => {
    global.fetch = originalFetch;
    for (const k of [
      'GEOIP_PROVIDER',
      'GEOIP_MAXMIND_CITY_DB',
      'GEOIP_MAXMIND_ASN_DB',
    ]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('maps a City and ASN record to the shared answer', async () => {
    await expect(maxmindLookup('81.2.69.142')).resolves.toEqual({
      status: 'success',
      country: 'United Kingdom',
      countryCode: 'GB',
      city: 'London',
      lat: 51.5142,
      lon: -0.0931,
      asn: 'AS1221',
      isp: 'Telstra Pty Ltd',
      org: 'Telstra Pty Ltd',
    });
  });

  it('answers with what one database knows', async () => {
    await expect(maxmindLookup('1.128.0.1')).resolves.toEqual({
      status: 'success',
      asn: 'AS1221',
      isp: 'Telstra Pty Ltd',
      org: 'Telstra Pty Ltd',
    });
  });

  it('fails for an address the databases do not know, and for a non-address', async () => {
    await expect(maxmindLookup('203.0.113.9')).resolves.toEqual({
      status: 'fail',
    });
    mockOpen.mockImplementation(async () => ({
      get: () => {
        throw new Error('not an IP');
      },
    }));
    resetMaxmindReaders();
    await expect(maxmindLookup('nope')).resolves.toEqual({ status: 'fail' });
  });

  it('opens each database once', async () => {
    await maxmindLookup('81.2.69.142');
    await maxmindLookup('1.128.0.1');
    expect(mockOpen).toHaveBeenCalledTimes(2);
    expect(mockOpen).toHaveBeenCalledWith(
      '/data/GeoLite2-City.mmdb',
      expect.objectContaining({ watchForUpdates: true }),
    );
  });

  it('looks nothing up without a database path, or when it cannot be opened', async () => {
    delete process.env['GEOIP_MAXMIND_CITY_DB'];
    delete process.env['GEOIP_MAXMIND_ASN_DB'];
    await expect(maxmindLookup('81.2.69.142')).resolves.toBeNull();
    expect(mockOpen).not.toHaveBeenCalled();

    process.env['GEOIP_MAXMIND_CITY_DB'] = '/missing.mmdb';
    mockOpen.mockRejectedValue(new Error('ENOENT'));
    await expect(maxmindLookup('81.2.69.142')).resolves.toBeNull();
  });

  it('feeds impossible travel and network context, and sends the address nowhere', async () => {
    const travel = new ImpossibleTravelService({} as never);
    const network = new NetworkContextService({} as never);

    await expect(travel.lookupCoords('81.2.69.142')).resolves.toEqual({
      lat: 51.5142,
      lon: -0.0931,
    });
    await expect(travel.lookupLocation('81.2.69.142')).resolves.toBe(
      'London, United Kingdom',
    );
    const ctx = await network.lookupIp('81.2.69.142');
    expect(ctx).toMatchObject({
      country: 'United Kingdom',
      city: 'London',
      asn: 'AS1221',
      isp: 'Telstra Pty Ltd',
      isVpn: false,
      isTor: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
