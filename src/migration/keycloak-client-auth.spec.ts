import { createHash, createPublicKey } from 'node:crypto';
import { exportJWK, generateKeyPair } from 'jose';
import { issue } from '../client-auth/__mocks__/test-pki.js';
import { keycloakClientAuth } from './keycloak-client-auth.js';
import type { KeycloakClient } from './keycloak-types.js';

const jwtClient = (attributes: Record<string, string>): KeycloakClient => ({
  clientId: 'svc',
  clientAuthenticatorType: 'client-jwt',
  secret: 'kc-secret',
  attributes,
});

describe('keycloakClientAuth', () => {
  it('keeps the secret of an ordinary or public client', () => {
    expect(keycloakClientAuth({ clientId: 'a', secret: 's' })).toEqual({
      keepSecret: true,
    });
    expect(
      keycloakClientAuth({
        clientId: 'a',
        clientAuthenticatorType: 'client-secret',
      }),
    ).toEqual({ keepSecret: true });
    expect(
      keycloakClientAuth({
        clientId: 'spa',
        publicClient: true,
        clientAuthenticatorType: 'client-jwt',
      }),
    ).toEqual({ keepSecret: true });
  });

  it('maps a JWKS URL', () => {
    expect(
      keycloakClientAuth(
        jwtClient({
          'use.jwks.url': 'true',
          'jwks.url': 'https://svc.example.com/jwks',
        }),
      ),
    ).toEqual({
      tokenEndpointAuthMethod: 'private_key_jwt',
      jwksUri: 'https://svc.example.com/jwks',
      keepSecret: false,
    });
  });

  it('maps an inline JWKS string', async () => {
    const jwk = await exportJWK(
      (await generateKeyPair('ES256', { extractable: true })).publicKey,
    );
    const result = keycloakClientAuth(
      jwtClient({
        'use.jwks.string': 'true',
        'jwks.string': JSON.stringify({ keys: [{ ...jwk, kid: 'k' }] }),
      }),
    );
    expect(result).toMatchObject({
      tokenEndpointAuthMethod: 'private_key_jwt',
      jwks: { keys: [{ kid: 'k', crv: 'P-256' }] },
      keepSecret: false,
    });
  });

  it('maps the key of jwt.credential.certificate, with Keycloak’s kid', async () => {
    const { pem } = await issue({ cn: 'svc' });
    const base64 = pem
      .replace(/-----(BEGIN|END) CERTIFICATE-----/g, '')
      .replace(/\s+/g, '');
    const result = keycloakClientAuth(
      jwtClient({
        'use.jwks.url': 'false',
        'jwt.credential.certificate': base64,
      }),
    );
    const spki = createPublicKey(pem).export({ type: 'spki', format: 'der' });
    expect(result).toMatchObject({
      tokenEndpointAuthMethod: 'private_key_jwt',
      keepSecret: false,
      jwks: {
        keys: [
          {
            kty: 'EC',
            crv: 'P-256',
            use: 'sig',
            kid: createHash('sha256').update(spki).digest('base64url'),
          },
        ],
      },
    });
    expect(result.warning).toBeUndefined();
  });

  it.each([
    ['no key material', {}],
    [
      'a JWKS URL that is not https',
      { 'use.jwks.url': 'true', 'jwks.url': 'http://svc.example.com/jwks' },
    ],
    [
      'a JWKS string that is not JSON',
      { 'use.jwks.string': 'true', 'jwks.string': '{' },
    ],
    [
      'a JWKS with a private key',
      {
        'use.jwks.string': 'true',
        'jwks.string': '{"keys":[{"kty":"oct","k":"AA"}]}',
      },
    ],
    [
      'an unreadable certificate',
      { 'jwt.credential.certificate': 'bm90IGEgY2VydA==' },
    ],
  ])('imports without a method, and warns, for %s', (_label, attributes) => {
    const result = keycloakClientAuth(jwtClient(attributes));
    expect(result.tokenEndpointAuthMethod).toBeUndefined();
    expect(result.keepSecret).toBe(false);
    expect(result.warning).toMatch(/Client 'svc' uses Signed JWT/);
  });

  it('keeps the secret of a client-secret-jwt client and warns', () => {
    const result = keycloakClientAuth({
      clientId: 'svc',
      clientAuthenticatorType: 'client-secret-jwt',
    });
    expect(result.keepSecret).toBe(true);
    expect(result.tokenEndpointAuthMethod).toBeUndefined();
    expect(result.warning).toMatch(/client-secret-jwt/);
  });
});
