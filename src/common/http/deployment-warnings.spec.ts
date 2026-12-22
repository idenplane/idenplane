import type { Request, Response } from 'express';
import {
  warnIfInsecureBaseUrl,
  warnOnUntrustedForwardedFor,
} from './deployment-warnings.js';

describe('deployment warnings', () => {
  it.each([
    'http://auth.example.com:3000',
    'http://notlocalhost:3000',
    'http://idp.localhost.example.com',
  ])('warns about plain HTTP outside loopback (%s)', (url) => {
    const warn = jest.fn();
    warnIfInsecureBaseUrl(url, { warn });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('TLS is required for sign-in'),
      'Startup',
    );
  });

  it.each([
    undefined,
    'not a URL',
    'https://auth.example.com',
    'http://localhost:3000',
    'http://idp.localhost:3000',
    'http://auth.dev.LOCALHOST',
    'http://127.0.0.1:3000',
    'http://[::1]:3000',
  ])('allows a secure or loopback URL without a warning (%s)', (url) => {
    const warn = jest.fn();
    warnIfInsecureBaseUrl(url, { warn });
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns once on a forwarded request and lets each request proceed', () => {
    const warn = jest.fn();
    const next = jest.fn();
    const middleware = warnOnUntrustedForwardedFor({ warn });
    middleware({ headers: {} } as Request, {} as Response, next);
    expect(warn).not.toHaveBeenCalled();

    const req = { headers: { 'x-forwarded-for': '192.0.2.10' } } as unknown as Request;
    middleware(req, {} as Response, next);
    middleware(req, {} as Response, next);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Set TRUSTED_PROXIES'),
      'Startup',
    );
    expect(next).toHaveBeenCalledTimes(3);
  });
});
