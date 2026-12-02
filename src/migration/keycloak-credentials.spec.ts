import * as OTPAuth from 'otpauth';
import {
  base32Encode,
  keycloakOtp,
  normalizeBase32,
} from './keycloak-credentials.js';
import type { KeycloakCredential } from './keycloak-types.js';

/** A Keycloak 7+ OTP credential. */
const otp = (
  secret: string,
  data: Record<string, unknown> = {},
  extra: Partial<KeycloakCredential> = {},
): KeycloakCredential => ({
  type: 'otp',
  secretData: JSON.stringify({ value: secret }),
  credentialData: JSON.stringify({
    subType: 'totp',
    digits: 6,
    counter: 0,
    period: 30,
    algorithm: 'HmacSHA1',
    ...data,
  }),
  ...extra,
});

describe('keycloakOtp', () => {
  // Keycloak's own secrets are random characters, used as UTF-8 bytes.
  const SEED = 'Kx7rPqLm2Nw9TzVb4Y';

  it('maps a TOTP credential, the secret as the bytes of its text', () => {
    const { totp, warnings } = keycloakOtp([otp(SEED)]);
    expect(warnings).toEqual([]);
    expect(totp).toEqual({
      base32: base32Encode(Buffer.from(SEED, 'utf8')),
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
    });
  });

  it('gives the codes the Keycloak authenticator app shows', () => {
    // What Keycloak puts in the QR code: base32 of the secret's bytes.
    const app = new OTPAuth.TOTP({
      secret: OTPAuth.Secret.fromUTF8(SEED),
      algorithm: 'SHA256',
      digits: 8,
      period: 60,
    });
    const { totp } = keycloakOtp([
      otp(SEED, { algorithm: 'HmacSHA256', digits: 8, period: 60 }),
    ]);
    const here = new OTPAuth.TOTP({
      secret: OTPAuth.Secret.fromBase32(totp!.base32),
      algorithm: totp!.algorithm,
      digits: totp!.digits,
      period: totp!.period,
    });
    const at = 1_700_000_000_000;
    expect(here.generate({ timestamp: at })).toBe(
      app.generate({ timestamp: at }),
    );
  });

  it('keeps a base32 secret (secretEncoding BASE32) as it is', () => {
    const { totp } = keycloakOtp([
      otp('jbsw y3dp ehpk 3pxp', { secretEncoding: 'BASE32' }),
    ]);
    expect(totp?.base32).toBe('JBSWY3DPEHPK3PXP');
  });

  it('reads the pre-7 form, with the fields on the credential', () => {
    const { totp } = keycloakOtp([
      {
        type: 'totp',
        value: SEED,
        digits: 8,
        period: 30,
        algorithm: 'HmacSHA512',
      },
    ]);
    expect(totp).toMatchObject({ algorithm: 'SHA512', digits: 8 });
  });

  it('defaults digits, period and algorithm like Keycloak', () => {
    const { totp } = keycloakOtp([
      {
        type: 'otp',
        secretData: JSON.stringify({ value: SEED }),
        credentialData: '{}',
      },
    ]);
    expect(totp).toMatchObject({ algorithm: 'SHA1', digits: 6, period: 30 });
  });

  it('skips HOTP with a warning', () => {
    const { totp, warnings } = keycloakOtp([
      otp(SEED, { subType: 'hotp', counter: 4 }),
    ]);
    expect(totp).toBeUndefined();
    expect(warnings[0]).toMatch(/counter-based \(HOTP\)/);
  });

  it.each([
    [{ algorithm: 'HmacMD5' }, /algorithm 'HmacMD5'/],
    [{ digits: 4 }, /4-digit codes/],
    [{ period: 5 }, /period of 5 seconds/],
    [{ secretEncoding: 'BASE64' }, /encoding "BASE64"/],
  ])('skips unsupported parameters %j', (data, message) => {
    const { totp, warnings } = keycloakOtp([otp(SEED, data)]);
    expect(totp).toBeUndefined();
    expect(warnings[0]).toMatch(message);
  });

  it('skips a credential without a secret, and an invalid base32 one', () => {
    expect(
      keycloakOtp([{ type: 'otp', credentialData: '{}' }]).warnings[0],
    ).toMatch(/no secret/);
    expect(
      keycloakOtp([otp('not base32!', { secretEncoding: 'BASE32' })])
        .warnings[0],
    ).toMatch(/not a valid key/);
  });

  it('takes the first authenticator by priority and names the others', () => {
    const { totp, warnings } = keycloakOtp([
      otp('second-secret-value-1', {}, { priority: 20, userLabel: 'Tablet' }),
      otp('first-secret-value-12', {}, { priority: 10, userLabel: 'Phone' }),
    ]);
    expect(totp?.base32).toBe(
      base32Encode(Buffer.from('first-secret-value-12')),
    );
    expect(warnings).toEqual([
      expect.stringMatching(/^OTP credential 'Tablet' not imported: .*one/),
    ]);
  });

  it('names passkeys, which are not imported', () => {
    const { warnings } = keycloakOtp([
      { type: 'password' },
      { type: 'webauthn', credentialData: '{}' },
      { type: 'webauthn-passwordless', credentialData: '{}' },
    ]);
    expect(warnings).toEqual([
      expect.stringMatching(
        /^2 passkey\/WebAuthn credential\(s\) not imported/,
      ),
    ]);
  });

  it('names recovery codes, which are not imported', () => {
    expect(
      keycloakOtp([{ type: 'recovery-authn-codes', credentialData: '{}' }])
        .warnings,
    ).toEqual([expect.stringMatching(/^recovery codes not imported/)]);
  });

  it('ignores users without OTP credentials', () => {
    expect(keycloakOtp(undefined)).toEqual({ warnings: [] });
    expect(keycloakOtp([{ type: 'password' }])).toEqual({ warnings: [] });
  });
});

describe('base32', () => {
  it('encodes like RFC 4648 without padding', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Encode(Buffer.from('f'))).toBe('MY');
  });

  it('normalizes and rejects', () => {
    expect(normalizeBase32('mzxw-6ytb-oi==')).toBe('MZXW6YTBOI');
    expect(normalizeBase32('MZXW1')).toBeNull();
    expect(normalizeBase32('MZXW')).toBeNull();
  });
});
