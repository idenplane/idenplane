import { generateKeyPairSync } from 'crypto';
import {
  algorithmOfPem,
  isSigningAlgorithm,
  sortedAlgorithms,
  tokenSigningAlgorithm,
} from './signing-algorithms.js';

const pems = (type: 'rsa' | 'ec' | 'ed25519', namedCurve?: string) => {
  const { publicKey, privateKey } =
    type === 'rsa'
      ? generateKeyPairSync('rsa', { modulusLength: 2048 })
      : type === 'ec'
        ? generateKeyPairSync('ec', { namedCurve: namedCurve! })
        : generateKeyPairSync('ed25519');
  return {
    pub: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    priv: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
};

describe('signing algorithms', () => {
  it('knows the supported asymmetric signing algorithms', () => {
    for (const alg of ['RS256', 'ES256', 'EdDSA', 'PS256', 'PS384', 'PS512']) {
      expect(isSigningAlgorithm(alg)).toBe(true);
    }
    for (const alg of ['none', 'HS256', 'RS384', 'ES384', 'Ed25519', '', 1]) {
      expect(isSigningAlgorithm(alg)).toBe(false);
    }
  });

  it('sorts and deduplicates, RS256 first, dropping unknown ones', () => {
    expect(
      sortedAlgorithms(['EdDSA', 'ES256', 'RS256', 'ES256', 'PS256', 'ES384']),
    ).toEqual(['RS256', 'ES256', 'EdDSA', 'PS256']);
  });

  describe('tokenSigningAlgorithm', () => {
    it("takes the client's choice first", () => {
      expect(
        tokenSigningAlgorithm({ defaultSigningAlg: 'ES256' }, 'EdDSA'),
      ).toBe('EdDSA');
    });

    it("then the realm's default", () => {
      expect(tokenSigningAlgorithm({ defaultSigningAlg: 'ES256' }, null)).toBe(
        'ES256',
      );
    });

    it('then RS256, and treats an unsupported stored value as unset', () => {
      expect(tokenSigningAlgorithm({})).toBe('RS256');
      expect(
        tokenSigningAlgorithm({ defaultSigningAlg: 'ES384' }, 'HS256'),
      ).toBe('RS256');
    });
  });

  describe('algorithmOfPem', () => {
    it('reads the algorithm from the key, public or private', () => {
      const rsa = pems('rsa');
      const ec = pems('ec', 'prime256v1');
      const ed = pems('ed25519');
      expect(algorithmOfPem(rsa.pub)).toBe('RS256');
      expect(algorithmOfPem(rsa.priv)).toBe('RS256');
      expect(algorithmOfPem(ec.pub)).toBe('ES256');
      expect(algorithmOfPem(ec.priv)).toBe('ES256');
      expect(algorithmOfPem(ed.pub)).toBe('EdDSA');
      expect(algorithmOfPem(ed.priv)).toBe('EdDSA');
    });

    it('refuses a key of another curve or type', () => {
      expect(() => algorithmOfPem(pems('ec', 'secp384r1').pub)).toThrow(
        /Unsupported signing key/,
      );
      const x25519 = generateKeyPairSync('x25519')
        .publicKey.export({ type: 'spki', format: 'pem' })
        .toString();
      expect(() => algorithmOfPem(x25519)).toThrow(/Unsupported signing key/);
    });
  });
});
