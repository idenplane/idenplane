import { BlockList, isIP } from 'node:net';
import { normalizeIp } from '../mtls/cidr.js';

/**
 * The extension grant (RFC 6749 §4.5) that exchanges a service account's API
 * key for a short-lived access token at the realm's token endpoint. The key
 * goes in the `api_key` form parameter.
 */
export const API_KEY_GRANT_TYPE =
  'urn:idenplane:params:oauth:grant-type:api-key';

/**
 * The `sub` (and `client_id`/`azp`) of a token issued for a service account's
 * API key. Prefixed so a resource server can tell it from a user id or an
 * OAuth client id, which are bare UUIDs in the same realm.
 */
export function serviceAccountSubject(serviceAccountId: string): string {
  return `${SERVICE_ACCOUNT_SUBJECT_PREFIX}${serviceAccountId}`;
}

const SERVICE_ACCOUNT_SUBJECT_PREFIX = 'service-account:';

/** The service account id of a {@link serviceAccountSubject}, or `null` for any other `sub`. */
export function serviceAccountIdOfSubject(sub: unknown): string | null {
  if (
    typeof sub !== 'string' ||
    !sub.startsWith(SERVICE_ACCOUNT_SUBJECT_PREFIX)
  ) {
    return null;
  }
  const id = sub.slice(SERVICE_ACCOUNT_SUBJECT_PREFIX.length);
  return id === '' ? null : id;
}

export type ApiKeyRejection =
  /** Unknown, revoked or expired key, disabled account, or another realm. */
  | 'invalid_key'
  | 'ip_not_allowed'
  | 'rate_limited'
  | 'daily_quota_exceeded'
  | 'monthly_quota_exceeded';

/**
 * Why an API key was refused. A rate limit or quota carries what the
 * `Retry-After` and `X-RateLimit-*` headers of the 429 say.
 */
export class ApiKeyRejectedError extends Error {
  constructor(
    readonly reason: ApiKeyRejection,
    message: string,
    readonly limit?: {
      max: number;
      /** Seconds until a retry can succeed (`Retry-After`). */
      retryAfterSeconds?: number;
      /** `X-RateLimit-Reset`: the period the quota resets with. */
      reset?: 'daily' | 'monthly';
    },
  ) {
    super(message);
  }

  /** True for a rate limit or a quota: the key is valid, just used up. */
  get throttled(): boolean {
    return this.limit !== undefined;
  }

  /** The response headers of a throttled key, empty otherwise. */
  get headers(): Record<string, string> {
    if (!this.limit) return {};
    return {
      'X-RateLimit-Limit': String(this.limit.max),
      'X-RateLimit-Remaining': '0',
      ...(this.limit.reset ? { 'X-RateLimit-Reset': this.limit.reset } : {}),
    };
  }
}

/**
 * True when `ip` is one of `ranges`: exact addresses or CIDR blocks, IPv4 or
 * IPv6. An IPv4-mapped IPv6 address (`::ffff:10.0.0.1`, how a dual-stack
 * socket reports an IPv4 peer) matches its IPv4 form. An entry that is not an
 * address or block matches nothing, so a typo denies rather than allows.
 */
export function ipInRanges(
  ip: string | undefined,
  ranges: readonly string[],
): boolean {
  if (!ip) return false;
  const address = normalizeIp(ip);
  const family = isIP(address);
  if (family === 0) return false;
  const type = family === 4 ? 'ipv4' : 'ipv6';
  const list = new BlockList();
  for (const raw of ranges) {
    const range = parseIpRange(raw);
    if (!range) continue;
    if (range.prefix === undefined) {
      list.addAddress(range.base, range.type);
    } else {
      list.addSubnet(range.base, range.prefix, range.type);
    }
  }
  return list.check(address, type);
}

/**
 * True when `value` is an entry {@link ipInRanges} can use: an IPv4 or IPv6
 * address, or a CIDR block (`10.0.0.0/8`, `2001:db8::/32`). The admin API
 * refuses any other entry, since it would match nothing.
 */
export function isIpRange(value: unknown): boolean {
  return typeof value === 'string' && parseIpRange(value) !== null;
}

function parseIpRange(raw: string): {
  base: string;
  type: 'ipv4' | 'ipv6';
  prefix?: number;
} | null {
  const range = raw.trim();
  // A zone id (fe80::1%eth0) names an interface, not a network.
  if (range.includes('%')) return null;
  const slash = range.indexOf('/');
  const base = normalizeIp(slash === -1 ? range : range.slice(0, slash));
  const family = isIP(base);
  if (family === 0) return null;
  const type = family === 4 ? 'ipv4' : 'ipv6';
  if (slash === -1) return { base, type };
  const prefixText = range.slice(slash + 1);
  const prefix = Number(prefixText);
  if (!/^\d{1,3}$/.test(prefixText) || prefix > (family === 4 ? 32 : 128)) {
    return null;
  }
  return { base, type, prefix };
}
