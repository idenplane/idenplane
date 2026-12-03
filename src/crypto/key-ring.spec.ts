import {
  createCipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  scryptSync,
} from 'crypto';
import { CryptoService } from './crypto.service.js';
import {
  DataKeyExpiredError,
  ENVELOPE_PREFIX,
  KeyRingConfigError,
  UnreadableSecretError,
  composeRing,
  ringKey,
  deriveKey,
  isEnvelope,
  keyIdOf,
  keyRingFromEnv,
  looksEncrypted,
  parseEnvelope,
  seal,
  tryOpen,
} from './key-ring.js';

const KEY_VARS = [
  'WEBHOOK_SECRET_KEY',
  'WEBHOOK_ENCRYPTION_SALT',
  'WEBHOOK_SECRET_KEY_PREVIOUS',
  'WEBHOOK_ENCRYPTION_SALT_PREVIOUS',
  'SECRETS_DECRYPT_KEY_1',
  'SECRETS_DECRYPT_SALT_1',
  'SECRETS_DECRYPT_KEY_2',
  'SECRETS_DECRYPT_SALT_2',
] as const;

/** A CryptoService built under exactly these key variables. */
function cryptoWith(
  env: Partial<Record<(typeof KEY_VARS)[number], string>>,
): CryptoService {
  const saved = KEY_VARS.map((k) => [k, process.env[k]] as const);
  for (const k of KEY_VARS) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
  try {
    return new CryptoService();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** Ciphertext as versions before key rotation wrote it: no key id. */
function legacyEncrypt(raw: string, salt: string, plaintext: string): string {
  const key = scryptSync(raw, salt, 32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

describe('key ring', () => {
  const A = { WEBHOOK_SECRET_KEY: 'key-a', WEBHOOK_ENCRYPTION_SALT: 'salt-a' };
  const B = { WEBHOOK_SECRET_KEY: 'key-b', WEBHOOK_ENCRYPTION_SALT: 'salt-b' };
  const BafterA = {
    ...B,
    WEBHOOK_SECRET_KEY_PREVIOUS: 'key-a',
    WEBHOOK_ENCRYPTION_SALT_PREVIOUS: 'salt-a',
  };
  const a = cryptoWith(A);
  const b = cryptoWith(B);
  const rotating = cryptoWith(BafterA);

  describe('configuration', () => {
    it('has no previous key unless one is configured', () => {
      const ring = keyRingFromEnv(A);
      expect(ring.previous).toBeUndefined();
      expect(ring.current.key).toEqual(deriveKey('key-a', 'salt-a'));
      expect(a.hasPreviousKey()).toBe(false);
      expect(a.previousKeyId).toBeUndefined();
    });

    it('derives the previous key from its own key and salt', () => {
      const ring = keyRingFromEnv(BafterA);
      expect(ring.previous?.key).toEqual(deriveKey('key-a', 'salt-a'));
      expect(rotating.hasPreviousKey()).toBe(true);
      expect(rotating.previousKeyId).toBe(a.currentKeyId);
      expect(rotating.currentKeyId).toBe(b.currentKeyId);
    });

    it('reuses the current key or salt for the half left out', () => {
      const saltOnly = keyRingFromEnv({
        ...B,
        WEBHOOK_ENCRYPTION_SALT_PREVIOUS: 'salt-a',
      });
      expect(saltOnly.previous?.key).toEqual(deriveKey('key-b', 'salt-a'));
      const keyOnly = keyRingFromEnv({
        ...B,
        WEBHOOK_SECRET_KEY_PREVIOUS: 'key-a',
      });
      expect(keyOnly.previous?.key).toEqual(deriveKey('key-a', 'salt-b'));
    });

    it('ignores a previous key equal to the current one', () => {
      const ring = keyRingFromEnv({
        ...B,
        WEBHOOK_SECRET_KEY_PREVIOUS: 'key-b',
      });
      expect(ring.previous).toBeUndefined();
      expect(ring.previousIsCurrent).toBe(true);
    });

    it('accepts the built-in development key as the previous one', () => {
      const ring = keyRingFromEnv({
        ...B,
        WEBHOOK_SECRET_KEY_PREVIOUS: 'dev-webhook-secret-key-replace-me',
        WEBHOOK_ENCRYPTION_SALT_PREVIOUS: 'idenplane-webhook-salt',
      });
      expect(ring.previous?.id).toBe(cryptoWith({}).currentKeyId);
    });

    it('key ids are 8 hex characters, distinct per key, and not key bytes', () => {
      const key = deriveKey('key-a', 'salt-a');
      expect(keyIdOf(key)).toMatch(/^[0-9a-f]{8}$/);
      expect(keyIdOf(key)).not.toBe(key.subarray(0, 4).toString('hex'));
      expect(a.currentKeyId).not.toBe(b.currentKeyId);
    });
  });

  describe('envelope format', () => {
    it('names the current key and round-trips', () => {
      const sealed = b.encrypt('hunter2');
      expect(sealed.startsWith(`${ENVELOPE_PREFIX}${b.currentKeyId}.`)).toBe(
        true,
      );
      expect(isEnvelope(sealed)).toBe(true);
      expect(looksEncrypted(sealed)).toBe(true);
      expect(b.decrypt(sealed)).toBe('hunter2');
      expect(b.open(sealed)).toEqual({
        plaintext: 'hunter2',
        slot: 'current',
        keyId: b.currentKeyId,
      });
    });

    it('round-trips the empty string and unicode', () => {
      for (const value of ['', 'ключ-🔑-'.repeat(50)]) {
        expect(b.decrypt(b.encrypt(value))).toBe(value);
      }
    });

    it('binds the key id: an edited id or body fails', () => {
      const sealed = b.encrypt('hunter2');
      const parts = parseEnvelope(sealed)!;
      const otherId = parts.keyId === '00000000' ? '11111111' : '00000000';
      expect(() => b.decrypt(sealed.replace(parts.keyId, otherId))).toThrow();
      const body = Buffer.from(parts.packed);
      body[body.length - 1] ^= 0xff;
      expect(() =>
        b.decrypt(
          `${ENVELOPE_PREFIX}${parts.keyId}.${body.toString('base64')}`,
        ),
      ).toThrow();
    });

    it('recognizes only well-formed envelopes', () => {
      const sealed = b.encrypt('x');
      const body = sealed.slice(ENVELOPE_PREFIX.length + 9);
      for (const value of [
        `${ENVELOPE_PREFIX}${b.currentKeyId}`,
        `${ENVELOPE_PREFIX}abc.${body}`,
        `${ENVELOPE_PREFIX}ABCDEF12.${body}`,
        `${ENVELOPE_PREFIX}zzzzzzzz.${body}`,
        `${ENVELOPE_PREFIX}${b.currentKeyId}.${body}!`,
        `${ENVELOPE_PREFIX}${b.currentKeyId}.QUJD`,
        'ek1.password-typed-by-someone',
        body,
      ]) {
        expect(isEnvelope(value)).toBe(false);
      }
    });
  });

  it('treats a non-string value as no envelope', () => {
    for (const value of [['ek1.'], { length: 40 }, 42, null, undefined]) {
      expect(parseEnvelope(value as unknown as string)).toBeUndefined();
    }
  });

  describe('decryption', () => {
    it('reads legacy ciphertext with the current key', () => {
      const legacy = legacyEncrypt('key-a', 'salt-a', 'old-secret');
      expect(isEnvelope(legacy)).toBe(false);
      expect(a.decrypt(legacy)).toBe('old-secret');
      expect(a.open(legacy)?.slot).toBe('current');
    });

    it('while rotating, reads both formats under the previous key, and says so', () => {
      const legacy = legacyEncrypt('key-a', 'salt-a', 'old-secret');
      const envelope = a.encrypt('new-secret');
      expect(rotating.decrypt(legacy)).toBe('old-secret');
      expect(rotating.decrypt(envelope)).toBe('new-secret');
      expect(rotating.open(legacy)?.slot).toBe('previous');
      expect(rotating.open(envelope)?.slot).toBe('previous');
      expect(rotating.open(rotating.encrypt('x'))?.slot).toBe('current');
    });

    it('encrypts only with the current key', () => {
      const sealed = rotating.encrypt('x');
      expect(parseEnvelope(sealed)?.keyId).toBe(b.currentKeyId);
      expect(b.decrypt(sealed)).toBe('x');
      expect(() => a.decrypt(sealed)).toThrow(UnreadableSecretError);
    });

    it('after the previous key is removed, its values no longer open', () => {
      const legacy = legacyEncrypt('key-a', 'salt-a', 'old-secret');
      expect(() => b.decrypt(legacy)).toThrow();
      expect(() => b.decrypt(a.encrypt('x'))).toThrow(UnreadableSecretError);
    });

    it('encryptSecret keeps ciphertext under either key, and an unknown envelope', () => {
      const underA = a.encrypt('x');
      expect(rotating.encryptSecret(underA)).toBe(underA);
      expect(b.encryptSecret(underA)).toBe(underA);
      expect(b.decryptSecret('plain')).toBe('plain');
      expect(() => b.decryptSecret(underA)).toThrow(UnreadableSecretError);
      expect(rotating.decryptSecret(underA)).toBe('x');
    });

    it('tryOpen on the ring tells keys apart without trying both for envelopes', () => {
      const ring = keyRingFromEnv(BafterA);
      expect(tryOpen(ring, seal(ring, 'v'))).toEqual({
        plaintext: 'v',
        slot: 'current',
        keyId: ring.current.id,
      });
      expect(tryOpen(ring, 'not ciphertext')).toBeUndefined();
    });
  });

  describe('hmac', () => {
    it('is unchanged by the key ring: HKDF of the scrypt-derived current key', () => {
      const key = scryptSync('key-b', 'salt-b', 32);
      const purposeKey = Buffer.from(
        hkdfSync('sha256', key, Buffer.alloc(0), 'idenplane:hmac:otp', 32),
      );
      const expected = createHmac('sha256', purposeKey)
        .update('123456', 'utf8')
        .digest('hex');
      expect(b.hmac('otp', '123456')).toBe(expected);
      // The previous key plays no part.
      expect(rotating.hmac('otp', '123456')).toBe(expected);
    });
  });
});

describe('key ring with decrypt-only keys (SECRETS_DECRYPT_KEY_<n>)', () => {
  const A = { WEBHOOK_SECRET_KEY: 'key-a', WEBHOOK_ENCRYPTION_SALT: 'salt-a' };
  const C = { WEBHOOK_SECRET_KEY: 'key-c', WEBHOOK_ENCRYPTION_SALT: 'salt-c' };
  // C is the new key; A and an older key Z only decrypt.
  const cWithOld = {
    ...C,
    SECRETS_DECRYPT_KEY_1: 'key-a',
    SECRETS_DECRYPT_SALT_1: 'salt-a',
    SECRETS_DECRYPT_KEY_2: 'key-z',
  };
  const a = cryptoWith(A);
  const c = cryptoWith(C);
  const ring = cryptoWith(cWithOld);

  it('derives each key from its own key and salt, the salt defaulting to the current one', () => {
    const env = keyRingFromEnv(cWithOld);
    expect(env.current.key).toEqual(deriveKey('key-c', 'salt-c'));
    expect(env.retired?.map((k) => k.key)).toEqual([
      deriveKey('key-a', 'salt-a'),
      deriveKey('key-z', 'salt-c'),
    ]);
    expect(env.retired?.map((k) => k.label)).toEqual([
      'SECRETS_DECRYPT_KEY_1',
      'SECRETS_DECRYPT_KEY_2',
    ]);
    expect(env.previous).toBeUndefined();
    expect(ring.hasPreviousKey()).toBe(false);
  });

  it('refuses a salt without its key, and ignores a key already configured', () => {
    expect(() =>
      keyRingFromEnv({ ...C, SECRETS_DECRYPT_SALT_1: 'salt-a' }),
    ).toThrow(KeyRingConfigError);
    const dup = keyRingFromEnv({ ...C, SECRETS_DECRYPT_KEY_1: 'key-c' });
    expect(dup.retired).toBeUndefined();
    expect(dup.duplicates).toEqual(['SECRETS_DECRYPT_KEY_1']);
  });

  it('reads values of the old keys in both formats, and says which key opened them', () => {
    const legacy = legacyEncrypt('key-a', 'salt-a', 'old-legacy');
    const envelope = a.encrypt('old-envelope');
    expect(ring.decrypt(legacy)).toBe('old-legacy');
    expect(ring.decryptSecret(envelope)).toBe('old-envelope');
    expect(ring.open(envelope)).toEqual({
      plaintext: 'old-envelope',
      slot: 'retired',
      keyId: a.currentKeyId,
    });
    expect(ring.open(legacy)?.slot).toBe('retired');
  });

  it('encrypts only with the current key, and keeps old ciphertext as it is', () => {
    const sealed = ring.encrypt('x');
    expect(parseEnvelope(sealed)?.keyId).toBe(c.currentKeyId);
    expect(c.decrypt(sealed)).toBe('x');
    const underA = a.encrypt('y');
    expect(ring.encryptSecret(underA)).toBe(underA);
  });

  it('describes every key without key material', () => {
    const keys = ring.describeKeys();
    expect(keys.map((k) => [k.role, k.source, k.label])).toEqual([
      ['active', 'env', 'WEBHOOK_SECRET_KEY'],
      ['decrypt-only', 'env', 'SECRETS_DECRYPT_KEY_1'],
      ['decrypt-only', 'env', 'SECRETS_DECRYPT_KEY_2'],
    ]);
    expect(keys[0].id).toBe(c.currentKeyId);
    expect(JSON.stringify(keys)).not.toContain(
      deriveKey('key-c', 'salt-c').toString('hex'),
    );
  });

  it('keys hmac with WEBHOOK_SECRET_KEY, whatever else is configured', () => {
    expect(ring.hmac('otp', '1')).toBe(c.hmac('otp', '1'));
  });
});

describe('key ring with KMS data keys', () => {
  const env = {
    WEBHOOK_SECRET_KEY: 'key-a',
    WEBHOOK_ENCRYPTION_SALT: 'salt-a',
  };
  const dataKey = (byte: number, expiresAt?: number) =>
    ringKey(Buffer.alloc(32, byte), {
      source: 'kms',
      label: 'aws-kms data key (alias/test)',
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    });

  it('an active data key encrypts; the environment key and the other data keys decrypt only', () => {
    const crypto = cryptoWith(env);
    const legacy = legacyEncrypt('key-a', 'salt-a', 'legacy');
    const underEnv = crypto.encrypt('env');
    const old = dataKey(1);
    const underOld = seal(composeRing(keyRingFromEnv(env), old, []), 'old');
    const active = dataKey(2);

    crypto.installDataKeys(active, [old]);

    const sealed = crypto.encrypt('new');
    expect(parseEnvelope(sealed)?.keyId).toBe(active.id);
    expect(crypto.currentKeyId).toBe(active.id);
    expect(crypto.open(sealed)?.slot).toBe('current');
    expect(crypto.open(underEnv)?.slot).toBe('retired');
    expect(crypto.open(underOld)?.plaintext).toBe('old');
    // The legacy format is the environment key's, never a data key's.
    expect(crypto.decrypt(legacy)).toBe('legacy');
    expect(crypto.describeKeys().map((k) => [k.role, k.source])).toEqual([
      ['active', 'kms'],
      ['decrypt-only', 'env'],
      ['decrypt-only', 'kms'],
    ]);
  });

  it('data keys that only decrypt leave the environment key current', () => {
    const crypto = cryptoWith(env);
    const before = crypto.currentKeyId;
    const dk = dataKey(3);
    crypto.installDataKeys(undefined, [dk]);
    expect(crypto.currentKeyId).toBe(before);
    const underDk = seal(composeRing(keyRingFromEnv(env), dk, []), 'dk');
    expect(crypto.open(underDk)).toEqual({
      plaintext: 'dk',
      slot: 'retired',
      keyId: dk.id,
    });
  });

  it('a data key past its time in memory neither encrypts nor decrypts', () => {
    const crypto = cryptoWith(env);
    const fresh = dataKey(4, Date.now() + 60_000);
    crypto.installDataKeys(fresh, []);
    const sealed = crypto.encrypt('v');
    crypto.installDataKeys(dataKey(4, Date.now() - 1), []);
    expect(() => crypto.encrypt('w')).toThrow(DataKeyExpiredError);
    expect(() => crypto.decrypt(sealed)).toThrow(DataKeyExpiredError);
    expect(() => crypto.decryptSecret(sealed)).toThrow(DataKeyExpiredError);
    // Values under the environment key are not affected.
    expect(crypto.decrypt(cryptoWith(env).encrypt('e'))).toBe('e');
    // Unwrapped again: usable again.
    crypto.installDataKeys(fresh, []);
    expect(crypto.decrypt(sealed)).toBe('v');
  });
});
