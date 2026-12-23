import type * as OTPAuth from 'otpauth';

/** Generate a test code a given number of 30-second steps from now. */
export function codeAt(totp: OTPAuth.TOTP, steps: number): string {
  return totp.generate({ timestamp: Date.now() + steps * 30_000 });
}

const sentCodes = new WeakMap<OTPAuth.TOTP, Set<string>>();

/** Enrolment and sign-in each spend a code, even within the same step. */
export async function freshCode(totp: OTPAuth.TOTP): Promise<string> {
  const sent = sentCodes.get(totp) ?? new Set<string>();
  sentCodes.set(totp, sent);
  for (;;) {
    // A previous-step code can expire between generation and verification.
    const leftInStep = 30_000 - (Date.now() % 30_000);
    for (const step of leftInStep > 5_000 ? [0, 1, -1] : [0, 1]) {
      const code = codeAt(totp, step);
      if (!sent.has(code)) {
        sent.add(code);
        return code;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, leftInStep + 50));
  }
}
