import { CidrMatcher } from '../../mtls/cidr.js';

/**
 * Addresses that are not routable on the public internet: loopback, RFC 1918
 * private networks, carrier-grade NAT, link-local, and their IPv6
 * counterparts. A geo-IP lookup for one of them means nothing.
 */
const NON_PUBLIC = CidrMatcher.parse(
  [
    '0.0.0.0/8',
    '10.0.0.0/8',
    '100.64.0.0/10',
    '127.0.0.0/8',
    '169.254.0.0/16',
    '172.16.0.0/12',
    '192.168.0.0/16',
    '::1/128',
    'fc00::/7',
    'fe80::/10',
  ].join(','),
);

/** True for 'localhost' and for any address in {@link NON_PUBLIC}. */
export function isPrivateIp(ip: string): boolean {
  return ip === 'localhost' || NON_PUBLIC.contains(ip);
}
