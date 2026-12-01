import { exportJWK, generateKeyPair, type JWK } from 'jose';
import { clientJwksProblem, clientJwksUriProblem } from './client-jwks.js';

describe('clientJwksProblem', () => {
  let rsa: JWK;
  let ec: JWK;
  let rsaPrivate: JWK;

  beforeAll(async () => {
    const r = await generateKeyPair('RS256', { extractable: true });
    rsa = await exportJWK(r.publicKey);
    rsaPrivate = await exportJWK(r.privateKey);
    ec = await exportJWK(
      (await generateKeyPair('ES256', { extractable: true })).publicKey,
    );
  });

  it('accepts public RSA and P-256 signing keys', () => {
    expect(
      clientJwksProblem({
        keys: [
          { ...rsa, kid: 'r', use: 'sig', alg: 'PS256' },
          { ...ec, kid: 'e', alg: 'ES256' },
        ],
      }),
    ).toBeUndefined();
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['no keys member', { foo: 1 }],
    ['an empty set', { keys: [] }],
  ])('refuses %s', (_label, value) => {
    expect(clientJwksProblem(value)).toMatch(/jwks/);
  });

  it('refuses a private key', () => {
    expect(clientJwksProblem({ keys: [rsaPrivate] })).toMatch(
      /public key; remove d/,
    );
  });

  it('refuses a symmetric key', () => {
    expect(
      clientJwksProblem({ keys: [{ kty: 'oct', k: 'c2VjcmV0' }] }),
    ).toMatch(/public key; remove k/);
  });

  it('refuses an encryption key and a disallowed alg', () => {
    expect(clientJwksProblem({ keys: [{ ...rsa, use: 'enc' }] })).toMatch(
      /use must be "sig"/,
    );
    expect(clientJwksProblem({ keys: [{ ...rsa, alg: 'RS512' }] })).toMatch(
      /alg must be one of RS256, PS256, ES256/,
    );
    expect(clientJwksProblem({ keys: [{ ...rsa, alg: 'HS256' }] })).toMatch(
      /alg must be one of/,
    );
  });

  it('refuses a short RSA key and other curves', () => {
    expect(
      clientJwksProblem({
        keys: [{ kty: 'RSA', n: 'AQAB'.repeat(10), e: 'AQAB' }],
      }),
    ).toMatch(/at least 2048 bits/);
    expect(clientJwksProblem({ keys: [{ ...ec, crv: 'P-384' }] })).toMatch(
      /P-256/,
    );
    expect(
      clientJwksProblem({ keys: [{ kty: 'OKP', crv: 'Ed25519', x: 'AA' }] }),
    ).toMatch(/kty must be "RSA" or "EC"/);
  });

  it('refuses a duplicate kid, too many keys and an oversized set', () => {
    expect(
      clientJwksProblem({
        keys: [
          { ...rsa, kid: 'a' },
          { ...ec, kid: 'a' },
        ],
      }),
    ).toMatch(/used twice/);
    expect(clientJwksProblem({ keys: Array(21).fill(ec) })).toMatch(
      /at most 20 keys/,
    );
    expect(
      clientJwksProblem({ keys: [{ ...ec, x5c: ['A'.repeat(70_000)] }] }),
    ).toMatch(/bytes/);
  });

  it('refuses a non-string kid', () => {
    expect(clientJwksProblem({ keys: [{ ...ec, kid: 5 }] })).toMatch(
      /kid must be a string/,
    );
  });
});

describe('clientJwksUriProblem', () => {
  it.each([
    'https://app.example.com/.well-known/jwks.json',
    'https://app.example.com:8443/keys?v=2',
    'http://localhost:4000/jwks',
    'http://127.0.0.1/jwks',
    'http://[::1]:8080/jwks',
  ])('accepts %s', (value) => {
    expect(clientJwksUriProblem(value)).toBeUndefined();
  });

  it.each([
    ['plain http to a public host', 'http://app.example.com/jwks'],
    ['another scheme', 'ftp://app.example.com/jwks'],
    ['a relative URL', '/jwks'],
    ['credentials', 'https://user:pass@app.example.com/jwks'],
    ['a fragment', 'https://app.example.com/jwks#k'],
    ['whitespace', 'https://app.example.com/ jwks'],
    ['a non-string', 42],
    ['a huge URL', `https://app.example.com/${'a'.repeat(2100)}`],
  ])('refuses %s', (_label, value) => {
    expect(clientJwksUriProblem(value)).toMatch(/jwksUri/);
  });
});
