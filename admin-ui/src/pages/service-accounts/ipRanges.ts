const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function isIpv6(address: string): boolean {
  if (!address.includes(':') || address.includes('%')) return false;
  try {
    // The URL parser validates IPv6 hosts (RFC 4291 text forms).
    new URL(`http://[${address}]/`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether `entry` is an IPv4 or IPv6 address or CIDR block, as the server
 * accepts in an API key's `allowedIpRanges`. A hint only: the server checks
 * again and refuses an invalid entry with 400.
 */
export function isIpRange(entry: string): boolean {
  const value = entry.trim();
  const slash = value.indexOf('/');
  let base = slash === -1 ? value : value.slice(0, slash);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(base);
  if (mapped) base = mapped[1];
  const v4 = IPV4.test(base);
  if (!v4 && !isIpv6(base)) return false;
  if (slash === -1) return true;
  const prefix = value.slice(slash + 1);
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= (v4 ? 32 : 128);
}

/** One range per line (commas also separate): the entries, and the invalid ones. */
export function parseIpRanges(text: string): { ranges: string[]; invalid: string[] } {
  const ranges = [
    ...new Set(
      text
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  return { ranges, invalid: ranges.filter((r) => !isIpRange(r)) };
}
