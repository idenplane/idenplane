jest.mock('../common/security/safe-http-client.js', () => ({
  safeGet: jest.fn(),
}));
import { Logger } from '@nestjs/common';
import { safeGet } from '../common/security/safe-http-client.js';
import {
  BreachedPasswordService,
  PwnedPasswordsConfigError,
  loadPwnedPasswordsApi,
} from './breached-password.service.js';

// SHA-1("password") = 5BAA6 1E4C9B93F3F0682250B6CF8331B7EE68FD8
const PREFIX = '5BAA6';
const SUFFIX = '1E4C9B93F3F0682250B6CF8331B7EE68FD8';
const FULL_HASH = PREFIX + SUFFIX;

describe('BreachedPasswordService', () => {
  const service = new BreachedPasswordService();
  const get = safeGet as jest.Mock;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    get.mockReset();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => warn.mockRestore());

  const answer = (body: string, statusCode = 200) =>
    get.mockResolvedValue({ statusCode, body });

  it('sends only the 5-character hash prefix, with padding asked for', async () => {
    answer('');

    await service.breachCount('password');

    expect(get).toHaveBeenCalledTimes(1);
    const [url, headers, options] = get.mock.calls[0] as [
      string,
      Record<string, string>,
      {
        timeoutMs: number;
        followRedirects: boolean;
        allowPrivateTargets: boolean;
      },
    ];
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${PREFIX}`);
    expect(url).not.toContain(SUFFIX);
    expect(JSON.stringify(headers)).not.toContain(SUFFIX);
    expect(headers['Add-Padding']).toBe('true');
    expect(options.timeoutMs).toBeLessThanOrEqual(5000);
    expect(options.followRedirects).toBe(false);
    // The public API keeps the strict outbound-address policy.
    expect(options.allowPrivateTargets).toBe(false);
  });

  describe('with PWNED_PASSWORDS_API_URL (a self-hosted mirror)', () => {
    const previous = process.env['PWNED_PASSWORDS_API_URL'];
    afterEach(() => {
      if (previous === undefined) delete process.env['PWNED_PASSWORDS_API_URL'];
      else process.env['PWNED_PASSWORDS_API_URL'] = previous;
    });

    it('asks the mirror, and allows its private address', async () => {
      process.env['PWNED_PASSWORDS_API_URL'] = 'https://hibp.internal/pwned/';
      const mirrored = new BreachedPasswordService();
      answer(`${SUFFIX}:7\r\n`);

      expect(await mirrored.breachCount('password')).toBe(7);
      const [url, , options] = get.mock.calls[0] as [
        string,
        unknown,
        { allowPrivateTargets: boolean },
      ];
      expect(url).toBe(`https://hibp.internal/pwned/range/${PREFIX}`);
      expect(options.allowPrivateTargets).toBe(true);
    });
  });
});

describe('loadPwnedPasswordsApi', () => {
  const load = (value?: string) =>
    loadPwnedPasswordsApi(
      value === undefined ? {} : { PWNED_PASSWORDS_API_URL: value },
    );

  it('defaults to the public API, with the strict address policy', () => {
    expect(load()).toEqual({
      baseUrl: 'https://api.pwnedpasswords.com',
      operatorConfigured: false,
    });
    expect(load('  ').operatorConfigured).toBe(false);
  });

  it('accepts an https mirror, without a trailing slash', () => {
    expect(load('https://mirror.example.com/hibp/')).toEqual({
      baseUrl: 'https://mirror.example.com/hibp',
      operatorConfigured: true,
    });
  });

  it('accepts plain http only on localhost', () => {
    expect(load('http://localhost:8080').baseUrl).toBe('http://localhost:8080');
    expect(load('http://127.0.0.1:8080').operatorConfigured).toBe(true);
    expect(load('http://[::1]:8080').operatorConfigured).toBe(true);
    expect(() => load('http://mirror.example.com')).toThrow(
      PwnedPasswordsConfigError,
    );
  });

  it.each([
    'not a url',
    'ftp://mirror.example.com',
    'https://user:pass@mirror.example.com',
    'https://mirror.example.com/?key=1',
    'https://mirror.example.com/#x',
  ])('refuses %s', (value) => {
    expect(() => load(value)).toThrow(PwnedPasswordsConfigError);
  });
});

describe('BreachedPasswordService (default API)', () => {
  const service = new BreachedPasswordService();
  const get = safeGet as jest.Mock;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    get.mockReset();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => warn.mockRestore());

  const answer = (body: string, statusCode = 200) =>
    get.mockResolvedValue({ statusCode, body });

  it('returns the count of the matching suffix', async () => {
    answer(
      [
        '0018A45C4D1DEF81644B54AB7F969B88D65:10',
        `${SUFFIX}:9659365`,
        '00D4F6E8FA6EECAD2A3AA415EEC418D38EC:2',
      ].join('\r\n'),
    );

    expect(await service.breachCount('password')).toBe(9659365);
  });

  it('returns 0 when the suffix is not in the range', async () => {
    answer('0018A45C4D1DEF81644B54AB7F969B88D65:10\r\n');

    expect(await service.breachCount('password')).toBe(0);
  });

  it('treats a padding entry (count 0) as not breached', async () => {
    answer(`${SUFFIX}:0\r\n`);

    expect(await service.breachCount('password')).toBe(0);
  });

  it('returns null and logs a warning without the hash when the API fails', async () => {
    get.mockRejectedValue(new Error('This operation was aborted'));

    expect(await service.breachCount('password')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain('This operation was aborted');
    expect(message).not.toContain(PREFIX);
    expect(message).not.toContain(FULL_HASH);
  });

  it('returns null on a non-200 answer', async () => {
    answer('rate limited', 429);

    expect(await service.breachCount('password')).toBeNull();
    expect(warn).toHaveBeenCalled();
  });
});
