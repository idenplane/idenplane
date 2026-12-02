/**
 * The encrypted `credentials` section of a realm export (format version 2,
 * with `includeCredentials`): the users' password hashes and authenticator
 * (TOTP) seeds, encrypted with a key derived from a passphrase the admin
 * chooses, so a realm moves between environments without every user
 * resetting their password and enrolling MFA again.
 *
 * Envelope, version 1:
 *
 * ```json
 * {
 *   "format": "idenplane-credentials",
 *   "version": 1,
 *   "kdf": { "name": "scrypt", "N": 131072, "r": 8, "p": 1, "salt": "<base64>" },
 *   "cipher": "aes-256-gcm",
 *   "iv": "<base64, 12 bytes>",
 *   "ciphertext": "<base64>",
 *   "tag": "<base64, 16 bytes>"
 * }
 * ```
 *
 * The key is scrypt(passphrase, salt) (32 bytes). Everything but the
 * ciphertext and tag is bound to it as AES-GCM additional data, so changing
 * the KDF parameters, the salt or the IV makes decryption fail just like a
 * wrong passphrase or a modified ciphertext does. Decryption bounds the KDF
 * parameters, so a crafted file cannot make the server spend gigabytes of
 * memory on it.
 *
 * Pure (no Nest, no database): the passphrase is never logged or stored.
 */
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scrypt as scryptCallback,
  type ScryptOptions,
} from 'node:crypto';

export const CREDENTIALS_FORMAT = 'idenplane-credentials' as const;
export const CREDENTIALS_ENVELOPE_VERSION = 1;

/** OWASP's scrypt recommendation: N=2^17, r=8, p=1 (128 MiB). */
const DEFAULT_KDF = { N: 2 ** 17, r: 8, p: 1 } as const;
/** What decryption accepts: at most 256 MiB of memory. */
const MIN_LOG_N = 14;
const MAX_LOG_N = 18;
const MAX_R = 16;
const MAX_P = 4;
const MAX_MEMORY = 256 * 1024 * 1024;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export const MIN_PASSPHRASE_LENGTH = 12;
export const MAX_PASSPHRASE_LENGTH = 1024;

export interface CredentialsEnvelope {
  format: typeof CREDENTIALS_FORMAT;
  version: number;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  cipher: 'aes-256-gcm';
  iv: string;
  ciphertext: string;
  tag: string;
}

/** Why a credentials section could not be opened. */
export class CredentialsEnvelopeError extends Error {
  constructor(
    message: string,
    /** `passphrase`: wrong passphrase or modified file; `format`: not an envelope this server reads. */
    readonly reason: 'passphrase' | 'format',
  ) {
    super(message);
    this.name = 'CredentialsEnvelopeError';
  }
}

/** Why a passphrase is refused, or null. */
export function passphraseProblem(passphrase: unknown): string | null {
  if (typeof passphrase !== 'string' || !passphrase) {
    return 'a passphrase is required';
  }
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    return `the passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`;
  }
  if (passphrase.length > MAX_PASSPHRASE_LENGTH) {
    return `the passphrase must be at most ${MAX_PASSPHRASE_LENGTH} characters`;
  }
  return null;
}

function deriveKey(
  passphrase: string,
  salt: Buffer,
  params: { N: number; r: number; p: number },
): Promise<Buffer> {
  const options: ScryptOptions = {
    ...params,
    // scrypt needs 128 * N * r bytes; leave room above it.
    maxmem: 128 * params.N * params.r + 32 * 1024 * 1024,
  };
  return new Promise((resolve, reject) =>
    scryptCallback(
      passphrase.normalize('NFC'),
      salt,
      KEY_BYTES,
      options,
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );
}

/** The additional data: every field of the envelope but the ciphertext and tag. */
function additionalData(
  envelope: Omit<CredentialsEnvelope, 'ciphertext' | 'tag'>,
): Buffer {
  return Buffer.from(
    JSON.stringify([
      envelope.format,
      envelope.version,
      envelope.kdf.name,
      envelope.kdf.N,
      envelope.kdf.r,
      envelope.kdf.p,
      envelope.kdf.salt,
      envelope.cipher,
      envelope.iv,
    ]),
    'utf8',
  );
}

/** Encrypts `payload` (as JSON) with a key derived from `passphrase`. */
export async function sealCredentials(
  payload: unknown,
  passphrase: string,
  kdf: { N: number; r: number; p: number } = DEFAULT_KDF,
): Promise<CredentialsEnvelope> {
  const problem = passphraseProblem(passphrase);
  if (problem) throw new CredentialsEnvelopeError(problem, 'passphrase');
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = await deriveKey(passphrase, salt, kdf);
  const header = {
    format: CREDENTIALS_FORMAT,
    version: CREDENTIALS_ENVELOPE_VERSION,
    kdf: { name: 'scrypt' as const, ...kdf, salt: salt.toString('base64') },
    cipher: 'aes-256-gcm' as const,
    iv: iv.toString('base64'),
  };
  const cipher = createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(additionalData(header));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  key.fill(0);
  return {
    ...header,
    ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function base64(value: unknown, bytes?: number): Buffer | null {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    return null;
  }
  const out = Buffer.from(value, 'base64');
  if (bytes !== undefined && out.length !== bytes) return null;
  return out;
}

const isPowerOfTwo = (n: number) =>
  Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;

/** True when `value` looks like a credentials envelope (any version). */
export function isCredentialsEnvelope(value: unknown): boolean {
  return isRecord(value) && value['format'] === CREDENTIALS_FORMAT;
}

/**
 * Decrypts an envelope made by sealCredentials. Throws a
 * CredentialsEnvelopeError: `format` when it is not an envelope this server
 * reads, `passphrase` when the passphrase is wrong or the envelope was
 * modified (AES-GCM cannot tell the two apart).
 */
export async function openCredentials(
  envelope: unknown,
  passphrase: string,
): Promise<unknown> {
  const invalid = (message: string) =>
    new CredentialsEnvelopeError(`credentials: ${message}`, 'format');
  if (!isRecord(envelope) || envelope['format'] !== CREDENTIALS_FORMAT) {
    throw invalid('not an encrypted credentials section');
  }
  if (envelope['version'] !== CREDENTIALS_ENVELOPE_VERSION) {
    throw invalid(
      `version ${JSON.stringify(envelope['version'])} is not supported; this server reads version ${CREDENTIALS_ENVELOPE_VERSION}`,
    );
  }
  if (envelope['cipher'] !== 'aes-256-gcm') {
    throw invalid('cipher must be aes-256-gcm');
  }
  const kdf = envelope['kdf'];
  if (!isRecord(kdf) || kdf['name'] !== 'scrypt') {
    throw invalid('kdf must be scrypt');
  }
  const { N, r, p } = kdf;
  if (
    typeof N !== 'number' ||
    !isPowerOfTwo(N) ||
    N < 2 ** MIN_LOG_N ||
    N > 2 ** MAX_LOG_N ||
    typeof r !== 'number' ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > MAX_R ||
    typeof p !== 'number' ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > MAX_P ||
    128 * N * r > MAX_MEMORY
  ) {
    throw invalid('kdf parameters are out of range');
  }
  const saltText = kdf['salt'];
  const ivText = envelope['iv'];
  const salt = base64(saltText);
  const iv = base64(ivText, IV_BYTES);
  const tag = base64(envelope['tag'], TAG_BYTES);
  const ciphertext = base64(envelope['ciphertext']);
  if (
    typeof saltText !== 'string' ||
    typeof ivText !== 'string' ||
    !salt ||
    salt.length < SALT_BYTES ||
    !iv ||
    !tag ||
    !ciphertext
  ) {
    throw invalid(
      'salt, iv, tag and ciphertext must be base64 of the right length',
    );
  }
  const problem = passphraseProblem(passphrase);
  if (problem) throw new CredentialsEnvelopeError(problem, 'passphrase');

  const params = { N, r, p };
  const key = await deriveKey(passphrase, salt, params);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(
      additionalData({
        format: CREDENTIALS_FORMAT,
        version: CREDENTIALS_ENVELOPE_VERSION,
        kdf: { name: 'scrypt', ...params, salt: saltText },
        cipher: 'aes-256-gcm',
        iv: ivText,
      }),
    );
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return JSON.parse(plain.toString('utf8')) as unknown;
  } catch {
    throw new CredentialsEnvelopeError(
      'the credentials could not be decrypted: the passphrase is wrong, or the file was modified',
      'passphrase',
    );
  } finally {
    key.fill(0);
  }
}
