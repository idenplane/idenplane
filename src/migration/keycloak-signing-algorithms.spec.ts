import {
  keycloakClientSigningAlgorithms,
  keycloakSigningAlgorithms,
} from './keycloak-signing-algorithms.js';
import type { KeycloakRealmExport } from './keycloak-types.js';

const realm = (extra: Partial<KeycloakRealmExport>): KeycloakRealmExport => ({
  realm: 'acme',
  ...extra,
});

describe('Keycloak signing algorithms', () => {
  it('a realm without settings signs with RS256 and needs only its key', () => {
    expect(keycloakSigningAlgorithms(realm({}))).toEqual({
      algorithms: ['RS256'],
      warnings: [],
    });
  });

  it('carries the realm default and the clients’ ES256 and EdDSA over', () => {
    const out = keycloakSigningAlgorithms(
      realm({
        defaultSignatureAlgorithm: 'ES256',
        clients: [
          {
            clientId: 'app',
            attributes: {
              'id.token.signed.response.alg': 'EdDSA',
              'access.token.signed.response.alg': '',
            },
          },
        ],
      }),
    );
    expect(out).toEqual({
      defaultSigningAlg: 'ES256',
      algorithms: ['RS256', 'ES256', 'EdDSA'],
      warnings: [],
    });
  });

  it('reports an algorithm Idenplane does not sign with and keeps the default', () => {
    const out = keycloakSigningAlgorithms(
      realm({ defaultSignatureAlgorithm: 'PS256' }),
    );
    expect(out.defaultSigningAlg).toBeUndefined();
    expect(out.algorithms).toEqual(['RS256']);
    expect(out.warnings).toEqual([
      expect.stringMatching(/defaultSignatureAlgorithm.*PS256.*RS256 is used/),
    ]);
  });

  it("maps a client's attributes, warning about the ones it cannot keep", () => {
    expect(
      keycloakClientSigningAlgorithms({
        clientId: 'app',
        attributes: {
          'id.token.signed.response.alg': 'ES256',
          'access.token.signed.response.alg': 'ES384',
        },
      }),
    ).toEqual({
      idTokenSignedResponseAlg: 'ES256',
      warnings: [
        expect.stringMatching(
          /Client 'app' \(access\.token\.signed\.response\.alg\).*ES384/,
        ),
      ],
    });
    expect(keycloakClientSigningAlgorithms({ clientId: 'plain' })).toEqual({
      warnings: [],
    });
  });
});
