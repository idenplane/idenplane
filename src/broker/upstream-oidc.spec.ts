jest.mock('../common/security/safe-http-client.js', () => ({
  safeGet: jest.fn(),
}));
import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { safeGet } from '../common/security/safe-http-client.js';
import { CryptoService } from '../crypto/crypto.service.js';
import {
  clearUpstreamJwksCache,
  startUpstream,
  upstreamVerifier,
  verifyUpstreamIdToken,
} from './upstream-oidc.js';

const ISSUER = 'https://idp.example.com';
const idp = {
  jwksUrl: 'https://idp.example.com/keys',
  issuer: ISSUER,
  clientId: 'our-client',
};

describe('upstream OIDC', () => {
  let privateKey: CryptoKey;
  let jwk: JWK;

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256', { extractable: true });
    privateKey = pair.privateKey;
    jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
  });

  beforeEach(() => {
    clearUpstreamJwksCache();
    (safeGet as jest.Mock).mockReset();
    (safeGet as jest.Mock).mockResolvedValue({
      statusCode: 200,
      body: JSON.stringify({ keys: [jwk] }),
    });
  });

  const sign = (
    claims: Record<string, unknown>,
    key: CryptoKey = privateKey,
    kid = 'k1',
  ) =>
    new SignJWT({ nonce: 'n-1', ...claims })
      .setProtectedHeader({ alg: 'RS256', kid })
      .setIssuer((claims['iss'] as string) ?? ISSUER)
      .setAudience((claims['aud'] as string | string[]) ?? 'our-client')
      .setSubject('ext-1')
      .setIssuedAt()
      .setExpirationTime((claims['exp'] as number) ?? '5m')
      .sign(key);

  describe('startUpstream', () => {
    it('sends an S256 challenge and keeps the verifier encrypted', () => {
      const crypto = new CryptoService();
      const { state, params } = startUpstream(crypto, { providerType: 'oidc' });
      const verifier = upstreamVerifier(crypto, state)!;
      expect(state.v).not.toContain(verifier);
      expect(params['code_challenge_method']).toBe('S256');
      expect(params['code_challenge']).toBe(
        createHash('sha256').update(verifier).digest('base64url'),
      );
      expect(params['nonce']).toBe(state.n);
    });

    it('sends no nonce to a plain OAuth 2.0 provider', () => {
      const { state, params } = startUpstream(new CryptoService(), {
        providerType: 'oauth2',
      });
      expect(state.n).toBeUndefined();
      expect(params['nonce']).toBeUndefined();
      expect(params['code_challenge']).toBeDefined();
    });

    it('has no verifier for a state from before PKCE', () => {
      expect(upstreamVerifier(new CryptoService(), undefined)).toBeUndefined();
    });
  });

  describe('verifyUpstreamIdToken', () => {
    it('accepts a token of this provider, for us, with this sign-in nonce', async () => {
      const claims = await verifyUpstreamIdToken(await sign({}), idp, 'n-1');
      expect(claims.sub).toBe('ext-1');
      expect(safeGet).toHaveBeenCalledWith(
        'https://idp.example.com/keys',
        expect.anything(),
        expect.objectContaining({ maxBytes: expect.any(Number) }),
      );
    });

    it.each([
      ['another issuer', { iss: 'https://evil.example.com' }, 'n-1', /issuer/],
      ['another audience', { aud: 'someone-else' }, 'n-1', /aud/],
      ['another nonce', {}, 'n-2', /nonce/],
      [
        'several audiences and no azp',
        { aud: ['our-client', 'other'] },
        'n-1',
        /azp/,
      ],
      [
        'an expired token',
        { exp: Math.floor(Date.now() / 1000) - 3600 },
        'n-1',
        /exp/,
      ],
    ])('refuses %s', async (_l, claims, nonce, reason) => {
      await expect(
        verifyUpstreamIdToken(await sign(claims), idp, nonce),
      ).rejects.toThrow(reason);
    });

    it('refuses a token signed by a key the provider does not publish', async () => {
      const other = await generateKeyPair('RS256');
      await expect(
        verifyUpstreamIdToken(await sign({}, other.privateKey), idp, 'n-1'),
      ).rejects.toThrow();
    });

    it('refuses an unsigned token', async () => {
      const b64 = (o: unknown) =>
        Buffer.from(JSON.stringify(o)).toString('base64url');
      const now = Math.floor(Date.now() / 1000);
      const none = `${b64({ alg: 'none' })}.${b64({ iss: ISSUER, aud: 'our-client', sub: 'x', nonce: 'n-1', iat: now, exp: now + 60 })}.`;
      await expect(verifyUpstreamIdToken(none, idp, 'n-1')).rejects.toThrow();
    });

    it('fetches the keys again for a key it has not seen (rotation)', async () => {
      await verifyUpstreamIdToken(await sign({}), idp, 'n-1');
      const rotated = await generateKeyPair('RS256', { extractable: true });
      const jwk2 = {
        ...(await exportJWK(rotated.publicKey)),
        kid: 'k2',
        alg: 'RS256',
      };
      (safeGet as jest.Mock).mockResolvedValue({
        statusCode: 200,
        body: JSON.stringify({ keys: [jwk, jwk2] }),
      });
      const claims = await verifyUpstreamIdToken(
        await sign({}, rotated.privateKey, 'k2'),
        idp,
        'n-1',
      );
      expect(claims.sub).toBe('ext-1');
      expect(safeGet).toHaveBeenCalledTimes(2);
    });

    it('accepts the tenant issuer of a Microsoft multi-tenant provider', async () => {
      const entra = {
        ...idp,
        issuer: 'https://login.microsoftonline.com/common/v2.0',
      };
      const token = await sign({
        iss: 'https://login.microsoftonline.com/tenant-123/v2.0',
        tid: 'tenant-123',
      });
      await expect(
        verifyUpstreamIdToken(token, entra, 'n-1'),
      ).resolves.toMatchObject({ sub: 'ext-1' });
      const wrongTid = await sign({
        iss: 'https://login.microsoftonline.com/tenant-123/v2.0',
        tid: 'tenant-999',
      });
      await expect(
        verifyUpstreamIdToken(wrongTid, entra, 'n-1'),
      ).rejects.toThrow(/issuer/);
    });

    it('needs the provider to have keys and an issuer', async () => {
      await expect(
        verifyUpstreamIdToken(await sign({}), { ...idp, jwksUrl: null }, 'n-1'),
      ).rejects.toThrow(/jwksUrl/);
    });
  });
});
