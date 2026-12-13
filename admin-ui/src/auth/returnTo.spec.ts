import { describe, expect, it } from 'vitest';
import { consoleReturnPath, loginPath } from './returnTo';

describe('Admin sign-in destination', () => {
  it('keeps the console path, query and fragment through a login redirect', () => {
    const destination = '/console/realms/acme/users/user-1?tab=profile#email';
    const url = new URL(loginPath(destination), window.location.origin);
    expect(url.pathname).toBe('/console/login');
    expect(consoleReturnPath(url.searchParams.get('returnTo'))).toBe(destination);
  });

  it.each([
    '//example.com/console/',
    'https://example.com/console/',
    '/console/../realms/master',
    '/console/%2e%2e/realms/master',
    '/console/\\example.com/',
    '/console/login?returnTo=/console/',
    '/console/realms/with a space',
    '/console/realms/with\u0000null',
    '/console/realms/with\ttab',
  ])('refuses %s', (path) => {
    expect(consoleReturnPath(path)).toBe('/console');
  });
});
