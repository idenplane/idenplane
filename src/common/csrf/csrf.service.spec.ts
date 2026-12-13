import { ForbiddenException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CsrfService, HostedCsrfException } from './csrf.service.js';

describe('hosted form CSRF', () => {
  const csrf = new CsrfService();
  const realm = 'acme';
  const cookie = csrf.cookieName(realm);
  const response = () => ({ cookie: jest.fn() }) as unknown as Response;

  it('keeps the first form valid when the browser opens another form', () => {
    const first = response();
    const token = csrf.formToken(realm, {} as Request, first);
    const other = response();
    const req = { cookies: { [cookie]: token } } as unknown as Request;
    expect(csrf.formToken(realm, req, other)).toBe(token);
    expect(other.cookie).not.toHaveBeenCalled();
    expect(() => csrf.assertValid(realm, { _csrf: token }, req)).not.toThrow();
  });

  it('replaces a malformed cookie and rejects repeated token fields', () => {
    const req = { cookies: { [cookie]: 'invalid' } } as unknown as Request;
    const res = response();
    const token = csrf.formToken(realm, req, res);
    expect(res.cookie).toHaveBeenCalledWith(
      cookie,
      token,
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: 'strict',
        path: '/realms/acme',
      }),
    );
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(csrf.validate([token, token], token)).toBe(false);
  });

  it('sends a failed form back to a safe retry URL and leaves JSON as forbidden', () => {
    const form = {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    } as unknown as Request;
    const json = {
      headers: { 'content-type': 'application/json' },
    } as unknown as Request;
    expect(() =>
      csrf.assertValid(realm, {}, form, '/consent', { req: 'a&b' }),
    ).toThrow(HostedCsrfException);
    expect(() => csrf.assertValid(realm, {}, json, '/consent')).toThrow(
      ForbiddenException,
    );
    expect(() => csrf.assertValid(realm, {}, json, '/consent')).not.toThrow(
      HostedCsrfException,
    );
  });
});
