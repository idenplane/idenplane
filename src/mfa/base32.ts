/**
 * Base32 (RFC 4648) for TOTP seeds, which authenticator apps and
 * UserCredential.secretKey (once decrypted) hold in that form.
 */

/** HMAC keys longer than this are not seeds anyone enrolled. */
export const MAX_SECRET_BYTES = 256;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32 without padding. */
export function base32Encode(bytes: Buffer): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/**
 * A base32 string as Idenplane stores it (upper case, no spaces or
 * padding), or null when it is not base32 (or decodes to nothing).
 */
export function normalizeBase32(value: string): string | null {
  let out = '';
  for (const ch of value.toUpperCase()) {
    if (ch === ' ' || ch === '-' || ch === '=') continue;
    if (!BASE32_ALPHABET.includes(ch)) return null;
    out += ch;
  }
  // Fewer than 8 characters is less than 5 bytes: no real seed.
  if (out.length < 8 || (out.length * 5) / 8 > MAX_SECRET_BYTES) return null;
  return out;
}
