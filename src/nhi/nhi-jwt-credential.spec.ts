jest.mock('../common/security/safe-http-client.js', () => ({
  safeGet: jest.fn(),
}));
import { generateKeyPairSync } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { safeGet } from '../common/security/safe-http-client.js';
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
  const get = safeGet as jest.Mock;

  beforeEach(() => get.mockReset());

  it('stores an inline JWK Set as given', async () => {
    await expect(jwtCredentialKeys({ jwks: { keys: [jwk] } })).resolves.toEqual(
      { jwks: { keys: [jwk] } },
    );
  });

  it('stores a PEM public key as a one-key JWK Set', async () => {
    const { jwks } = (await jwtCredentialKeys({ publicKeyPem })) as {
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

  it('stores an https jwksUri', async () => {
    await expect(
      jwtCredentialKeys({ jwksUri: 'https://workload.example.com/jwks' }),
    ).resolves.toEqual({ jwksUri: 'https://workload.example.com/jwks' });
  });

  it.each([
    ['none of them', {}],
    [
      'two of them',
      { jwks: { keys: [jwk] }, jwksUri: 'https://workload.example.com/jwks' },
    ],
    [
      'jwksFromIssuer with a jwksUri',
      {
        jwksFromIssuer: true,
        jwtIssuer: 'https://oidc.example.com',
        jwksUri: 'https://workload.example.com/jwks',
      },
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
    [
      'a jwtSubject without a jwtIssuer',
      { jwks: { keys: [jwk] }, jwtSubject: 'system:serviceaccount:ns:app' },
    ],
    ['jwksFromIssuer without a jwtIssuer', { jwksFromIssuer: true }],
    [
      'jwksFromIssuer with an http jwtIssuer',
      { jwksFromIssuer: true, jwtIssuer: 'http://oidc.example.com' },
    ],
  ])('refuses %s', async (_n, dto) => {
    await expect(jwtCredentialKeys(dto)).rejects.toThrow(BadRequestException);
    expect(get).not.toHaveBeenCalled();
  });

  it('refuses the JWT-only fields on another credential type', () => {
    expect(() => assertNoJwtKeys({ publicKeyPem })).toThrow(
      /publicKeyPem is only for JWT credentials/,
    );
    expect(() =>
      assertNoJwtKeys({ jwks: {}, jwksUri: 'https://x.example' }),
    ).toThrow(/jwks, jwksUri are only for JWT credentials/);
    expect(() =>
      assertNoJwtKeys({ jwtSubject: 'x', jwtMaxAssertionLifetime: 3600 }),
    ).toThrow(/jwtSubject, jwtMaxAssertionLifetime are only for JWT/);
    expect(() => assertNoJwtKeys({ jwksFromIssuer: true })).toThrow(
      /jwksFromIssuer is only for JWT credentials/,
    );
    expect(() => assertNoJwtKeys({})).not.toThrow();
  });

  describe('jwksFromIssuer (OpenID Connect discovery)', () => {
    const issuer = 'https://oidc.eks.example.com/id/ABC';
    const discovered = (config: unknown, statusCode = 200) =>
      get.mockResolvedValueOnce({ statusCode, body: JSON.stringify(config) });

    it("stores the issuer's jwks_uri, read from its openid-configuration", async () => {
      discovered({ issuer, jwks_uri: `${issuer}/keys` });
      await expect(
        jwtCredentialKeys({ jwksFromIssuer: true, jwtIssuer: issuer }),
      ).resolves.toEqual({ jwksUri: `${issuer}/keys` });
      expect(get).toHaveBeenCalledWith(
        `${issuer}/.well-known/openid-configuration`,
        expect.any(Object),
        expect.objectContaining({ maxBytes: expect.any(Number) }),
      );
    });

    it.each([
      [
        'another issuer',
        {
          issuer: 'https://evil.example.com',
          jwks_uri: 'https://evil.example.com/keys',
        },
      ],
      ['no jwks_uri', { issuer }],
      [
        'an http jwks_uri',
        { issuer, jwks_uri: 'http://oidc.example.com/keys' },
      ],
      ['not an object', ['x']],
    ])('refuses a configuration with %s', async (_n, config) => {
      discovered(config);
      await expect(
        jwtCredentialKeys({ jwksFromIssuer: true, jwtIssuer: issuer }),
      ).rejects.toThrow(BadRequestException);
    });

    it('refuses when the configuration cannot be fetched', async () => {
      discovered({}, 404);
      await expect(
        jwtCredentialKeys({ jwksFromIssuer: true, jwtIssuer: issuer }),
      ).rejects.toThrow(/answered HTTP 404/);
      get.mockRejectedValueOnce(new Error('private address refused'));
      await expect(
        jwtCredentialKeys({ jwksFromIssuer: true, jwtIssuer: issuer }),
      ).rejects.toThrow(/private address refused/);
    });
  });
});
