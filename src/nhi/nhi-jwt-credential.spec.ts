import { generateKeyPairSync } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { assertNoJwtKeys, jwtCredentialKeys } from './nhi-jwt-credential.js';

describe('JWT credential keys', () => {
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const publicKeyPem = ec.publicKey
    .export({ type: 'spki', format: 'pem' })
    .toString();
  const privateKeyPem = ec.privateKey
    .export({ type: 'pkcs8', format: 'pem' })
    .toString();
  const jwk = { ...ec.publicKey.export({ format: 'jwk' }), kid: 'k1' };

  it('stores an inline JWK Set as given', () => {
    expect(jwtCredentialKeys({ jwks: { keys: [jwk] } })).toEqual({
      jwks: { keys: [jwk] },
    });
  });

  it('stores a PEM public key as a one-key JWK Set', () => {
    const { jwks } = jwtCredentialKeys({ publicKeyPem }) as {
      jwks: { keys: Record<string, unknown>[] };
    };
    expect(jwks.keys).toHaveLength(1);
    expect(jwks.keys[0]).toMatchObject({
      kty: 'EC',
      crv: 'P-256',
      x: jwk.x,
      y: jwk.y,
      use: 'sig',
    });
    expect(jwks.keys[0]).not.toHaveProperty('d');
  });

  it('stores an https jwksUri', () => {
    expect(
      jwtCredentialKeys({ jwksUri: 'https://workload.example.com/jwks' }),
    ).toEqual({ jwksUri: 'https://workload.example.com/jwks' });
  });

  it.each([
    ['none of the three', {}],
    [
      'two of them',
      { jwks: { keys: [jwk] }, jwksUri: 'https://workload.example.com/jwks' },
    ],
    ['a private key PEM', { publicKeyPem: privateKeyPem }],
    ['a PEM that is no key', { publicKeyPem: '-----BEGIN PUBLIC KEY-----' }],
    ['a JWK Set with a private key', { jwks: { keys: [{ ...jwk, d: 'x' }] } }],
    ['an empty JWK Set', { jwks: { keys: [] } }],
    ['an http jwksUri', { jwksUri: 'http://workload.example.com/jwks' }],
    [
      'an algorithm that is not RS256, PS256 or ES256',
      { jwks: { keys: [jwk] }, jwtSigningAlgorithm: 'HS256' },
    ],
  ])('refuses %s', (_n, dto) => {
    expect(() => jwtCredentialKeys(dto)).toThrow(BadRequestException);
  });

  it('refuses the key fields on another credential type', () => {
    expect(() => assertNoJwtKeys({ publicKeyPem })).toThrow(
      /publicKeyPem is only for JWT credentials/,
    );
    expect(() =>
      assertNoJwtKeys({ jwks: {}, jwksUri: 'https://x.example' }),
    ).toThrow(/jwks, jwksUri are only for JWT credentials/);
    expect(() => assertNoJwtKeys({})).not.toThrow();
  });
});
