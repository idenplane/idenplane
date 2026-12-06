import {
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
} from 'jose';
import {
  accessTokenHash,
  boundDpopThumbprint,
  DEFAULT_DPOP_PROOF_MAX_AGE_SECONDS,
  DpopProofError,
  dpopProofMaxAgeSeconds,
  normalizeHtu,
  verifyDpopProof,
  type DpopProofCheck,
} from './dpop-proof.js';

const HTU = 'https://id.example.com/realms/acme/protocol/openid-connect/token';
const NOW = 1_800_000_000_000;
const iatNow = Math.floor(NOW / 1000);

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
const keys: Record<string, KeyPair> = {};
const keyFor = async (alg: string) =>
  (keys[alg] ??= await generateKeyPair(alg, { extractable: true }));

/** A proof signed with `alg`; every part can be changed. */
async function makeProof(
  options: {
    alg?: string;
    claims?: Record<string, unknown>;
    header?: Record<string, unknown>;
    jwk?: JWK;
    signWith?: KeyPair['privateKey'];
  } = {},
): Promise<{ proof: string; jwk: JWK }> {
  const alg = options.alg ?? 'ES256';
  const pair = await keyFor(alg);
  const jwk = options.jwk ?? (await exportJWK(pair.publicKey));
  const proof = await new SignJWT({
    jti: 'jti-1',
    htm: 'POST',
    htu: HTU,
    iat: iatNow,
    ...options.claims,
  })
    .setProtectedHeader({ alg, typ: 'dpop+jwt', jwk, ...options.header })
    .sign(options.signWith ?? pair.privateKey);
  return { proof, jwk };
}

const check = (
  proof: DpopProofCheck['proof'],
  extra: Partial<DpopProofCheck> = {},
): Promise<unknown> =>
  verifyDpopProof({
    proof,
    method: 'POST',
    urls: [HTU],
    maxAgeSeconds: 60,
    now: NOW,
    ...extra,
  });

async function rejection(promise: Promise<unknown>): Promise<DpopProofError> {
  const err = await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(DpopProofError);
  return err as DpopProofError;
}

/** A compact JWS with the given header and payload, unsigned. */
const unsigned = (header: object, payload: object) =>
  [header, payload]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.') + '.c2ln';

describe('verifyDpopProof (RFC 9449 §4.3)', () => {
  it.each(['ES256', 'ES384', 'EdDSA', 'RS256', 'PS256'])(
    'accepts a %s proof and returns its key thumbprint',
    async (alg) => {
      const { proof, jwk } = await makeProof({ alg });
      const verified = await check(proof);
      expect(verified).toEqual({
        jkt: await calculateJwkThumbprint(jwk, 'sha256'),
        jti: 'jti-1',
        iat: iatNow,
      });
    },
  );

  it('returns the nonce the proof carries', async () => {
    const { proof } = await makeProof({ claims: { nonce: 'n-1' } });
    await expect(check(proof)).resolves.toMatchObject({ nonce: 'n-1' });
  });

  describe('the header', () => {
    it('is required', async () => {
      expect((await rejection(check(undefined))).reason).toBe('missing');
      expect((await rejection(check(''))).reason).toBe('missing');
    });

    it('must hold exactly one proof', async () => {
      const { proof } = await makeProof();
      expect((await rejection(check([proof, proof]))).reason).toBe('multiple');
      expect((await rejection(check(`${proof}, ${proof}`))).reason).toBe(
        'multiple',
      );
    });

    it('must be a JWS', async () => {
      expect((await rejection(check('not-a-jwt'))).reason).toBe('malformed');
      expect((await rejection(check('a.b.c'))).reason).toBe('malformed');
      expect((await rejection(check('x'.repeat(9000)))).reason).toBe(
        'malformed',
      );
    });
  });

  it('refuses a typ other than dpop+jwt', async () => {
    const { proof } = await makeProof({ header: { typ: 'JWT' } });
    const err = await rejection(check(proof));
    expect(err.reason).toBe('typ');
    expect(err.code).toBe('invalid_dpop_proof');
  });

  it('refuses alg none', async () => {
    const { jwk } = await makeProof();
    const proof = unsigned(
      { alg: 'none', typ: 'dpop+jwt', jwk },
      { jti: 'j', htm: 'POST', htu: HTU, iat: iatNow },
    );
    expect((await rejection(check(proof))).reason).toBe('alg');
  });

  it('refuses a symmetric (HS256) proof', async () => {
    const secret = new TextEncoder().encode('0123456789abcdef0123456789abcdef');
    const proof = await new SignJWT({
      jti: 'j',
      htm: 'POST',
      htu: HTU,
      iat: iatNow,
    })
      .setProtectedHeader({
        alg: 'HS256',
        typ: 'dpop+jwt',
        jwk: { kty: 'oct', k: 'MDEyMzQ1Njc4OWFiY2RlZg' },
      })
      .sign(secret);
    expect((await rejection(check(proof))).reason).toBe('alg');
  });

  describe('the jwk header', () => {
    it('is required', async () => {
      const pair = await keyFor('ES256');
      const proof = await new SignJWT({
        jti: 'j',
        htm: 'POST',
        htu: HTU,
        iat: iatNow,
      })
        .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt' })
        .sign(pair.privateKey);
      expect((await rejection(check(proof))).reason).toBe('jwk');
    });

    it('must not be a private key', async () => {
      const pair = await keyFor('ES256');
      const jwk = await exportJWK(pair.privateKey);
      const { proof } = await makeProof({ jwk });
      expect((await rejection(check(proof))).reason).toBe('jwk');
    });

    it('must be a key for the algorithm', async () => {
      const rsa = await exportJWK((await keyFor('RS256')).publicKey);
      const { proof } = await makeProof({ alg: 'ES256', jwk: rsa });
      expect((await rejection(check(proof))).reason).toBe('jwk');
    });

    it('refuses an RSA key under 2048 bits', async () => {
      // Only the modulus length is checked before the key is used, so a
      // 1024-bit modulus of filler bytes stands in for a real weak key.
      const jwk = {
        kty: 'RSA',
        e: 'AQAB',
        n: Buffer.alloc(128, 0xff).toString('base64url'),
      };
      const proof = unsigned(
        { alg: 'RS256', typ: 'dpop+jwt', jwk },
        { jti: 'j', htm: 'POST', htu: HTU, iat: iatNow },
      );
      expect((await rejection(check(proof))).reason).toBe('jwk');
    });

    it('refuses an unknown key type', async () => {
      const proof = unsigned(
        { alg: 'ES256', typ: 'dpop+jwt', jwk: { kty: 'oct', k: 'AAAA' } },
        { jti: 'j', htm: 'POST', htu: HTU, iat: iatNow },
      );
      expect((await rejection(check(proof))).reason).toBe('jwk');
    });
  });

  it('refuses a signature made with another key than the jwk', async () => {
    const other = await generateKeyPair('ES256');
    const { proof } = await makeProof({ signWith: other.privateKey });
    expect((await rejection(check(proof))).reason).toBe('signature');
  });

  it.each(['jti', 'htm', 'htu', 'iat'])(
    'refuses a proof without %s',
    async (claim) => {
      const { proof } = await makeProof({ claims: { [claim]: undefined } });
      expect((await rejection(check(proof))).reason).toBe('claims');
    },
  );

  it('refuses another method', async () => {
    const { proof } = await makeProof({ claims: { htm: 'GET' } });
    expect((await rejection(check(proof))).reason).toBe('htm');
    const { proof: lower } = await makeProof({ claims: { htm: 'post' } });
    expect((await rejection(check(lower))).reason).toBe('htm');
  });

  describe('htu', () => {
    it('refuses another URI', async () => {
      const { proof } = await makeProof({
        claims: { htu: 'https://id.example.com/realms/acme/other' },
      });
      expect((await rejection(check(proof))).reason).toBe('htu');
    });

    it('ignores the query and fragment', async () => {
      const { proof } = await makeProof({ claims: { htu: `${HTU}?a=1#x` } });
      await expect(check(proof)).resolves.toBeDefined();
    });

    it('compares scheme and host case-insensitively, without the default port', async () => {
      const { proof } = await makeProof({
        claims: {
          htu: 'HTTPS://ID.Example.com:443/realms/acme/protocol/openid-connect/token',
        },
      });
      await expect(check(proof)).resolves.toBeDefined();
    });

    it('accepts any of the endpoint URLs (MTLS_BASE_URL alias)', async () => {
      const alias =
        'https://mtls.example.com/realms/acme/protocol/openid-connect/token';
      const { proof } = await makeProof({ claims: { htu: alias } });
      await expect(check(proof, { urls: [HTU, alias] })).resolves.toBeDefined();
    });

    it('refuses a relative or non-http URI', async () => {
      for (const htu of ['/realms/acme/token', 'ftp://id.example.com/x']) {
        const { proof } = await makeProof({ claims: { htu } });
        expect((await rejection(check(proof))).reason).toBe('htu');
      }
    });
  });

  describe('iat', () => {
    it('accepts a proof within the window either way', async () => {
      for (const iat of [iatNow - 60, iatNow + 60]) {
        const { proof } = await makeProof({ claims: { iat } });
        await expect(check(proof)).resolves.toBeDefined();
      }
    });

    it('refuses an old proof', async () => {
      const { proof } = await makeProof({ claims: { iat: iatNow - 61 } });
      expect((await rejection(check(proof))).reason).toBe('iat');
    });

    it('refuses a proof from the future', async () => {
      const { proof } = await makeProof({ claims: { iat: iatNow + 61 } });
      expect((await rejection(check(proof))).reason).toBe('iat');
    });

    it('follows maxAgeSeconds', async () => {
      const { proof } = await makeProof({ claims: { iat: iatNow - 20 } });
      expect(
        (await rejection(check(proof, { maxAgeSeconds: 10 }))).reason,
      ).toBe('iat');
    });
  });

  describe('ath', () => {
    const token = 'eyJ.access.token';

    it('must be the hash of the access token it accompanies', async () => {
      const { proof } = await makeProof({
        claims: { ath: accessTokenHash(token) },
      });
      await expect(check(proof, { accessToken: token })).resolves.toBeDefined();
    });

    it('refuses a hash of another token', async () => {
      const { proof } = await makeProof({
        claims: { ath: accessTokenHash('another') },
      });
      expect(
        (await rejection(check(proof, { accessToken: token }))).reason,
      ).toBe('ath');
    });

    it('refuses a proof without ath for an access token', async () => {
      const { proof } = await makeProof();
      expect(
        (await rejection(check(proof, { accessToken: token }))).reason,
      ).toBe('ath');
    });

    it('is not required at the token endpoint', async () => {
      const { proof } = await makeProof();
      await expect(check(proof)).resolves.toBeDefined();
    });
  });
});

describe('accessTokenHash', () => {
  it('matches the RFC 9449 §7.1 example', () => {
    expect(accessTokenHash('Kz~8mXK1EalYznwH-LC-1fBAo.4Ljp~zsPE_NeO.gxU')).toBe(
      'fUHyO2r2Z3DZ53EsNrWBb0xWXoaNy59IiKCAqksmQEo',
    );
  });
});

describe('normalizeHtu', () => {
  it('drops query, fragment and credentials', () => {
    expect(normalizeHtu('https://u:p@a.example/x?y=1#z')).toBe(
      'https://a.example/x',
    );
  });

  it('is null for what is not an absolute http(s) URI', () => {
    expect(normalizeHtu('not a url')).toBeNull();
    expect(normalizeHtu('mailto:a@example.com')).toBeNull();
  });
});

describe('dpopProofMaxAgeSeconds', () => {
  it('defaults to 60 seconds', () => {
    expect(dpopProofMaxAgeSeconds({})).toBe(DEFAULT_DPOP_PROOF_MAX_AGE_SECONDS);
  });

  it('reads DPOP_PROOF_MAX_AGE_SECONDS within 5 to 600', () => {
    expect(dpopProofMaxAgeSeconds({ DPOP_PROOF_MAX_AGE_SECONDS: '30' })).toBe(
      30,
    );
    for (const value of ['4', '601', 'abc', '1.5']) {
      expect(
        dpopProofMaxAgeSeconds({ DPOP_PROOF_MAX_AGE_SECONDS: value }),
      ).toBe(DEFAULT_DPOP_PROOF_MAX_AGE_SECONDS);
    }
  });
});

describe('boundDpopThumbprint', () => {
  it('is the cnf.jkt of a DPoP-bound token', () => {
    expect(boundDpopThumbprint({ cnf: { jkt: 'abc' } })).toBe('abc');
  });

  it('is null for an unbound or certificate-bound token', () => {
    expect(boundDpopThumbprint({})).toBeNull();
    expect(boundDpopThumbprint({ cnf: { 'x5t#S256': 'x' } })).toBeNull();
    expect(boundDpopThumbprint({ cnf: { jkt: '' } })).toBeNull();
  });
});

describe('DpopProofError', () => {
  it('is use_dpop_nonce for a missing nonce, invalid_dpop_proof otherwise', () => {
    expect(new DpopProofError('nonce').code).toBe('use_dpop_nonce');
    expect(new DpopProofError('replayed').code).toBe('invalid_dpop_proof');
  });
});
