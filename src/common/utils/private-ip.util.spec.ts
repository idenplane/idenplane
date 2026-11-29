import { isPrivateIp } from './private-ip.util';

describe('isPrivateIp', () => {
  it.each([
    'localhost',
    '127.0.0.1',
    '127.8.9.10',
    '10.1.2.3',
    '172.16.0.1',
    '172.20.5.5',
    '172.31.255.255',
    '192.168.1.6',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:10.0.0.1',
  ])('%s is private', (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each([
    // the old startsWith('172.2') matched all of these
    '172.2.3.4',
    '172.200.0.1',
    '172.217.16.142',
    '172.15.255.255',
    '172.32.0.0',
    '8.8.8.8',
    '100.128.0.1',
    '2001:4860:4860::8888',
    '::ffff:8.8.8.8',
    'not-an-ip',
    '',
  ])('%p is not private', (ip) => {
    expect(isPrivateIp(ip)).toBe(false);
  });
});
