import { createHash } from 'crypto';
import {
  createLocalJWKSet,
  decodeProtectedHeader,
  importPKCS8,
  jwtVerify,
  SignJWT,
} from 'jose';
import { JwkService } from './jwk.service.js';

describe('JwkService', () => {
  let service: JwkService;

  beforeEach(() => {
    service = new JwkService();
  });

  describe('generateRsaKeyPair', () => {
    it('should generate a key pair with kid, public and private keys', async () => {
      const keyPair = await service.generateRsaKeyPair();
      expect(keyPair.kid).toBeDefined();
      expect(keyPair.publicKeyPem).toContain('-----BEGIN PUBLIC KEY-----');
      expect(keyPair.privateKeyPem).toContain('-----BEGIN PRIVATE KEY-----');
    });
  });

  describe('signJwt / verifyJwt', () => {
    it('should sign and verify a JWT', async () => {
      const keyPair = await service.generateRsaKeyPair();
      const payload = { sub: 'user-1', iss: 'test' };

      const token = await service.signJwt(
        payload,
        keyPair.privateKeyPem,
        keyPair.kid,
        300,
      );

      expect(token).toBeDefined();
      expect(token.split('.')).toHaveLength(3);

      const verified = await service.verifyJwt(token, keyPair.publicKeyPem);
      expect(verified.sub).toBe('user-1');
      expect(verified.iss).toBe('test');
    });

    it('should reject a tampered token', async () => {
      const keyPair = await service.generateRsaKeyPair();
      const token = await service.signJwt(
        { sub: 'user-1' },
        keyPair.privateKeyPem,
        keyPair.kid,
        300,
      );

      const tampered = token.slice(0, -5) + 'xxxxx';
      await expect(
        service.verifyJwt(tampered, keyPair.publicKeyPem),
      ).rejects.toThrow();
    });

    it('should reject a token signed with a different key', async () => {
      const keyPair1 = await service.generateRsaKeyPair();
      const keyPair2 = await service.generateRsaKeyPair();

      const token = await service.signJwt(
        { sub: 'user-1' },
        keyPair1.privateKeyPem,
        keyPair1.kid,
        300,
      );

      await expect(
        service.verifyJwt(token, keyPair2.publicKeyPem),
      ).rejects.toThrow();
    });

    it('types a token JWT by default, or as asked (a logout token is logout+jwt)', async () => {
      const keyPair = await service.generateRsaKeyPair();
      const header = (token: string) =>
        JSON.parse(
          Buffer.from(token.split('.')[0], 'base64url').toString('utf8'),
        ) as Record<string, unknown>;

      const plain = await service.signJwt(
        { sub: 'user-1' },
        keyPair.privateKeyPem,
        keyPair.kid,
        300,
      );
      const logout = await service.signJwt(
        { sub: 'user-1' },
        keyPair.privateKeyPem,
        keyPair.kid,
        120,
        'logout+jwt',
      );

      expect(header(plain)).toEqual({
        alg: 'RS256',
        kid: keyPair.kid,
        typ: 'JWT',
      });
      expect(header(logout)).toEqual({
        alg: 'RS256',
        kid: keyPair.kid,
        typ: 'logout+jwt',
      });
      // iat and jti are always set.
      const claims = await service.verifyJwt(logout, keyPair.publicKeyPem);
      expect(typeof claims.iat).toBe('number');
      expect(typeof claims.jti).toBe('string');
    });
  });

  it('accepts an expired logout hint only after verifying its issuer, signature and nbf', async () => {
    const issuer = 'https://auth.example/realms/acme';
    const legacyIssuer = 'https://auth.example//realms/acme';
    const keys = await service.generateRsaKeyPair();
    const privateKey = await importPKCS8(keys.privateKeyPem, 'RS256');
    const now = Math.floor(Date.now() / 1000);
    const sign = (iss: string, nbf: number) =>
      new SignJWT({ typ: 'ID', sid: 'session-1' })
        .setProtectedHeader({ alg: 'RS256', kid: keys.kid })
        .setIssuer(iss)
        .setNotBefore(nbf)
        .setExpirationTime(now - 1)
        .sign(privateKey);
    const verifyHint = (token: string) =>
      service.verifyLogoutHint(token, keys.publicKeyPem, 'RS256', issuer);

    const legacy = await sign(legacyIssuer, now - 60);
    await expect(
      service.verifyLogoutHint(legacy, keys.publicKeyPem, 'RS256', [
        issuer,
        legacyIssuer,
      ]),
    ).resolves.toMatchObject({ iss: legacyIssuer, sid: 'session-1' });
    await expect(verifyHint(legacy)).rejects.toMatchObject({ claim: 'iss' });

    const expired = await sign(issuer, now - 60);
    await expect(verifyHint(expired)).resolves.toMatchObject({
      sid: 'session-1',
    });
    await expect(
      service.verifyJwt(expired, keys.publicKeyPem),
    ).rejects.toMatchObject({
      code: 'ERR_JWT_EXPIRED',
    });
    await expect(
      verifyHint(await sign('https://other.example', now - 60)),
    ).rejects.toMatchObject({ claim: 'iss' });
    await expect(
      verifyHint(await sign(issuer, now + 60)),
    ).rejects.toMatchObject({ claim: 'nbf' });
    const [header, payload, signature] = expired.split('.');
    const changed = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
    await expect(
      verifyHint(`${header}.${payload}.${changed}`),
    ).rejects.toMatchObject({
      code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
    });
  });

  describe('parsed key reuse', () => {
    it('signs and verifies repeatedly, and with each of two keys', async () => {
      const a = await service.generateRsaKeyPair();
      const b = await service.generateRsaKeyPair();
      for (let i = 0; i < 3; i++) {
        for (const key of [a, b]) {
          const token = await service.signJwt(
            { sub: `user-${i}` },
            key.privateKeyPem,
            key.kid,
            300,
          );
          const verified = await service.verifyJwt(token, key.publicKeyPem);
          expect(verified.sub).toBe(`user-${i}`);
          const other = key === a ? b : a;
          await expect(
            service.verifyJwt(token, other.publicKeyPem),
          ).rejects.toThrow();
        }
      }
    });

    it('rejects a malformed PEM every time, not only the first', async () => {
      const bad = [
        '-----BEGIN PRIVATE KEY-----',
        'not-a-key',
        '-----END PRIVATE KEY-----',
      ].join('\n');
      for (let i = 0; i < 2; i++) {
        await expect(
          service.signJwt({ sub: 'x' }, bad, 'kid', 300),
        ).rejects.toThrow();
      }
    });

    it('starts signing with a new key as soon as it is passed', async () => {
      const old = await service.generateRsaKeyPair();
      const next = await service.generateRsaKeyPair();
      await service.signJwt({ sub: 'x' }, old.privateKeyPem, old.kid, 300);
      const token = await service.signJwt(
        { sub: 'y' },
        next.privateKeyPem,
        next.kid,
        300,
      );
      await expect(
        service.verifyJwt(token, next.publicKeyPem),
      ).resolves.toMatchObject({ sub: 'y' });
      await expect(
        service.verifyJwt(token, old.publicKeyPem),
      ).rejects.toThrow();
    });
  });

  describe('computeAtHash', () => {
    it('should return a base64url string', () => {
      const hash = service.computeAtHash('some-access-token');
      expect(hash).toBeDefined();
      expect(hash.length).toBeGreaterThan(0);
      // base64url: no +, /, or =
      expect(hash).not.toMatch(/[+/=]/);
    });

    it('should return consistent results', () => {
      const hash1 = service.computeAtHash('token-abc');
      const hash2 = service.computeAtHash('token-abc');
      expect(hash1).toBe(hash2);
    });

    it('should return different results for different tokens', () => {
      const hash1 = service.computeAtHash('token-abc');
      const hash2 = service.computeAtHash('token-xyz');
      expect(hash1).not.toBe(hash2);
    });
  });

  describe('publicKeyToJwk', () => {
    it('should return a JWK with correct properties', async () => {
      const keyPair = await service.generateRsaKeyPair();
      const jwk = await service.publicKeyToJwk(
        keyPair.publicKeyPem,
        keyPair.kid,
      );

      expect(jwk.kty).toBe('RSA');
      expect(jwk.kid).toBe(keyPair.kid);
      expect(jwk.alg).toBe('RS256');
      expect(jwk.use).toBe('sig');
      expect(jwk.n).toBeDefined();
      expect(jwk.e).toBeDefined();
    });
  });

  describe('signing keys and their published algorithms', () => {
    it.each([
      ['ES256', 'EC', 'P-256'],
      ['EdDSA', 'OKP', 'Ed25519'],
      ['RS256', 'RSA', undefined],
      ['PS256', 'RSA', undefined],
      ['PS384', 'RSA', undefined],
      ['PS512', 'RSA', undefined],
    ] as const)(
      'generates, signs and publishes a %s key (kty %s, crv %s)',
      async (alg, kty, crv) => {
        const keyPair = await service.generateKeyPair(alg);
        expect(keyPair.algorithm).toBe(alg);
        const token = await service.signJwt(
          { sub: 'user-1' },
          keyPair.privateKeyPem,
          keyPair.kid,
          300,
          undefined,
          alg,
        );
        expect(decodeProtectedHeader(token)).toEqual({
          alg,
          kid: keyPair.kid,
          typ: 'JWT',
        });
        await expect(
          service.verifyJwt(token, keyPair.publicKeyPem, alg),
        ).resolves.toMatchObject({ sub: 'user-1' });
        if (alg.startsWith('PS')) {
          await expect(
            service.verifyJwt(token, keyPair.publicKeyPem, 'RS256'),
          ).rejects.toThrow();
        }

        const jwk = await service.publicKeyToJwk(
          keyPair.publicKeyPem,
          keyPair.kid,
          alg,
        );
        expect(jwk).toMatchObject({ kty, alg, use: 'sig', kid: keyPair.kid });
        expect(jwk.crv).toBe(crv);
        expect(jwk.d).toBeUndefined();
        // What a relying party does: verify against the JWKS with jose.
        const { payload } = await jwtVerify(
          token,
          createLocalJWKSet({ keys: [jwk] }),
        );
        expect(payload.sub).toBe('user-1');
      },
    );

    it("verifies only with the key's own algorithm", async () => {
      const ec = await service.generateKeyPair('ES256');
      const ed = await service.generateKeyPair('EdDSA');
      const fromEc = await service.signJwt({}, ec.privateKeyPem, ec.kid, 60);
      const fromEd = await service.signJwt({}, ed.privateKeyPem, ed.kid, 60);
      await expect(
        service.verifyJwt(fromEc, ed.publicKeyPem),
      ).rejects.toThrow();
      await expect(
        service.verifyJwt(fromEd, ec.publicKeyPem),
      ).rejects.toThrow();
      // A token whose header claims another algorithm than its key's.
      const [, body, sig] = fromEc.split('.');
      const relabelled = [
        Buffer.from(JSON.stringify({ alg: 'EdDSA', kid: ec.kid })).toString(
          'base64url',
        ),
        body,
        sig,
      ].join('.');
      await expect(
        service.verifyJwt(relabelled, ec.publicKeyPem),
      ).rejects.toThrow();
    });
  });

  describe('at_hash and c_hash by algorithm (OIDC Core 3.3.2.11)', () => {
    const leftHalf = (hash: string, value: string) => {
      const digest = createHash(hash).update(value).digest();
      return digest.subarray(0, digest.length / 2).toString('base64url');
    };

    it('uses SHA-256 for RS256 and ES256', () => {
      expect(service.computeAtHash('token-abc', 'ES256')).toBe(
        leftHalf('sha256', 'token-abc'),
      );
      expect(service.computeAtHash('token-abc')).toBe(
        leftHalf('sha256', 'token-abc'),
      );
      expect(service.computeChash('code-1', 'RS256')).toBe(
        leftHalf('sha256', 'code-1'),
      );
    });

    it.each([
      ['PS256', 'sha256'],
      ['PS384', 'sha384'],
      ['PS512', 'sha512'],
    ])('uses the %s digest for OIDC hashes', (alg, hash) => {
      expect(service.computeAtHash('token-abc', alg)).toBe(
        leftHalf(hash, 'token-abc'),
      );
      expect(service.computeChash('code-1', alg)).toBe(
        leftHalf(hash, 'code-1'),
      );
    });

    it('uses SHA-512 for EdDSA (Ed25519)', () => {
      const atHash = service.computeAtHash('token-abc', 'EdDSA');
      expect(atHash).toBe(leftHalf('sha512', 'token-abc'));
      // 32 bytes, base64url: 43 characters.
      expect(atHash).toHaveLength(43);
      expect(service.computeChash('code-1', 'EdDSA')).toBe(
        leftHalf('sha512', 'code-1'),
      );
    });
  });
});
