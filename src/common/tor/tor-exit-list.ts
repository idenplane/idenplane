import { isIP, SocketAddress } from 'node:net';
import { normalizeIp } from '../../mtls/cidr.js';
import { isBlockedIp } from '../security/ip-range-guard.js';

export const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ADDRESSES = 200_000;

export function canonicalAddress(ip: string): string | null {
  const family = isIP(ip);
  if (family === 4) return ip;
  if (!family || ip.includes('%')) return null;
  // SocketAddress also writes mapped addresses with a dotted IPv4 tail.
  return normalizeIp(
    new SocketAddress({ address: ip, family: 'ipv6' }).address,
  );
}

interface Relay {
  exit_addresses?: unknown;
  or_addresses?: unknown;
  exit_policy_v6_summary?: unknown;
}

function readOnionoo(text: string, add: (ip: unknown) => void): Date {
  const data = JSON.parse(text) as {
    relays_published: string;
    relays: Relay[];
  };
  const time = data.relays_published;
  if (
    !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(time) ||
    !Array.isArray(data.relays)
  ) {
    throw new Error('Invalid Onionoo response');
  }
  const publishedAt = new Date(time.replace(' ', 'T') + 'Z');
  if (publishedAt.toISOString().slice(0, 19).replace('T', ' ') !== time) {
    throw new Error('Invalid Onionoo publication time');
  }

  for (const relay of data.relays) {
    if (Array.isArray(relay?.exit_addresses)) {
      for (const ip of relay.exit_addresses) add(ip);
    }
    if (!Array.isArray(relay?.or_addresses)) continue;
    for (const entry of relay.or_addresses) {
      if (typeof entry !== 'string') continue;
      const match = /^(?:\[([^\]]+)\]|([\d.]+)):(\d{1,5})$/.exec(entry);
      if (!match || Number(match[3]) < 1 || Number(match[3]) > 65535) continue;
      // Onionoo measures only IPv4 exits. For IPv6 use the relay's own
      // address only when it also publishes an IPv6 exit policy.
      if (match[2]) add(match[2]);
      else if (relay.exit_policy_v6_summary != null) add(match[1]);
    }
  }
  return publishedAt;
}

export function parseExitList(body: string, fallbackTime: Date) {
  if (Buffer.byteLength(body) > MAX_BYTES)
    throw new Error('Tor exit list exceeds 8 MB');
  const addresses = new Set<string>();
  function add(value: unknown) {
    if (typeof value !== 'string' || isBlockedIp(value)) return;
    const ip = canonicalAddress(value);
    if (ip) addresses.add(ip);
    if (addresses.size > MAX_ADDRESSES)
      throw new Error('Too many Tor exit addresses');
  }

  let publishedAt = fallbackTime;
  const text = body.trimStart();
  if (text.startsWith('{')) {
    publishedAt = readOnionoo(text, add);
  } else {
    for (const line of text.split('\n')) {
      const value = line.split('#', 1)[0].trim();
      if (!value) continue;
      const exit = /^ExitAddress\s+(\S+)\s+\S+\s+\S+$/.exec(value);
      add(exit ? exit[1] : value);
    }
  }
  if (!addresses.size) throw new Error('No public Tor exit addresses');
  return { addresses, publishedAt };
}
