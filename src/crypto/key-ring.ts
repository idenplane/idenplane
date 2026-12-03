import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  scryptSync,
} from 'crypto';

/**
 * The keys that encrypt secrets at rest:
 *
 * - the current (active) key, which encrypts: WEBHOOK_SECRET_KEY +
 *   WEBHOOK_ENCRYPTION_SALT, or a data key of an external KMS
 *   (SECRETS_KMS_PROVIDER, see kms/);
 * - optionally the previous key, which only decrypts while the start-up
 *   sweep moves every stored value to the current key (SecretsAtRestService):
 *   WEBHOOK_SECRET_KEY_PREVIOUS + WEBHOOK_ENCRYPTION_SALT_PREVIOUS (either may
 *   be left out to reuse the current value);
 * - any number of decrypt-only ("retired") keys: SECRETS_DECRYPT_KEY_<n> +
 *   SECRETS_DECRYPT_SALT_<n> (the salt defaults to WEBHOOK_ENCRYPTION_SALT),
 *   and the KMS data keys that are not active. Values under them stay
 *   readable and are moved to the current key only when an admin runs the
 *   re-encryption job, so a key can be replaced without downtime.
 *
 * Each environment key is derived with scrypt from a raw secret and a salt.
 * A KMS data key is 32 random bytes, kept in the database wrapped by the KMS
 * and in memory only unwrapped, for a limited time (`expiresAt`).
 *
 * Ciphertext format, AES-256-GCM:
 *
 * - envelope (written from 0.8): `ek1.<key id>.<base64(iv | tag | data)>`,
 *   the `ek1.<key id>` prefix bound as additional authenticated data. The key
 *   id names the key, so decryption needs no trial and error. Every key,
 *   environment or KMS, writes this format.
 * - legacy (written before): `base64(iv | tag | data)`, no key id. Only an
 *   environment key can have written it: it is tried with the environment
 *   keys, current first; the GCM tag makes a wrong key fail reliably.
 */

export const ALGORITHM = 'aes-256-gcm';
export const IV_BYTES = 12; // 96-bit IV recommended for GCM
export const TAG_BYTES = 16; // 128-bit authentication tag

/** Prefix of the envelope format; `.` is not a base64 character. */
export const ENVELOPE_PREFIX = 'ek1.';
/** Length of a key id: 4 bytes of HKDF output, as hex. */
export const KEY_ID_LENGTH = 8;

/** Default/placeholder values that must never be used in production. */
export const DEFAULT_WEBHOOK_SECRET_KEY = 'dev-webhook-secret-key-replace-me';
export const DEFAULT_WEBHOOK_ENCRYPTION_SALT = 'idenplane-webhook-salt';

/** `SECRETS_DECRYPT_KEY_<n>`: a decrypt-only key. */
const DECRYPT_KEY_VAR = /^SECRETS_DECRYPT_KEY_(\d{1,3})$/;
/** `SECRETS_DECRYPT_SALT_<n>`: its salt. */
const DECRYPT_SALT_VAR = /^SECRETS_DECRYPT_SALT_(\d{1,3})$/;

export interface RingKey {
  /** Short public identifier, derived from the key (never key bytes). */
  readonly id: string;
  readonly key: Buffer;
  /** Where the key comes from, for messages: an env variable or a KMS. */
  readonly label?: string;
  /** `kms` for a data key wrapped by an external KMS. Default `env`. */
  readonly source?: 'env' | 'kms';
  /**
   * A KMS data key is usable until then (ms since the epoch); it is
   * unwrapped again before (DataKeysService). Unset: no limit.
   */
  readonly expiresAt?: number;
}

export interface KeyRing {
  readonly current: RingKey;
  readonly previous?: RingKey;
  /** Decrypt-only keys, moved away from by the re-encryption job. */
  readonly retired?: readonly RingKey[];
  /** The previous key was configured but derives the same key as current. */
  readonly previousIsCurrent?: boolean;
  /** Decrypt-only keys that derive a key already in the ring (ignored). */
  readonly duplicates?: readonly string[];
}

/**
 * Which ring key opened a value: the current one, the previous one (moved
 * by the start-up sweep), or a decrypt-only one (moved by the job).
 */
export type KeySlot = 'current' | 'previous' | 'retired';

/** Thrown for a well-formed envelope that no key of the ring opens. */
export class UnreadableSecretError extends Error {
  constructor(keyId: string) {
    super(
      `A stored secret is encrypted with key ${keyId}, which is none of the configured keys (WEBHOOK_SECRET_KEY, WEBHOOK_SECRET_KEY_PREVIOUS, SECRETS_DECRYPT_KEY_<n>, KMS data keys), or the value is damaged`,
    );
    this.name = 'UnreadableSecretError';
  }
}

/**
 * Thrown when the key a value needs is a KMS data key whose time in memory
 * ran out and that could not be unwrapped again (the KMS is unreachable, or
 * access to the KMS key was revoked).
 */
export class DataKeyExpiredError extends Error {
  constructor(key: RingKey) {
    super(
      `The KMS data key ${key.id} expired from memory and could not be unwrapped again; check that the KMS (${key.label ?? 'kms'}) is reachable and that this instance may still use its key`,
    );
    this.name = 'DataKeyExpiredError';
  }
}

/** Thrown for key variables that cannot work together. */
export class KeyRingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyRingConfigError';
  }
}

/** The 32-byte AES key for a raw secret and salt (scrypt N=2^14, r=8, p=1). */
export function deriveKey(raw: string, salt: string): Buffer {
  return scryptSync(raw, salt, 32);
}

/** The public id of a key: HKDF-SHA256 under its own label, 4 bytes, hex. */
export function keyIdOf(key: Buffer): string {
  return Buffer.from(
    hkdfSync('sha256', key, Buffer.alloc(0), 'idenplane:key-id', 4),
  ).toString('hex');
}

/** A ring key for these key bytes. */
export function ringKey(
  key: Buffer,
  options: Omit<RingKey, 'id' | 'key'> = {},
): RingKey {
  return { id: keyIdOf(key), key, ...options };
}

/**
 * The decrypt-only keys configured as SECRETS_DECRYPT_KEY_<n> (with
 * SECRETS_DECRYPT_SALT_<n>, defaulting to `defaultSalt`), by `n`.
 */
function decryptOnlyKeys(
  env: NodeJS.ProcessEnv,
  defaultSalt: string,
): RingKey[] {
  const numbers = new Set<number>();
  for (const name of Object.keys(env)) {
    const key = DECRYPT_KEY_VAR.exec(name);
    if (key && env[name]) numbers.add(Number(key[1]));
    const salt = DECRYPT_SALT_VAR.exec(name);
    if (salt && env[name] && !env[`SECRETS_DECRYPT_KEY_${salt[1]}`]) {
      throw new KeyRingConfigError(
        `${name} is set but SECRETS_DECRYPT_KEY_${salt[1]} is not: a decrypt-only key needs its key, and its salt only if that differs from WEBHOOK_ENCRYPTION_SALT.`,
      );
    }
  }
  return [...numbers]
    .sort((a, b) => a - b)
    .map((n) =>
      ringKey(
        deriveKey(
          env[`SECRETS_DECRYPT_KEY_${n}`]!,
          env[`SECRETS_DECRYPT_SALT_${n}`] || defaultSalt,
        ),
        { label: `SECRETS_DECRYPT_KEY_${n}`, source: 'env' },
      ),
    );
}

/** The key ring configured by these environment variables. */
export function keyRingFromEnv(env: NodeJS.ProcessEnv): KeyRing {
  const raw = env['WEBHOOK_SECRET_KEY'] ?? DEFAULT_WEBHOOK_SECRET_KEY;
  const salt =
    env['WEBHOOK_ENCRYPTION_SALT'] ?? DEFAULT_WEBHOOK_ENCRYPTION_SALT;
  const current = ringKey(deriveKey(raw, salt), {
    label: 'WEBHOOK_SECRET_KEY',
    source: 'env',
  });

  let previous: RingKey | undefined;
  let previousIsCurrent = false;
  const previousRaw = env['WEBHOOK_SECRET_KEY_PREVIOUS'] || undefined;
  const previousSalt = env['WEBHOOK_ENCRYPTION_SALT_PREVIOUS'] || undefined;
  if (previousRaw || previousSalt) {
    const key = ringKey(deriveKey(previousRaw ?? raw, previousSalt ?? salt), {
      label: 'WEBHOOK_SECRET_KEY_PREVIOUS',
      source: 'env',
    });
    if (key.key.equals(current.key)) previousIsCurrent = true;
    else previous = key;
  }

  const retired: RingKey[] = [];
  const duplicates: string[] = [];
  for (const key of decryptOnlyKeys(env, salt)) {
    const known = [current, previous, ...retired].some(
      (k) => k && k.key.equals(key.key),
    );
    if (known) duplicates.push(key.label!);
    else retired.push(key);
  }

  return {
    current,
    ...(previous ? { previous } : {}),
    ...(retired.length > 0 ? { retired } : {}),
    ...(previousIsCurrent ? { previousIsCurrent } : {}),
    ...(duplicates.length > 0 ? { duplicates } : {}),
  };
}

/**
 * The environment's ring with KMS data keys added. `active` (if any) becomes
 * the current key, and the environment's current key decrypts only (it
 * still reads the values written before, and the legacy format); the other
 * data keys decrypt only.
 */
export function composeRing(
  envRing: KeyRing,
  active: RingKey | undefined,
  decryptOnly: readonly RingKey[],
): KeyRing {
  const others = decryptOnly.filter((k) => k.id !== active?.id);
  if (!active) {
    if (others.length === 0) return envRing;
    return { ...envRing, retired: [...(envRing.retired ?? []), ...others] };
  }
  return {
    ...envRing,
    current: active,
    retired: [envRing.current, ...(envRing.retired ?? []), ...others],
  };
}

/** The parts of a well-formed envelope, or undefined for anything else. */
export function parseEnvelope(
  value: string,
): { keyId: string; aad: Buffer; packed: Buffer } | undefined {
  // Values can come from request bodies (imports, admin APIs); an array or
  // object must never be treated as an envelope.
  if (typeof value !== 'string') return undefined;
  if (!value.startsWith(ENVELOPE_PREFIX)) return undefined;
  const dot = ENVELOPE_PREFIX.length + KEY_ID_LENGTH;
  if (value.charAt(dot) !== '.') return undefined;
  const keyId = value.slice(ENVELOPE_PREFIX.length, dot);
  for (const c of keyId) {
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return undefined;
  }
  const body = value.slice(dot + 1);
  const packed = Buffer.from(body, 'base64');
  // Canonical base64 only: Buffer.from skips characters it does not know.
  if (packed.length < IV_BYTES + TAG_BYTES) return undefined;
  if (packed.toString('base64') !== body) return undefined;
  return { keyId, aad: Buffer.from(value.slice(0, dot), 'utf8'), packed };
}

/** True for a value in the envelope format (whether or not it opens). */
export function isEnvelope(value: string): boolean {
  return parseEnvelope(value) !== undefined;
}

/** Throws if a KMS data key's time in memory ran out. */
function usable(key: RingKey, now = Date.now()): RingKey {
  if (key.expiresAt !== undefined && now >= key.expiresAt) {
    throw new DataKeyExpiredError(key);
  }
  return key;
}

/** Encrypt under the current key, in the envelope format. */
export function seal(ring: KeyRing, plaintext: string): string {
  const current = usable(ring.current);
  const prefix = `${ENVELOPE_PREFIX}${current.id}`;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, current.key, iv);
  cipher.setAAD(Buffer.from(prefix, 'utf8'));
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const packed = Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  return `${prefix}.${packed.toString('base64')}`;
}

function openPacked(key: Buffer, packed: Buffer, aad?: Buffer): string {
  const iv = packed.subarray(0, IV_BYTES);
  const tag = packed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const encrypted = packed.subarray(IV_BYTES + TAG_BYTES);
  // The full 128-bit tag: without authTagLength, GCM accepts a tag as
  // short as 4 bytes, so a short plaintext value could pass for ciphertext
  // far more often than a forged full tag would.
  const decipher = createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: TAG_BYTES,
  });
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return decipher.update(encrypted).toString('utf8') + decipher.final('utf8');
}

/** Every key of the ring with its slot, current first. */
export function ringSlots(ring: KeyRing): Array<[KeySlot, RingKey]> {
  return [
    ['current', ring.current],
    ...(ring.previous
      ? [['previous', ring.previous] as [KeySlot, RingKey]]
      : []),
    ...(ring.retired ?? []).map((k) => ['retired', k] as [KeySlot, RingKey]),
  ];
}

/**
 * Decrypt with whichever ring key the value belongs to, and say which; or
 * undefined if no ring key opens it (plaintext, another key, or damage).
 * Throws DataKeyExpiredError if the value's key is a KMS data key no longer
 * usable.
 */
export function tryOpen(
  ring: KeyRing,
  value: string,
): { plaintext: string; slot: KeySlot; keyId: string } | undefined {
  const envelope = parseEnvelope(value);
  if (envelope) {
    // Several keys are tried only in the 1-in-2^32 case that their ids collide.
    for (const [slot, key] of ringSlots(ring)) {
      if (key.id !== envelope.keyId) continue;
      try {
        return {
          plaintext: openPacked(usable(key).key, envelope.packed, envelope.aad),
          slot,
          keyId: key.id,
        };
      } catch (err) {
        if (err instanceof DataKeyExpiredError) throw err;
        // try the next key with this id
      }
    }
    return undefined;
  }
  const packed = Buffer.from(value, 'base64');
  if (packed.length < IV_BYTES + TAG_BYTES) return undefined;
  // The legacy format predates KMS data keys: only environment keys.
  for (const [slot, key] of ringSlots(ring)) {
    if (key.source === 'kms') continue;
    try {
      return { plaintext: openPacked(key.key, packed), slot, keyId: key.id };
    } catch {
      // try the next key
    }
  }
  return undefined;
}

/**
 * Shaped like ciphertext: an envelope, or canonical base64 of at least
 * IV (12) + tag (16) + 1 bytes (the legacy format). Checked without a
 * regular expression.
 */
export function looksEncrypted(value: string): boolean {
  if (isEnvelope(value)) return true;
  if (value.length < 40 || value.length % 4 !== 0) return false;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length >= 29 && bytes.toString('base64') === value;
}
