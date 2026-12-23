import { ACR_PASSWORD } from '../authn-core/acr.js';
import type { AuthContext } from '../authn-core/auth-context.js';
import type { VerifiedFactor } from '../mfa/mfa.service.js';

/** Audit names distinguish factors that share the same token AMR. */
export const MFA_EVENT_METHOD = {
  totp: 'totp',
  recovery: 'recovery_code',
  webauthn: 'webauthn',
  sms: 'sms',
  email: 'email',
} as const satisfies Record<VerifiedFactor, string>;

/** Match the code exchange's defaults, including no known methods for a broker. */
export function loginEventDetails({ acr, amr }: AuthContext) {
  return { acr: acr ?? ACR_PASSWORD, amr: amr ?? [] };
}
