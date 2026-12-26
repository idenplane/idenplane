/**
 * One geo-IP lookup for every caller (impossible travel, network context,
 * sign-in locations), whichever provider the operator chose with
 * `GEOIP_PROVIDER`:
 *
 * - `none` (default): no lookup; the answer is `null`.
 * - `ip-api` / `ip-api-pro`: the address is sent to ip-api (see ip-api.ts).
 * - `maxmind`: a local MaxMind database (GeoLite2 or GeoIP2) is read; the
 *   address never leaves the server.
 *
 * Both providers return the network number as `asn` (e.g. `AS15169`).
 * `status: 'fail'` means the provider knows nothing about the address.
 * A thrown error means the lookup itself failed.
 */
import { geoIpProvider, ipApiUrl } from './ip-api.js';
import { maxmindLookup } from './maxmind.js';

export interface GeoIpAnswer {
  status: string;
  message?: string;
  country?: string;
  countryCode?: string;
  city?: string;
  lat?: number;
  lon?: number;
  asn?: string | null;
  isp?: string;
  org?: string;
  hosting?: boolean;
  proxy?: boolean;
}

type IpApiResponse = Omit<GeoIpAnswer, 'asn'> & { as?: unknown };

const TIMEOUT_MS = 3_000;

/** Keep the first token of ip-api's `as` field, e.g. AS15169 in "AS15169 Google Inc." */
function ipApiAsn(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return /^AS\d+(?=\s|$)/.exec(value)?.[0] ?? null;
}

/**
 * Looks `ip` up with the chosen provider. `fields` is ip-api's field list
 * (MaxMind returns what its databases hold, whatever is asked). Returns
 * `null` when no provider is chosen or configured.
 */
export async function geoLookup(
  ip: string,
  fields: string,
): Promise<GeoIpAnswer | null> {
  if (geoIpProvider() === 'maxmind') return maxmindLookup(ip);

  const url = ipApiUrl(ip, fields);
  if (!url) return null;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) return { status: 'fail' };
  const { as: network, ...answer } = (await response.json()) as IpApiResponse;
  return { ...answer, asn: ipApiAsn(network) };
}
