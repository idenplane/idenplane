import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
} from 'jose';
import {
  ASSERTION_CLOCK_SKEW_SECONDS,
  ClientAssertionError,
  JWT_BEARER_ASSERTION_TYPE,
  MAX_ALLOWED_ASSERTION_LIFETIME_SECONDS,
  MAX_ASSERTION_LIFETIME_SECONDS,
  unverifiedAssertionSubject,
  verifyClientAssertion,
  type ClientAssertionInput,
  type ClientKeyResolver,
} from './client-assertion.js';

const CLIENT = 'backend';
const ISSUER = 'https://id.example.com/realms/acme';
const TOKEN_ENDPOINT = `${ISSUER}/protocol/openid-connect/token`;
const NOW = 1_900_000_000;

type Alg = 'RS256' | 'PS256' | 'ES256' | 'PS384' | 'PS512';

describe('verifyClientAssertion', () => {
  const keys: Record<Alg, { privateKey: CryptoKey; jwk: JWK }> = {} as never;
  let otherKey: CryptoKey;

  beforeAll(async () => {
    for (const alg of ['RS256', 'PS256', 'ES256', 'PS384', 'PS512'] as const) {
      const pair = await generateKeyPair(alg, { extractable: true });
      keys[alg] = {
        privateKey: pair.privateKey,
        jwk: { ...(await exportJWK(pair.publicKey)), kid: alg },
      };
    }
    otherKey = (await generateKeyPair('RS256')).privateKey;
  });

  const localKeys = (jwks: JWK[] = Object.values(keys).map((k) => k.jwk)) => {
    const resolver: ClientKeyResolver = async () => ({
      getKey: createLocalJWKSet({ keys: jwks }),
      refreshable: false,
    });
    return resolver;
  };

  interface SignOptions {
    alg?: Alg;
    kid?: string | null;
    key?: CryptoKey;
    claims?: Record<string, unknown>;
  }

  const sign = ({ alg = 'RS256', kid, key, claims = {} }: SignOptions = {}) =>
    new SignJWT({
      iss: CLIENT,
      sub: CLIENT,
      aud: TOKEN_ENDPOINT,
      jti: `jti-${Math.random()}`,
      iat: NOW,
      exp: NOW + 60,
      ...claims,
    })
      .setProtectedHeader({
        alg,
        ...(kid === null ? {} : { kid: kid ?? alg }),
      })
      .sign(key ?? keys[alg].privateKey);

  const run = (assertion: unknown, patch: Partial<ClientAssertionInput> = {}) =>
    verifyClientAssertion({
      type: JWT_BEARER_ASSERTION_TYPE,
      assertion,
      clientId: CLIENT,
      audiences: [ISSUER, TOKEN_ENDPOINT],
      keys: localKeys(),
      now: NOW,
      ...patch,
    });

  async function rejection(
    assertion: unknown,
    patch: Partial<ClientAssertionInput> = {},
  ): Promise<string> {
    try {
      await run(assertion, patch);
    } catch (err) {
      expect(err).toBeInstanceOf(ClientAssertionError);
      return (err as ClientAssertionError).rejection;
    }
    throw new Error('expected the assertion to be rejected');
  }

  it.each(['RS256', 'PS256', 'ES256', 'PS384', 'PS512'] as const)(
    'accepts an assertion signed with %s',
    async (alg) => {
      const result = await run(
        await sign({ alg, claims: { jti: 'one', exp: NOW + 120 } }),
      );
      expect(result).toEqual({
        jti: 'one',
        rememberUntil: NOW + 120 + ASSERTION_CLOCK_SKEW_SECONDS,
      });
    },
  );

  describe('client_assertion_type', () => {
    it('must be jwt-bearer', async () => {
      const token = await sign();
      expect(await rejection(token, { type: 'urn:other' })).toBe(
        'wrong_assertion_type',
      );
      expect(await rejection(token, { type: undefined })).toBe(
        'wrong_assertion_type',
      );
    });
  });

  describe('shape', () => {
    it.each([
      ['a non-string', 42],
      ['an empty string', ''],
      ['two segments', 'a.b'],
      ['garbage', 'not.a.jwt'],
      ['an oversized token', `${'a'.repeat(17_000)}.b.c`],
    ])('refuses %s', async (_label, value) => {
      expect(await rejection(value)).toBe('malformed');
    });
  });

  describe('algorithm', () => {
    it('refuses alg none', async () => {
      const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString(
        'base64url',
      );
      const body = Buffer.from(
        JSON.stringify({
          iss: CLIENT,
          sub: CLIENT,
          aud: TOKEN_ENDPOINT,
          jti: 'x',
          exp: NOW + 60,
        }),
      ).toString('base64url');
      expect(await rejection(`${header}.${body}.`)).toBe(
        'algorithm_not_allowed',
      );
    });

    it('refuses HS256, even with a key the client published', async () => {
      const secret = new TextEncoder().encode(
        'a shared secret of 32 bytes!!!!!',
      );
      const token = await new SignJWT({
        iss: CLIENT,
        sub: CLIENT,
        aud: TOKEN_ENDPOINT,
        jti: 'x',
        exp: NOW + 60,
      })
        .setProtectedHeader({ alg: 'HS256' })
        .sign(secret);
      expect(await rejection(token)).toBe('algorithm_not_allowed');
    });

    it('refuses an allowed family with a disallowed size (RS512)', async () => {
      const pair = await generateKeyPair('RS512');
      const token = await new SignJWT({
        iss: CLIENT,
        sub: CLIENT,
        aud: TOKEN_ENDPOINT,
        jti: 'x',
        exp: NOW + 60,
      })
        .setProtectedHeader({ alg: 'RS512' })
        .sign(pair.privateKey);
      expect(await rejection(token)).toBe('algorithm_not_allowed');
    });
  });

  describe('iss and sub', () => {
    it('refuses another issuer', async () => {
      expect(await rejection(await sign({ claims: { iss: 'other' } }))).toBe(
        'issuer_mismatch',
      );
    });

    it('refuses a missing issuer', async () => {
      expect(await rejection(await sign({ claims: { iss: undefined } }))).toBe(
        'issuer_mismatch',
      );
    });

    it('refuses another subject', async () => {
      expect(await rejection(await sign({ claims: { sub: 'other' } }))).toBe(
        'subject_mismatch',
      );
    });

    it('refuses an assertion of another client, valid as it may be', async () => {
      expect(await rejection(await sign(), { clientId: 'someone-else' })).toBe(
        'issuer_mismatch',
      );
    });
  });

  describe('aud', () => {
    it('accepts the issuer instead of the token endpoint', async () => {
      await expect(
        run(await sign({ claims: { aud: ISSUER } })),
      ).resolves.toBeDefined();
    });

    it('accepts an array that contains one accepted value', async () => {
      await expect(
        run(
          await sign({
            claims: { aud: ['https://elsewhere.example', TOKEN_ENDPOINT] },
          }),
        ),
      ).resolves.toBeDefined();
    });

    it('ignores a trailing slash', async () => {
      await expect(
        run(await sign({ claims: { aud: `${ISSUER}/` } })),
      ).resolves.toBeDefined();
    });

    it.each([
      ['another server', 'https://elsewhere.example/token'],
      ['another realm', 'https://id.example.com/realms/other'],
      ['a prefix of the issuer', 'https://id.example.com'],
      ['an empty array', []],
      ['a number', 7],
    ])('refuses %s', async (_label, aud) => {
      expect(await rejection(await sign({ claims: { aud } }))).toBe(
        'audience_mismatch',
      );
    });

    it('refuses a missing aud', async () => {
      expect(await rejection(await sign({ claims: { aud: undefined } }))).toBe(
        'audience_mismatch',
      );
    });
  });

  describe('exp', () => {
    it('is required', async () => {
      expect(await rejection(await sign({ claims: { exp: undefined } }))).toBe(
        'missing_exp',
      );
      expect(await rejection(await sign({ claims: { exp: 'soon' } }))).toBe(
        'missing_exp',
      );
    });

    it('refuses an expired assertion, past the clock skew', async () => {
      expect(
        await rejection(
          await sign({ claims: { exp: NOW - ASSERTION_CLOCK_SKEW_SECONDS } }),
        ),
      ).toBe('expired');
    });

    it('tolerates a slightly expired assertion within the skew', async () => {
      await expect(
        run(await sign({ claims: { exp: NOW - 10 } })),
      ).resolves.toBeDefined();
    });

    it('refuses an exp more than five minutes ahead (plus skew)', async () => {
      const far =
        NOW + MAX_ASSERTION_LIFETIME_SECONDS + ASSERTION_CLOCK_SKEW_SECONDS + 1;
      expect(await rejection(await sign({ claims: { exp: far } }))).toBe(
        'exp_too_far',
      );
      await expect(
        run(
          await sign({
            claims: { exp: NOW + MAX_ASSERTION_LIFETIME_SECONDS },
          }),
        ),
      ).resolves.toBeDefined();
    });

    it("accepts an exp up to the caller's maxLifetimeSeconds, remembered until then", async () => {
      const hour = { maxLifetimeSeconds: 3600 };
      await expect(
        run(await sign({ claims: { jti: 'k8s', exp: NOW + 3600 } }), hour),
      ).resolves.toEqual({
        jti: 'k8s',
        rememberUntil: NOW + 3600 + ASSERTION_CLOCK_SKEW_SECONDS,
      });
      expect(
        await rejection(
          await sign({
            claims: { exp: NOW + 3600 + ASSERTION_CLOCK_SKEW_SECONDS + 1 },
          }),
          hour,
        ),
      ).toBe('exp_too_far');
    });

    it('never accepts more than a day ahead, whatever the caller asks', async () => {
      const exp =
        NOW +
        MAX_ALLOWED_ASSERTION_LIFETIME_SECONDS +
        ASSERTION_CLOCK_SKEW_SECONDS +
        1;
      expect(
        await rejection(await sign({ claims: { exp } }), {
          maxLifetimeSeconds: 10 * MAX_ALLOWED_ASSERTION_LIFETIME_SECONDS,
        }),
      ).toBe('exp_too_far');
    });
  });

  describe('nbf and iat', () => {
    it('refuses an nbf in the future, past the skew', async () => {
      expect(await rejection(await sign({ claims: { nbf: NOW + 120 } }))).toBe(
        'not_yet_valid',
      );
      await expect(
        run(await sign({ claims: { nbf: NOW + 30 } })),
      ).resolves.toBeDefined();
    });

    it('refuses an iat in the future, past the skew', async () => {
      expect(await rejection(await sign({ claims: { iat: NOW + 120 } }))).toBe(
        'issued_in_future',
      );
      await expect(
        run(await sign({ claims: { iat: NOW + 30 } })),
      ).resolves.toBeDefined();
    });

    it('refuses a non-numeric nbf or iat', async () => {
      expect(await rejection(await sign({ claims: { nbf: 'now' } }))).toBe(
        'not_yet_valid',
      );
      expect(await rejection(await sign({ claims: { iat: 'now' } }))).toBe(
        'issued_in_future',
      );
    });

    it('accepts an assertion without iat', async () => {
      await expect(
        run(await sign({ claims: { iat: undefined } })),
      ).resolves.toBeDefined();
    });
  });

  describe('jti', () => {
    it.each([
      ['missing', undefined],
      ['empty', ''],
      ['not a string', 12],
      ['too long', 'j'.repeat(513)],
    ])('refuses a %s jti', async (_label, jti) => {
      expect(await rejection(await sign({ claims: { jti } }))).toBe(
        'missing_jti',
      );
    });
  });

  describe('signature', () => {
    it('refuses a signature by a key the client did not register', async () => {
      expect(await rejection(await sign({ key: otherKey }))).toBe(
        'bad_signature',
      );
    });

    it('refuses a tampered payload', async () => {
      const [h, , s] = (await sign()).split('.');
      const body = Buffer.from(
        JSON.stringify({
          iss: CLIENT,
          sub: CLIENT,
          aud: TOKEN_ENDPOINT,
          jti: 'forged',
          exp: NOW + 60,
        }),
      ).toString('base64url');
      expect(await rejection(`${h}.${body}.${s}`)).toBe('bad_signature');
    });

    it('refuses an unknown kid', async () => {
      expect(await rejection(await sign({ kid: 'unknown' }))).toBe(
        'no_matching_key',
      );
    });

    it('finds the key without a kid among several of one type', async () => {
      const second = await generateKeyPair('RS256', { extractable: true });
      const jwks = [
        { ...(await exportJWK(second.publicKey)) },
        Object.fromEntries(
          Object.entries(keys.RS256.jwk).filter(([name]) => name !== 'kid'),
        ) as JWK,
      ];
      await expect(
        run(await sign({ kid: null }), { keys: localKeys(jwks) }),
      ).resolves.toBeDefined();
      expect(
        await rejection(await sign({ kid: null, key: otherKey }), {
          keys: localKeys(jwks),
        }),
      ).toBe('bad_signature');
    });

    it('asks a refreshable resolver again once for an unknown kid', async () => {
      const calls: boolean[] = [];
      const resolver: ClientKeyResolver = async (refresh) => {
        calls.push(refresh);
        return {
          getKey: createLocalJWKSet({
            keys: refresh ? [keys.ES256.jwk] : [keys.RS256.jwk],
          }),
          refreshable: true,
        };
      };
      await expect(
        run(await sign({ alg: 'ES256' }), { keys: resolver }),
      ).resolves.toBeDefined();
      expect(calls).toEqual([false, true]);
    });

    it('gives up after one refresh', async () => {
      const resolver = jest.fn(async () => ({
        getKey: createLocalJWKSet({ keys: [keys.RS256.jwk] }),
        refreshable: true,
      }));
      expect(
        await rejection(await sign({ kid: 'gone' }), { keys: resolver }),
      ).toBe('no_matching_key');
      expect(resolver).toHaveBeenCalledTimes(2);
    });

    it('never asks for keys when a claim check fails', async () => {
      const resolver = jest.fn();
      await rejection(await sign({ claims: { aud: 'nope' } }), {
        keys: resolver,
      });
      expect(resolver).not.toHaveBeenCalled();
    });

    it('passes on the resolver’s own rejection', async () => {
      const resolver: ClientKeyResolver = async () => {
        throw new ClientAssertionError('keys_unavailable');
      };
      expect(await rejection(await sign(), { keys: resolver })).toBe(
        'keys_unavailable',
      );
    });
  });
});

describe('unverifiedAssertionSubject', () => {
  const unsigned = (claims: Record<string, unknown>) =>
    `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

  it('reads sub without verifying anything', () => {
    expect(unverifiedAssertionSubject(unsigned({ sub: 'backend' }))).toBe(
      'backend',
    );
  });

  it('is undefined for anything else', () => {
    expect(unverifiedAssertionSubject(undefined)).toBeUndefined();
    expect(unverifiedAssertionSubject('garbage')).toBeUndefined();
    expect(unverifiedAssertionSubject(unsigned({ sub: 3 }))).toBeUndefined();
    expect(unverifiedAssertionSubject(unsigned({ sub: '' }))).toBeUndefined();
  });
});

describe('verifyClientAssertion with an issuer apart from the subject', () => {
  const ISSUER_URL = 'https://id.example.com/realms/acme';
  const audiences = [ISSUER_URL];
  let privateKey: CryptoKey;
  let keys: ClientKeyResolver;

  beforeAll(async () => {
    const pair = await generateKeyPair('ES256', { extractable: true });
    privateKey = pair.privateKey;
    const jwk = await exportJWK(pair.publicKey);
    keys = async () => ({
      getKey: createLocalJWKSet({ keys: [jwk] }),
      refreshable: false,
    });
  });

  const assertion = (iss: string) =>
    new SignJWT({ iss, sub: 'nhi-1', aud: ISSUER_URL, jti: `j-${iss}` })
      .setProtectedHeader({ alg: 'ES256' })
      .setExpirationTime('2m')
      .sign(privateKey);

  it('requires iss to be the given issuer, not the subject', async () => {
    await expect(
      verifyClientAssertion({
        type: JWT_BEARER_ASSERTION_TYPE,
        assertion: await assertion('workload-ca'),
        clientId: 'nhi-1',
        issuer: 'workload-ca',
        audiences,
        keys,
      }),
    ).resolves.toMatchObject({ jti: 'j-workload-ca' });

    await expect(
      verifyClientAssertion({
        type: JWT_BEARER_ASSERTION_TYPE,
        assertion: await assertion('nhi-1'),
        clientId: 'nhi-1',
        issuer: 'workload-ca',
        audiences,
        keys,
      }),
    ).rejects.toMatchObject({ rejection: 'issuer_mismatch' });
  });
});
