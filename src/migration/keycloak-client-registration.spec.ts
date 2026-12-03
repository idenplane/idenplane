import {
  KEYCLOAK_REGISTRATION_POLICY,
  keycloakRegistrationPolicy,
  keycloakTokenExchange,
} from './keycloak-client-registration.js';
import type { KeycloakRealmExport } from './keycloak-types.js';

describe('Keycloak client registration and token exchange import', () => {
  it('maps trusted hosts and allowed client scopes, and keeps registration off', () => {
    const data = {
      realm: 'acme',
      components: {
        [KEYCLOAK_REGISTRATION_POLICY]: [
          {
            name: 'Trusted Hosts',
            providerId: 'trusted-hosts',
            subType: 'anonymous',
            config: {
              'trusted-hosts': [
                'App.Example.com',
                '*.apps.example.com',
                'bad host',
              ],
            },
          },
          {
            name: 'Trusted Hosts',
            providerId: 'trusted-hosts',
            subType: 'authenticated',
            config: { 'trusted-hosts': ['ignored.example.com'] },
          },
          {
            name: 'Allowed Client Scopes',
            providerId: 'allowed-client-templates',
            subType: 'anonymous',
            config: { 'allowed-client-scopes': ['orders:read', 'bad scope'] },
          },
          {
            name: 'Consent Required',
            providerId: 'consent-required',
            subType: 'anonymous',
          },
        ],
      },
    } as unknown as KeycloakRealmExport;

    const policy = keycloakRegistrationPolicy(data);
    expect(policy.settings).toEqual({
      clientRegistrationRedirectHosts: [
        'app.example.com',
        '*.apps.example.com',
      ],
      clientRegistrationScopes: ['orders:read'],
    });
    expect(policy.settings).not.toHaveProperty('clientRegistrationEnabled');
    expect(policy.warning).toContain('stays off');
    expect(policy.warning).toContain('left out: bad host, bad scope');
  });

  it('does nothing for a realm without registration policies', () => {
    expect(keycloakRegistrationPolicy({ realm: 'acme' })).toEqual({
      settings: {},
    });
  });

  it('gives a client with standard token exchange the grant, without audiences', () => {
    const on = keycloakTokenExchange({
      clientId: 'gateway',
      attributes: { 'standard.token.exchange.enabled': 'true' },
    });
    expect(on.grantType).toBe(
      'urn:ietf:params:oauth:grant-type:token-exchange',
    );
    expect(on.warning).toContain('tokenExchangeAudiences');
    expect(keycloakTokenExchange({ clientId: 'web' })).toEqual({});
  });

  it('leaves token exchange off for a public client', () => {
    const res = keycloakTokenExchange({
      clientId: 'spa',
      publicClient: true,
      attributes: { 'standard.token.exchange.enabled': 'true' },
    });
    expect(res.grantType).toBeUndefined();
    expect(res.warning).toContain('public client');
  });
});
