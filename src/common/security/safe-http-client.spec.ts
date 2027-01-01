jest.mock('node:dns/promises', () => ({ lookup: jest.fn() }));

import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { lookup } from 'node:dns/promises';
import {
  assertNotLinkLocalTarget,
  resolveSafeHost,
  resolveSafeTarget,
  postBackchannelLogout,
  safeGet,
  safePost,
  SsrfBlockedError,
} from './safe-http-client.js';

const mockLookup = lookup as unknown as jest.Mock;

describe('safePost / safeGet redirects', () => {
  let server: Server;
  let base: string;
  let received: IncomingHttpHeaders;
  const previous = process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'];

  beforeAll(async () => {
    // A loopback receiver: an IP literal, so no DNS lookup is involved.
    process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'] = 'true';
    server = createServer((req, res) => {
      received = req.headers;
      if (req.url === '/moved') {
        res.writeHead(302, { Location: '/final' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`at ${req.url}`);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previous === undefined)
      delete process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'];
    else process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'] = previous;
  });

  it('follows a re-validated redirect by default', async () => {
    await expect(safePost(`${base}/moved`, '{}', {})).resolves.toEqual({
      statusCode: 200,
      body: 'at /final',
    });
    await expect(safeGet(`${base}/moved`)).resolves.toEqual({
      statusCode: 200,
      body: 'at /final',
    });
  });

  it('sends the length of the body, never a chunked body', async () => {
    const body = '{"name":"عمر"}'; // longer in bytes than in characters
    for (const send of [
      () => safePost(`${base}/moved`, body, {}),
      () => postBackchannelLogout(`${base}/ok`, body),
    ]) {
      await send();
      expect(received['content-length']).toBe(String(Buffer.byteLength(body)));
      expect(received['transfer-encoding']).toBeUndefined();
    }
    await safeGet(`${base}/ok`);
    expect(received['content-length']).toBeUndefined();
  });

  it('refuses a redirect when followRedirects is false', async () => {
    await expect(
      safePost(`${base}/moved`, '{}', {}, { followRedirects: false }),
    ).rejects.toThrow('redirects are not followed');
    await expect(
      safeGet(`${base}/moved`, {}, { followRedirects: false }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(
      safePost(`${base}/ok`, '{}', {}, { followRedirects: false }),
    ).resolves.toEqual({ statusCode: 200, body: 'at /ok' });
  });

  it('refuses a private target unless private targets are allowed', async () => {
    process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'] = 'false';
    try {
      await expect(safePost(`${base}/ok`, '{}', {})).rejects.toBeInstanceOf(
        SsrfBlockedError,
      );
    } finally {
      process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'] = 'true';
    }
  });
});

describe('assertNotLinkLocalTarget', () => {
  beforeEach(() => mockLookup.mockReset());

  it.each([
    'http://169.254.169.254/latest/meta-data/',
    'http://[fd00:ec2::254]/latest',
    'http://[fe80::1]/logout',
    'http://[::ffff:169.254.169.254]/',
    // The URL parser normalises a decimal IPv4 host to dotted form.
    'http://2852039166/',
  ])('refuses %s without a DNS lookup', async (url) => {
    await expect(assertNotLinkLocalTarget(url)).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
    expect(mockLookup).not.toHaveBeenCalled();
  });

  it.each([
    'http://10.0.0.5:8080/backchannel',
    'http://127.0.0.1:3001/logout',
    'https://[::1]/logout',
    'https://203.0.114.10/logout',
  ])('allows private, loopback and public addresses: %s', async (url) => {
    await expect(assertNotLinkLocalTarget(url)).resolves.toBeUndefined();
  });

  it('refuses a name that resolves to a metadata address, among others', async () => {
    mockLookup.mockResolvedValue([
      { address: '10.0.0.7', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ]);

    await expect(
      assertNotLinkLocalTarget('http://metadata.google.internal/'),
    ).rejects.toThrow('link-local or cloud-metadata');
    expect(mockLookup).toHaveBeenCalledWith('metadata.google.internal', {
      all: true,
      verbatim: true,
    });
  });

  it('allows a name that resolves to an internal service', async () => {
    mockLookup.mockResolvedValue([{ address: '172.18.0.4', family: 4 }]);

    await expect(
      assertNotLinkLocalTarget('http://app.internal:8080/bc-logout'),
    ).resolves.toBeUndefined();
  });

  it('fails when the name does not resolve', async () => {
    mockLookup.mockRejectedValue(new Error('ENOTFOUND'));

    await expect(
      assertNotLinkLocalTarget('http://nowhere.invalid/'),
    ).rejects.toThrow('DNS resolution failed');
  });

  it.each(['ftp://example.com/x', 'file:///etc/passwd', 'not a url'])(
    'refuses %s: not an http(s) URL',
    async (url) => {
      await expect(assertNotLinkLocalTarget(url)).rejects.toThrow(
        'not an http(s) URL',
      );
    },
  );
});

describe('resolveSafeHost / resolveSafeTarget: the outbound-address policy', () => {
  const previous = process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'];
  beforeEach(() => mockLookup.mockReset());
  afterEach(() => {
    if (previous === undefined)
      delete process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'];
    else process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'] = previous;
  });

  describe('by default (public addresses only)', () => {
    beforeEach(() => delete process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS']);

    it.each(['10.0.0.5', '127.0.0.1', '169.254.169.254', 'localhost', '[::1]'])(
      'refuses %s without a DNS lookup',
      async (host) => {
        await expect(resolveSafeHost(host)).rejects.toBeInstanceOf(
          SsrfBlockedError,
        );
        expect(mockLookup).not.toHaveBeenCalled();
      },
    );

    it('pins a public literal without a lookup', async () => {
      await expect(resolveSafeHost('203.0.114.10')).resolves.toEqual({
        address: '203.0.114.10',
        family: 4,
      });
      expect(mockLookup).not.toHaveBeenCalled();
    });

    it('pins the first public address a name resolves to', async () => {
      mockLookup.mockResolvedValue([
        { address: '10.0.0.1', family: 4 },
        { address: '2001:db8:1::5', family: 6 },
        { address: '93.184.216.34', family: 4 },
      ]);
      // 2001:db8::/32 is documentation space (blocked), so the IPv4 one wins
      await expect(resolveSafeHost('logs.example.com')).resolves.toEqual({
        address: '93.184.216.34',
        family: 4,
      });
    });
  });

  describe('with WEBHOOK_ALLOW_PRIVATE_TARGETS=true', () => {
    beforeEach(() => (process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS'] = 'true'));

    it.each([
      ['10.0.0.5', 4],
      ['127.0.0.1', 4],
      ['[::1]', 6],
      ['192.168.1.20', 4],
    ])('allows the private address %s', async (host, family) => {
      await expect(resolveSafeHost(host)).resolves.toEqual({
        address: host.replace(/^\[|\]$/g, ''),
        family,
      });
    });

    it.each([
      '169.254.169.254',
      '169.254.170.2',
      'fd00:ec2::254',
      '[fe80::1]',
      '::ffff:169.254.169.254',
      '100.100.100.200',
    ])('still refuses the link-local or metadata address %s', async (host) => {
      await expect(resolveSafeHost(host)).rejects.toBeInstanceOf(
        SsrfBlockedError,
      );
      expect(mockLookup).not.toHaveBeenCalled();
    });

    it('refuses a name that resolves only to a metadata address', async () => {
      mockLookup.mockResolvedValue([{ address: '169.254.169.254', family: 4 }]);
      await expect(
        resolveSafeHost('metadata.google.internal'),
      ).rejects.toBeInstanceOf(SsrfBlockedError);
    });

    it('pins the internal address, not the metadata one, of a name that has both', async () => {
      mockLookup.mockResolvedValue([
        { address: '169.254.169.254', family: 4 },
        { address: '10.0.0.7', family: 4 },
      ]);
      await expect(resolveSafeHost('idp.internal')).resolves.toEqual({
        address: '10.0.0.7',
        family: 4,
      });
    });

    it('refuses a metadata URL for HTTP delivery too', async () => {
      await expect(
        resolveSafeTarget('http://169.254.169.254/latest/meta-data/'),
      ).rejects.toBeInstanceOf(SsrfBlockedError);
    });

    it('still delivers to an internal URL', async () => {
      const t = await resolveSafeTarget('http://10.0.0.5:8080/hook');
      expect(t.pinnedAddress).toBe('10.0.0.5');
      expect(t.url.port).toBe('8080');
    });
  });

  describe('allowPrivate for one operator-configured URL', () => {
    beforeEach(() => delete process.env['WEBHOOK_ALLOW_PRIVATE_TARGETS']);

    it('allows a private address for that call only', async () => {
      const t = await resolveSafeTarget('https://10.0.0.9/range/ABCDE', true);
      expect(t.pinnedAddress).toBe('10.0.0.9');
      // Other callers keep the default policy.
      await expect(
        resolveSafeTarget('https://10.0.0.9/range/ABCDE'),
      ).rejects.toBeInstanceOf(SsrfBlockedError);
    });

    it('still refuses a metadata address', async () => {
      await expect(
        resolveSafeTarget('http://169.254.169.254/latest/', true),
      ).rejects.toBeInstanceOf(SsrfBlockedError);
    });
  });

  it('refuses an empty host', async () => {
    await expect(resolveSafeHost('  ')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
  });

  it('surfaces a DNS failure as a plain error, not a policy refusal', async () => {
    mockLookup.mockRejectedValue(new Error('ENOTFOUND'));
    const err = await resolveSafeHost('nowhere.example').catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SsrfBlockedError);
  });
});
