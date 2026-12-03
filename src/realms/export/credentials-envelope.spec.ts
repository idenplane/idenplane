import {
  CredentialsEnvelopeError,
  isCredentialsEnvelope,
  openCredentials,
  passphraseProblem,
  sealCredentials,
  type CredentialsEnvelope,
} from './credentials-envelope.js';

describe('credentials envelope', () => {
  const PASSPHRASE = 'correct horse battery staple';
  // The smallest parameters decryption accepts, to keep the tests fast.
  const FAST = { N: 2 ** 14, r: 8, p: 1 };
  const payload = {
    users: [
      {
        username: 'alice',
        password: { hash: '$argon2id$x', algorithm: 'argon2' },
      },
    ],
  };

  const reason = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (err) {
      expect(err).toBeInstanceOf(CredentialsEnvelopeError);
      return (err as CredentialsEnvelopeError).reason;
    }
    throw new Error('expected a CredentialsEnvelopeError');
  };

  it('round-trips with the passphrase', async () => {
    const envelope = await sealCredentials(payload, PASSPHRASE, FAST);
    expect(isCredentialsEnvelope(envelope)).toBe(true);
    expect(await openCredentials(envelope, PASSPHRASE)).toEqual(payload);
  });

  it('writes a versioned envelope that does not hold the plaintext', async () => {
    const envelope = await sealCredentials(payload, PASSPHRASE, FAST);
    expect(envelope).toMatchObject({
      format: 'idenplane-credentials',
      version: 1,
      kdf: { name: 'scrypt', N: 2 ** 14, r: 8, p: 1 },
      cipher: 'aes-256-gcm',
    });
    expect(Buffer.from(envelope.iv, 'base64')).toHaveLength(12);
    expect(Buffer.from(envelope.tag, 'base64')).toHaveLength(16);
    expect(Buffer.from(envelope.kdf.salt, 'base64')).toHaveLength(16);
    expect(JSON.stringify(envelope)).not.toContain('argon2');
  });

  it('uses a new salt and IV every time', async () => {
    const a = await sealCredentials(payload, PASSPHRASE, FAST);
    const b = await sealCredentials(payload, PASSPHRASE, FAST);
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  // Two derivations at the real cost (128 MiB of memory each, by design
  // slow): well under a second on a laptop, but past 30 s on a slow, shared
  // CI runner. The generous limit only matters there.
  it('uses scrypt N=2^17 by default', async () => {
    const envelope = await sealCredentials(payload, PASSPHRASE);
    expect(envelope.kdf).toMatchObject({ N: 2 ** 17, r: 8, p: 1 });
    expect(await openCredentials(envelope, PASSPHRASE)).toEqual(payload);
  }, 120_000);

  it('refuses a wrong passphrase', async () => {
    const envelope = await sealCredentials(payload, PASSPHRASE, FAST);
    expect(
      await reason(openCredentials(envelope, 'not the right passphrase')),
    ).toBe('passphrase');
  });

  describe('tampering', () => {
    let envelope: CredentialsEnvelope;
    beforeAll(async () => {
      envelope = await sealCredentials(payload, PASSPHRASE, FAST);
    });

    const flip = (b64: string) => {
      const buf = Buffer.from(b64, 'base64');
      buf[0] ^= 1;
      return buf.toString('base64');
    };

    it.each([
      [
        'ciphertext',
        (e: CredentialsEnvelope) => ({ ...e, ciphertext: flip(e.ciphertext) }),
      ],
      ['tag', (e: CredentialsEnvelope) => ({ ...e, tag: flip(e.tag) })],
      ['iv', (e: CredentialsEnvelope) => ({ ...e, iv: flip(e.iv) })],
      [
        'salt',
        (e: CredentialsEnvelope) => ({
          ...e,
          kdf: { ...e.kdf, salt: flip(e.kdf.salt) },
        }),
      ],
      [
        'kdf parameters',
        (e: CredentialsEnvelope) => ({ ...e, kdf: { ...e.kdf, r: 4 } }),
      ],
    ])('detects a modified %s', async (_name, tamper) => {
      expect(await reason(openCredentials(tamper(envelope), PASSPHRASE))).toBe(
        'passphrase',
      );
    });

    it.each([
      ['another format', { format: 'other' }],
      ['a newer version', { version: 2 }],
      ['another cipher', { cipher: 'aes-128-cbc' }],
      [
        'a huge scrypt cost',
        {
          kdf: {
            name: 'scrypt',
            N: 2 ** 22,
            r: 8,
            p: 1,
            salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
          },
        },
      ],
      [
        'a cost that is not a power of two',
        {
          kdf: {
            name: 'scrypt',
            N: 100000,
            r: 8,
            p: 1,
            salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
          },
        },
      ],
      ['another kdf', { kdf: { name: 'pbkdf2' } }],
      ['a short IV', { iv: 'AAAA' }],
    ])('refuses %s as a format problem', async (_name, change) => {
      expect(
        await reason(openCredentials({ ...envelope, ...change }, PASSPHRASE)),
      ).toBe('format');
    });

    it('refuses something that is not an envelope', async () => {
      expect(await reason(openCredentials('text', PASSPHRASE))).toBe('format');
      expect(await reason(openCredentials(null, PASSPHRASE))).toBe('format');
    });
  });

  it('requires a passphrase of 12 to 1024 characters', async () => {
    expect(passphraseProblem('')).toMatch(/required/);
    expect(passphraseProblem('short')).toMatch(/at least 12/);
    expect(passphraseProblem('x'.repeat(1025))).toMatch(/at most 1024/);
    expect(passphraseProblem(PASSPHRASE)).toBeNull();
    expect(await reason(sealCredentials(payload, 'short', FAST))).toBe(
      'passphrase',
    );
  });
});
