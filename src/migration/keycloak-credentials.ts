import type { KeycloakCredential } from './keycloak-types.js';
import {
  base32Encode,
  MAX_SECRET_BYTES,
  normalizeBase32,
} from '../mfa/base32.js';

export { base32Encode, normalizeBase32 };

/** A TOTP factor in Idenplane's terms (UserCredential `totp`). */
export interface ImportedTotp {
  /** The seed, base32 without padding. */
  base32: string;
  algorithm: 'SHA1' | 'SHA256' | 'SHA512';
  digits: number;
  period: number;
}

export interface KeycloakOtpImport {
  totp?: ImportedTotp;
  /** Why credentials were left out, for the migration report. */
  warnings: string[];
}

/** Digits and periods a sign-in checks codes with. */
const MIN_DIGITS = 6;
const MAX_DIGITS = 8;
const MIN_PERIOD = 10;
const MAX_PERIOD = 300;
/** Keycloak's algorithm names (`HmacSHA1`, ...) in Idenplane's terms. */
function totpAlgorithm(value: unknown): ImportedTotp['algorithm'] | null {
  if (value === undefined || value === null || value === '') return 'SHA1';
  if (typeof value !== 'string') return null;
  const name = value.toUpperCase().replace(/^HMAC/, '').replace('-', '');
  return name === 'SHA1' || name === 'SHA256' || name === 'SHA512'
    ? name
    : null;
}

function parseJson(value: string | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function intOr(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) ? n : NaN;
}

/** The OTP credentials of a user, Keycloak 7+ or the older flat form. */
function isOtp(c: KeycloakCredential): boolean {
  return c.type === 'otp' || c.type === 'totp' || c.type === 'hotp';
}

const WEBAUTHN_TYPES = new Set(['webauthn', 'webauthn-passwordless']);

/**
 * A Keycloak user's OTP credentials as one Idenplane TOTP factor.
 *
 * Keycloak 7+ writes `secretData` `{"value": "<secret>"}` and
 * `credentialData` `{"subType": "totp"|"hotp", "digits", "period",
 * "counter", "algorithm": "HmacSHA1", "secretEncoding"}`; older exports have
 * `type: "totp"|"hotp"` and the fields on the credential. The secret is the
 * HMAC key as text (its UTF-8 bytes are the key, which is what Keycloak puts
 * in the QR code, base32-encoded), unless `secretEncoding` is `BASE32`.
 *
 * Idenplane has one TOTP factor per user: the first OTP credential
 * Keycloak would offer (lowest `priority`) is taken, the others are named in
 * the warnings. HOTP (counter-based) codes are not supported, and passkeys
 * (WebAuthn) are not imported: both are left out with a warning.
 */
export function keycloakOtp(
  credentials: KeycloakCredential[] | undefined,
): KeycloakOtpImport {
  const warnings: string[] = [];
  const all = credentials ?? [];
  const otps = all
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => isOtp(c))
    .sort(
      (a, b) =>
        (a.c.priority ?? Number.MAX_SAFE_INTEGER) -
          (b.c.priority ?? Number.MAX_SAFE_INTEGER) || a.i - b.i,
    )
    .map(({ c }) => c);

  const webauthn = all.filter((c) => WEBAUTHN_TYPES.has(c.type)).length;
  if (webauthn) {
    warnings.push(
      `${webauthn} passkey/WebAuthn credential(s) not imported: a passkey is bound to the Keycloak host name (its relying party ID), and the export does not say whether it is synced or device-bound; the user registers it again`,
    );
  }
  if (all.some((c) => c.type === 'recovery-authn-codes')) {
    warnings.push(
      'recovery codes not imported: Keycloak stores them hashed with its own scheme; the user generates new ones',
    );
  }

  let totp: ImportedTotp | undefined;
  for (const c of otps) {
    const label = c.userLabel ? ` '${c.userLabel}'` : '';
    const mapped = mapOtp(c);
    if ('skip' in mapped) {
      warnings.push(`OTP credential${label} not imported: ${mapped.skip}`);
      continue;
    }
    if (totp) {
      warnings.push(
        `OTP credential${label} not imported: Idenplane keeps one authenticator per user, and an earlier one was imported`,
      );
      continue;
    }
    totp = mapped;
  }
  return { totp, warnings };
}

function mapOtp(c: KeycloakCredential): ImportedTotp | { skip: string } {
  const secretData = parseJson(c.secretData);
  const data = parseJson(c.credentialData);
  const modern = c.secretData !== undefined || c.credentialData !== undefined;
  const subType = modern
    ? typeof data['subType'] === 'string'
      ? data['subType']
      : 'totp'
    : c.type;
  if (subType === 'hotp') {
    return {
      skip: 'it is a counter-based (HOTP) code generator, which Idenplane does not support; the user enrols an authenticator app again',
    };
  }
  if (subType !== 'totp' && subType !== 'otp') {
    return { skip: `OTP type '${String(subType)}' is not supported` };
  }

  const secret = modern ? secretData['value'] : c.value;
  if (typeof secret !== 'string' || !secret) {
    return { skip: 'the export holds no secret for it' };
  }
  const encoding = modern ? data['secretEncoding'] : undefined;
  let base32: string | null;
  if (typeof encoding === 'string' && encoding.toUpperCase() === 'BASE32') {
    base32 = normalizeBase32(secret);
  } else if (encoding === undefined || encoding === null || encoding === '') {
    const bytes = Buffer.from(secret, 'utf8');
    base32 = bytes.length <= MAX_SECRET_BYTES ? base32Encode(bytes) : null;
  } else {
    return {
      skip: `secret encoding ${JSON.stringify(encoding)} is not supported`,
    };
  }
  if (!base32) return { skip: 'its secret is not a valid key' };

  const algorithm = totpAlgorithm(modern ? data['algorithm'] : c.algorithm);
  if (!algorithm) {
    return {
      skip: `algorithm '${String(modern ? data['algorithm'] : c.algorithm)}' is not supported (HmacSHA1, HmacSHA256 and HmacSHA512 are)`,
    };
  }
  const digits = intOr(modern ? data['digits'] : c.digits, 6);
  if (!(digits >= MIN_DIGITS && digits <= MAX_DIGITS)) {
    return {
      skip: `${String(modern ? data['digits'] : c.digits)}-digit codes are not supported (${MIN_DIGITS} to ${MAX_DIGITS} digits are)`,
    };
  }
  const period = intOr(modern ? data['period'] : c.period, 30);
  if (!(period >= MIN_PERIOD && period <= MAX_PERIOD)) {
    return {
      skip: `a code period of ${String(modern ? data['period'] : c.period)} seconds is not supported (${MIN_PERIOD} to ${MAX_PERIOD} are)`,
    };
  }
  return { base32, algorithm, digits, period };
}
