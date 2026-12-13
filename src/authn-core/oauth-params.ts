export interface AuthorizeParams {
  response_type: string;
  response_mode?: string;
  client_id: string;
  redirect_uri: string;
  scope?: string;
  state?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  nonce?: string;
  /** Space-separated list of requested ACR values (highest preference first). */
  acr_values?: string;
  /**
   * OIDC prompt parameter.
   * - none: return error if user is not authenticated
   * - login: force re-authentication
   * - consent: show consent screen
   * - select_account: show the sign-in page, as for login (as in
   *   Keycloak: one account per browser, so choosing one is signing in)
   */
  prompt?: string;
  /**
   * RFC 8707 resource indicators: the APIs the access token is for. One
   * URI, or several, repeated or (as the hosted forms carry them)
   * space-separated.
   */
  resource?: string | string[];
  /**
   * RFC 9449 §10: the JWK SHA-256 thumbprint of the DPoP key the client
   * will redeem the code with. The code is bound to it.
   */
  dpop_jkt?: string;
}

/**
 * The OAuth authorization request parameters the hosted forms (login,
 * registration, MFA) carry through as hidden fields and redirects.
 */
export const OAUTH_FORM_PARAM_KEYS = [
  'client_id',
  'redirect_uri',
  'response_type',
  'response_mode',
  'scope',
  'state',
  'nonce',
  'code_challenge',
  'code_challenge_method',
  // Kept through the form so a fresh sign-in honours prompt=consent.
  'prompt',
  // RFC 8707: the APIs the access token is for (space-separated if several).
  'resource',
  // RFC 9449 §10: the DPoP key the code is bound to.
  'dpop_jkt',
] as const;

/**
 * The parameters the authorization endpoint relays to the login page. Only
 * these are forwarded, to prevent open-redirect and parameter-injection
 * attacks via arbitrary query string forwarding.
 */
export const OAUTH_RELAY_PARAM_KEYS = [
  ...OAUTH_FORM_PARAM_KEYS,
  'acr_values',
  'login_hint',
  // Names the identity provider to sign in with (Keycloak's kc_idp_hint):
  // the login page sends the browser straight to it when it is enabled.
  'kc_idp_hint',
] as const;

/** The non-empty values of `keys` in `src`, in the order of `keys`. */
export function pickOAuthParams(
  src: Record<string, unknown>,
  keys: readonly string[],
): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const key of keys) {
    const value = src[key];
    if (typeof value === 'string' && value) picked[key] = value;
  }
  return picked;
}
