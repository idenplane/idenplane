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
 * The answer has ip-api's shape whatever the provider, so callers read one
 * format. `status: 'fail'` means the provider answered but knows nothing
 * about the address; a thrown error means the lookup itself failed.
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
  asn?: string;
  isp?: string;
  org?: string;
  hosting?: boolean;
  proxy?: boolean;
  vpn?: boolean;
  tor?: boolean;
}

const TIMEOUT_MS = 3_000;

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
  return (await response.json()) as GeoIpAnswer;
}
