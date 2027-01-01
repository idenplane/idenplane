import { MAX_BYTES, parseExitList } from './tor-exit-list.js';

describe('Tor exit list formats', () => {
  const fetched = new Date('2027-01-01T00:30:00Z');

  it('uses UTC publication time, measured exits and relay addresses with an IPv6 policy', () => {
    const list = parseExitList(
      JSON.stringify({
        relays_published: '2027-01-01 00:00:00',
        relays: [
          {
            exit_addresses: ['8.8.8.8', '8.8.4.4', 123],
            or_addresses: ['1.1.1.1:443', '[2620:7::1]:81'],
          },
          {
            or_addresses: ['[2620:07::2]:81', 'bad', null, '1.2.3.4:99999'],
            exit_policy_v6_summary: { accept: ['80'] },
          },
          null,
        ],
      }),
      fetched,
    );
    expect(list.publishedAt).toEqual(new Date('2027-01-01T00:00:00Z'));
    expect(list.addresses).toEqual(
      new Set(['8.8.8.8', '8.8.4.4', '1.1.1.1', '2620:7::2']),
    );
  });

  it('reads comments, bare addresses and TorDNSEL, dropping duplicates and non-public addresses', () => {
    const list = parseExitList(
      [
        '# exits',
        '',
        ' 8.8.8.8 # comment',
        '::ffff:808:808',
        'ExitNode ABCD',
        'ExitAddress 1.1.1.1 2027-01-01 00:00:00',
        'Published 2027-01-01 00:00:00',
        '::ffff:10.0.0.1',
        '2001:db8::1',
        '127.0.0.1',
        '192.0.2.1',
        'invalid',
      ].join('\r\n'),
      fetched,
    );
    expect(list.addresses).toEqual(new Set(['8.8.8.8', '1.1.1.1']));
    expect(list.publishedAt).toEqual(fetched);
  });

  it.each([
    '',
    'bad\n::1',
    '{',
    '{}',
    '{"relays":[{"exit_addresses":["1.1.1.1"]}]}',
    '{"relays_published":"2027-02-30 00:00:00","relays":[]}',
  ])('rejects %s', (text) => {
    expect(() => parseExitList(text, fetched)).toThrow();
  });

  it('rejects oversized input before parsing', () => {
    expect(() =>
      parseExitList('8.8.8.8\n#' + 'x'.repeat(MAX_BYTES), fetched),
    ).toThrow('8 MB');
  });

  it('rejects more than 200,000 addresses', () => {
    const text = Array.from(
      { length: 200_001 },
      (_, i) => `8.${i >> 16}.${(i >> 8) & 255}.${i & 255}`,
    ).join('\n');
    expect(() => parseExitList(text, fetched)).toThrow('Too many');
  });
});
