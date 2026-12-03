/** The browser SSO (login) session. */
export const SESSION_COOKIE = 'IDENPLANE_SESSION';

/** A pending second-factor challenge after the first factor succeeded. */
export const MFA_CHALLENGE_COOKIE = 'IDENPLANE_MFA_CHALLENGE';

/** A pending required-MFA enrolment after the first factor succeeded. */
export const MFA_ENROLLMENT_COOKIE = 'IDENPLANE_MFA_ENROLLMENT';

/** A pending SAML AuthnRequest while the user signs in. */
export const SAML_REQUEST_COOKIE = 'IDENPLANE_SAML_REQUEST';

/** The browser's handle for its pending passkey sign-in challenge. */
export const WEBAUTHN_LOGIN_COOKIE = 'IDENPLANE_WEBAUTHN_LOGIN';

/**
 * The browser's handle for its server-side login transaction while a bound
 * authentication flow runs (see AuthnTransactionStore). The value is a random
 * token; only its hash is stored, and it rotates once the user is identified.
 */
export const AUTHN_TXN_COOKIE = 'IDENPLANE_AUTHN_TXN';

/**
 * A device verification (RFC 8628) waiting for the user to sign in and
 * confirm: an opaque handle to the server-side request, never the user_code.
 */
export const DEVICE_REQUEST_COOKIE = 'IDENPLANE_DEVICE_REQUEST';

/**
 * The organization admin portal page to return to after the user signed in
 * again to confirm a sensitive change (a path, checked on use).
 */
export const ORG_REAUTH_COOKIE = 'IDENPLANE_ORG_REAUTH';

/** Whether `path` is a page of the realm's organization admin portal. */
export function isOrgPortalPath(realmName: string, path: unknown): boolean {
  if (typeof path !== 'string' || path.length > 512) return false;
  const base = `/realms/${realmName}/account/organizations/`;
  return (
    path.startsWith(base) &&
    /^[A-Za-z0-9._~%/-]*$/.test(path.slice(base.length)) &&
    !path.includes('//') &&
    !path.includes('/../') &&
    !path.endsWith('/..')
  );
}
