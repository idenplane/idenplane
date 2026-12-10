import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import type { Client } from '@prisma/client';
import { ClientJwksService } from '../client-auth/client-jwks.service.js';
import { RequestObjectService } from './request-object.service.js';

describe('RequestObjectService', () => {
  const now = 1_900_000_000;
  const realm = { name: 'jar' };
  const issuer = `${process.env['BASE_URL'] ?? 'http://localhost:3000'}/realms/${realm.name}`;
  const claims = {
    iss: 'app',
    aud: issuer,
    nbf: now,
    exp: now + 60,
    client_id: 'app',
    response_type: 'code',
    redirect_uri: 'https://app.example/callback',
  };
  let service: RequestObjectService;
  let client: Pick<Client, 'clientId' | 'jwks' | 'jwksUri'>;
  let privateKey: CryptoKey;

  beforeAll(async () => {
    const pair = await generateKeyPair('PS256', { extractable: true });
    privateKey = pair.privateKey;
    const { n, e } = await exportJWK(pair.publicKey);
    client = {
      clientId: 'app',
      jwks: {
        keys: [{ kty: 'RSA', n: n!, e: e!, alg: 'PS256', kid: 'app-key' }],
      },
      jwksUri: null,
    };
    service = new RequestObjectService({} as never, new ClientJwksService());
  });

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(now * 1000);
  });
  afterEach(() => jest.restoreAllMocks());

  const sign = (overrides: JWTPayload = {}) =>
    new SignJWT({ ...claims, ...overrides })
      .setProtectedHeader({
        alg: 'PS256',
        kid: 'app-key',
        typ: 'oauth-authz-req+jwt',
      })
      .sign(privateKey);

  it('extracts signed OAuth parameters and accepts an audience array', async () => {
    const request = await sign({
      aud: [issuer, 'https://other.example'],
      max_age: 0,
      resource: ['https://api.example/orders', 'https://api.example/payments'],
      claims: { id_token: { acr: { essential: true } } },
    });
    await expect(service.verify(realm, client, request)).resolves.toEqual({
      client_id: claims.client_id,
      response_type: claims.response_type,
      redirect_uri: claims.redirect_uri,
      max_age: '0',
      resource: 'https://api.example/orders https://api.example/payments',
      claims: '{"id_token":{"acr":{"essential":true}}}',
    });
  });

  it.each([
    ['mismatched issuer', { iss: 'other' }],
    ['mismatched audience', { aud: issuer + '/' }],
    ['mismatched client ID', { client_id: 'other' }],
    ['missing client ID', { client_id: undefined }],
    ['missing expiration', { exp: undefined }],
    ['expired object', { nbf: now - 60, exp: now }],
    ['excessive lifetime', { exp: now + 3601 }],
    ['missing not-before', { nbf: undefined }],
    ['future not-before', { nbf: now + 1 }],
    ['old not-before', { nbf: now - 3601 }],
    ['nested request', { request: 'another' }],
    ['nested request URI', { request_uri: 'https://app.example/object.jwt' }],
    ['invalid parameter type', { scope: ['openid'] }],
  ] as [string, JWTPayload][])('rejects %s', async (_name, overrides) => {
    await expect(
      service.verify(realm, client, await sign(overrides)),
    ).rejects.toMatchObject({ oauthError: 'invalid_request_object' });
  });

  it('rejects a key registered for a different algorithm', async () => {
    const jwk = (client.jwks as { keys: Record<string, string>[] }).keys[0]!;
    const wrongAlg = { ...client, jwks: { keys: [{ ...jwk, alg: 'RS256' }] } };
    await expect(
      service.verify(realm, wrongAlg, await sign()),
    ).rejects.toMatchObject({ oauthError: 'invalid_request_object' });
  });

  it('rejects an unsigned request object', async () => {
    const base64url = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    const request = `${base64url({ alg: 'none' })}.${base64url(claims)}.`;
    await expect(service.verify(realm, client, request)).rejects.toMatchObject({
      oauthError: 'invalid_request_object',
    });
  });
});
