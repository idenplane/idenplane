import type { KmsProviderName } from './kms-config.js';

/** Bytes of a data key: an AES-256 key. */
export const DATA_KEY_BYTES = 32;

/** A fresh data key, in plaintext and as the KMS wrapped it. */
export interface GeneratedDataKey {
  plaintext: Buffer;
  /** Opaque text to store; only the KMS can turn it back into the key. */
  wrapped: string;
}

/**
 * An external key management service that wraps data keys (envelope
 * encryption): the KMS key never leaves the KMS, the data key encrypts the
 * secrets, and the database keeps the data key only wrapped.
 */
export interface KmsProvider {
  readonly name: KmsProviderName;
  /** The KMS key data keys are wrapped with, as configured. */
  readonly keyRef: string;
  /** A new 256-bit data key, wrapped by the KMS key. */
  generateDataKey(): Promise<GeneratedDataKey>;
  /** The plaintext of a data key wrapped by `keyRef` (the stored one). */
  unwrap(wrapped: string, keyRef: string): Promise<Buffer>;
}

/** A 32-byte key, or an error naming the provider. */
export function checkDataKey(
  provider: KmsProviderName,
  key: Uint8Array | undefined,
): Buffer {
  if (!key || key.length !== DATA_KEY_BYTES) {
    throw new Error(
      `${provider} returned a data key of ${key?.length ?? 0} bytes; expected ${DATA_KEY_BYTES}`,
    );
  }
  return Buffer.from(key);
}
