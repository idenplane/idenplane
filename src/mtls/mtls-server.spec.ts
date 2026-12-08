import { isMtlsAliasPath, isMtlsUpgradePath } from './mtls-server.js';

describe('isMtlsUpgradePath', () => {
  it('accepts exactly the allowed path, with or without a query', () => {
    expect(isMtlsUpgradePath('/ws/events', '/ws/events')).toBe(true);
    expect(isMtlsUpgradePath('/ws/events?token=t&realm=r', '/ws/events')).toBe(
      true,
    );
  });

  it.each([
    undefined,
    '',
    'ws/events',
    'https://idp.example/ws/events',
    '/ws/events/',
    '/ws/events/x',
    '/ws/Events',
    '/ws//events',
    '//ws/events',
    '/ws/%65vents',
    '/ws\\events',
    '/ws/./events',
    '/ws/other/../events',
    '/realms/r/protocol/openid-connect/token',
  ])('refuses %j', (url) => {
    expect(isMtlsUpgradePath(url, '/ws/events')).toBe(false);
  });

  it('is not an alias path: the alias list never admits an upgrade', () => {
    expect(isMtlsAliasPath('/ws/events')).toBe(false);
  });
});

describe('isMtlsAliasPath', () => {
  it.each(['mfa/sms', 'mfa/email'])(
    'no longer serves %s, removed with the password grant in 1.0',
    (step) => {
      expect(
        isMtlsAliasPath(`/realms/acme/protocol/openid-connect/${step}`),
      ).toBe(false);
    },
  );

  it('serves the pushed authorization request endpoint', () => {
    expect(
      isMtlsAliasPath('/realms/acme/protocol/openid-connect/ext/par/request'),
    ).toBe(true);
    expect(
      isMtlsAliasPath('/realms/acme/protocol/openid-connect/ext/par/other'),
    ).toBe(false);
  });

  it('does not serve the other MFA paths', () => {
    expect(
      isMtlsAliasPath('/realms/acme/protocol/openid-connect/mfa/totp'),
    ).toBe(false);
  });
});
