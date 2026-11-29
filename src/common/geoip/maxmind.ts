/**
 * Geo-IP from local MaxMind databases (`GEOIP_PROVIDER=maxmind`): the
 * address is looked up in a file on the server and never sent anywhere.
 *
 *   GEOIP_MAXMIND_CITY_DB  path to a City database (GeoLite2-City.mmdb or
 *                          GeoIP2-City.mmdb): country, city, coordinates
 *   GEOIP_MAXMIND_ASN_DB   optional path to an ASN database
 *                          (GeoLite2-ASN.mmdb): the network's AS number and
 *                          organisation
 *
 * GeoLite2 is free with a MaxMind account and licence key; `geoipupdate`
 * keeps the files current. A file replaced on disk is picked up without a
 * restart. MaxMind's databases say nothing about VPNs, proxies, Tor or
 * hosting, so those signals stay unknown with this provider.
 *
 * The `maxmind` package is loaded only when this provider is chosen.
 */
import { Logger } from '@nestjs/common';
import type { GeoIpAnswer } from './geo-lookup.js';

interface MaxmindName {
  names?: Record<string, string>;
}
interface MaxmindCity {
  country?: MaxmindName & { iso_code?: string };
  registered_country?: MaxmindName & { iso_code?: string };
  city?: MaxmindName;
  location?: { latitude?: number; longitude?: number };
}
interface MaxmindAsn {
  autonomous_system_number?: number;
  autonomous_system_organization?: string;
}
interface MaxmindReader<T> {
  get(ip: string): T | null;
}

const logger = new Logger('MaxmindGeoIp');

let loaded:
  | {
      key: string;
      readers: Promise<{
        city: MaxmindReader<MaxmindCity> | null;
        asn: MaxmindReader<MaxmindAsn> | null;
      }>;
    }
  | undefined;

function paths(): { city: string; asn: string } {
  return {
    city: process.env['GEOIP_MAXMIND_CITY_DB']?.trim() ?? '',
    asn: process.env['GEOIP_MAXMIND_ASN_DB']?.trim() ?? '',
  };
}

async function openReader<T>(path: string): Promise<MaxmindReader<T> | null> {
  if (!path) return null;
  try {
    const maxmind = await import('maxmind');
    const open = (maxmind.open ?? maxmind.default.open) as (
      p: string,
      o?: object,
    ) => Promise<MaxmindReader<T>>;
    return await open(path, {
      watchForUpdates: true,
      watchForUpdatesNonPersistent: true,
    });
  } catch (err) {
    // Logged once per path: the reader promise is cached below.
    logger.error(
      `Cannot open the MaxMind database ${path}: ${(err as Error).message}`,
    );
    return null;
  }
}

function readers() {
  const p = paths();
  const key = `${p.city}|${p.asn}`;
  if (!loaded || loaded.key !== key) {
    loaded = {
      key,
      readers: Promise.all([
        openReader<MaxmindCity>(p.city),
        openReader<MaxmindAsn>(p.asn),
      ]).then(([city, asn]) => ({ city, asn })),
    };
  }
  return loaded.readers;
}

/** For tests: forget the opened databases. */
export function resetMaxmindReaders(): void {
  loaded = undefined;
}

/**
 * The answer for `ip` in ip-api's shape, `{ status: 'fail' }` when the
 * databases know nothing about it, or `null` when no database is configured
 * or none could be opened.
 */
export async function maxmindLookup(ip: string): Promise<GeoIpAnswer | null> {
  const { city, asn } = await readers();
  if (!city && !asn) return null;

  let c: MaxmindCity | null;
  let a: MaxmindAsn | null;
  try {
    c = city?.get(ip) ?? null;
    a = asn?.get(ip) ?? null;
  } catch {
    // Not an IP address the database can read.
    return { status: 'fail' };
  }
  if (!c && !a) return { status: 'fail' };

  const country = c?.country ?? c?.registered_country;
  const answer: GeoIpAnswer = { status: 'success' };
  if (country?.names?.['en']) answer.country = country.names['en'];
  if (country?.iso_code) answer.countryCode = country.iso_code;
  if (c?.city?.names?.['en']) answer.city = c.city.names['en'];
  if (typeof c?.location?.latitude === 'number')
    answer.lat = c.location.latitude;
  if (typeof c?.location?.longitude === 'number')
    answer.lon = c.location.longitude;
  if (typeof a?.autonomous_system_number === 'number') {
    answer.asn = `AS${a.autonomous_system_number}`;
  }
  if (a?.autonomous_system_organization) {
    answer.isp = a.autonomous_system_organization;
    answer.org = a.autonomous_system_organization;
  }
  return answer;
}
