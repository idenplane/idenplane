import { isOrgPortalPath } from './cookies.js';

describe('isOrgPortalPath', () => {
  it('accepts a page of the realm organization admin portal', () => {
    expect(
      isOrgPortalPath('demo', '/realms/demo/account/organizations/acme'),
    ).toBe(true);
    expect(
      isOrgPortalPath('demo', '/realms/demo/account/organizations/acme/sso'),
    ).toBe(true);
  });

  it('refuses anything else', () => {
    for (const path of [
      undefined,
      42,
      '',
      '/realms/demo/account',
      '/realms/demo/account/organizations',
      '/realms/demox/account/organizations/acme',
      '/realms/other/account/organizations/acme',
      '//evil.example/realms/demo/account/organizations/acme',
      'https://evil.example/realms/demo/account/organizations/acme',
      '/realms/demo/account/organizations//evil.example',
      '/realms/demo/account/organizations/../../../admin',
      '/realms/demo/account/organizations/acme/..',
      '/realms/demo/account/organizations/acme?next=https://evil.example',
      '/realms/demo/account/organizations/acme\\evil',
      '/realms/demo/account/organizations/a b',
      `/realms/demo/account/organizations/${'a'.repeat(600)}`,
    ]) {
      expect(isOrgPortalPath('demo', path)).toBe(false);
    }
  });
});
