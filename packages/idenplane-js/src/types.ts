/** Configuration for creating an IdenplaneClient instance. */
export interface IdenplaneConfig {
  /** Base URL of the Idenplane server (e.g. "https://auth.example.com") */
  url: string;
  /**
   * Allow `url` to use `http://` for a non-loopback host (default: false).
   * Loopback hosts (localhost, 127.0.0.1, ::1) are always permitted over
   * `http://` since local development has no TLS to offer. Anywhere else,
   * plaintext HTTP would send access tokens, refresh tokens, and PKCE
   * verifiers over the wire unencrypted, so the constructor throws unless
   * this is explicitly set.
   */
  allowInsecureHttp?: boolean;
  /** Realm name to authenticate against */
  realm: string;
  /** OAuth2 client ID (must be registered in Idenplane as a PUBLIC client) */
  clientId: string;
  /** URL to redirect back to after login */
  redirectUri: string;
  /** OAuth2 scopes to request (default: ["openid", "profile", "email"]) */
  scopes?: string[];
  /** Storage type for tokens (default: "memory") */
  storage?: 'sessionStorage' | 'localStorage' | 'memory';
  /** Automatically refresh tokens before expiry (default: true) */
  autoRefresh?: boolean;
  /** Seconds before expiry to trigger a refresh (default: 30) */
  refreshBuffer?: number;
  /** URL to redirect to after logout (optional) */
  postLogoutRedirectUri?: string;
  /**
   * Token refresh strategy (default: "rotation").
   * - "rotation": use refresh token to get a new access token (standard)
   * - "silent": use a hidden iframe for silent re-authentication
   * - "eager": refresh proactively before the buffer period, combining rotation with earlier checks
   */
  refreshStrategy?: 'silent' | 'rotation' | 'eager';
  /**
   * Redirect URI used specifically for the silent-refresh iframe flow.
   * Should point to a page that calls `handleSilentCallback()`.
   * If not set, `redirectUri` is used as a fallback (with a console warning).
   */
  silentRedirectUri?: string;
  /**
   * Language(s) for the hosted login page, sent as `ui_locales` on every
   * `login()` (OpenID Connect Core 3.1.2.1), e.g. `'ar'` or `['fr-CA', 'fr']`.
   * A `uiLocales` passed to `login()` wins. Default: none, so the server
   * picks the language (cookie, saved locale, `Accept-Language`, realm default).
   */
  uiLocales?: string | string[];
  /**
   * When true and neither `login()` nor `uiLocales` sets a language, send the
   * browser's languages (`navigator.languages`) as `ui_locales`. Default: false.
   */
  useBrowserLocale?: boolean;
  /**
   * Pushed authorization requests (RFC 9126): `login()` first sends the
   * authorization request to the server's PAR endpoint, then sends the
   * browser to the authorization endpoint with only `client_id` and the
   * `request_uri` it got back, so the parameters never travel in the URL.
   * - `true`: whenever discovery advertises a PAR endpoint.
   * - `false`: never.
   * - not set (default): only when discovery says the realm requires it
   *   (`require_pushed_authorization_requests`).
   * Set it to `true` for a client that requires PAR on its own.
   */
  pushedAuthorizationRequests?: boolean;
  /**
   * RFC 9449 DPoP (default: false). The client creates a non-extractable
   * ECDSA P-256 key with Web Crypto and sends a `DPoP` proof with every token
   * and UserInfo request, so the server binds the tokens to the key: a stolen
   * token is useless without this browser. The key is kept in IndexedDB when
   * `storage` is `sessionStorage` or `localStorage` (the refresh token is
   * bound to it), in memory otherwise, and is discarded on `logout()`.
   */
  dpop?: boolean;
  /**
   * Called when the user successfully logs in.
   * Receives the token response.
   */
  onLogin?: (tokens: TokenResponse) => void;
  /**
   * Called on explicit logout, or with `session-expired` if refresh is rejected.
   */
  onLogout?: (reason?: LogoutReason) => void;
  /**
   * Called when an error occurs.
   */
  onError?: (error: Error) => void;
  /**
   * Called when the token is refreshed.
   */
  onTokenRefresh?: (tokens: TokenResponse) => void;
}

/**
 * Optional parameters of the authorization request, for `login()`.
 * Each is sent only when set.
 */
export interface AuthorizationParams {
  /**
   * Language(s) for the hosted login page, sent as `ui_locales`
   * (space-separated, most preferred first), e.g. `'ar'` or `['fr-CA', 'fr']`.
   */
  uiLocales?: string | string[];
  /** Prefills the username or email on the login page (`login_hint`). */
  loginHint?: string;
  /**
   * `prompt`: `'login'` forces re-authentication, `'consent'` shows the consent
   * page, `'select_account'`, or `'none'` (no UI; fails if not signed in).
   */
  prompt?: 'none' | 'login' | 'consent' | 'select_account' | (string & {});
  /** Requested authentication context class(es), sent as `acr_values`. */
  acrValues?: string | string[];
  /** Alias of an identity provider to send the user to directly (`kc_idp_hint`). */
  idpHint?: string;
  /**
   * Any other authorization request parameter. The named options above win
   * over an entry of the same name. `client_id`, `redirect_uri`,
   * `response_type`, `state`, `nonce`, `code_challenge`,
   * `code_challenge_method` and `scope` cannot be set here: `login()` throws.
   */
  extraParams?: Record<string, string>;
}

/** Options of `IdenplaneClient.login()`. */
export interface LoginOptions extends AuthorizationParams {
  /** Scopes for this login (default: the client's `scopes`). */
  scope?: string[];
  /** The `state` value (default: a random value). */
  state?: string;
}

/** Raw token response from the token endpoint. */
export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
}

/** Parsed JWT claims from an access token. */
export interface TokenClaims {
  /** Subject (user ID) */
  sub: string;
  /** Issuer */
  iss: string;
  /** Audience (client ID) */
  aud: string | string[];
  /** Expiration time (unix seconds) */
  exp: number;
  /** Issued at (unix seconds) */
  iat: number;
  /** Token type */
  typ?: string;
  /** Authorized party (client ID) */
  azp?: string;
  /** Session ID */
  sid?: string;
  /** JWT ID */
  jti?: string;
  /** Granted scopes (space-separated) */
  scope?: string;
  /** Nonce (from authorization request) */
  nonce?: string;
  /** Authentication time (unix seconds) */
  auth_time?: number;
  /** Access token hash (ID tokens only) */
  at_hash?: string;
  /** Authentication Context Class Reference */
  acr?: string;

  // User claims (present based on scopes)
  name?: string;
  given_name?: string;
  family_name?: string;
  preferred_username?: string;
  email?: string;
  email_verified?: boolean;
  updated_at?: number;

  // Role claims
  realm_access?: { roles: string[] };
  resource_access?: Record<string, { roles: string[] }>;

  // Allow additional custom claims
  [key: string]: unknown;
}

/** User information returned by the userinfo endpoint or parsed from the ID token. */
export interface UserInfo {
  sub: string;
  preferred_username?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  email?: string;
  email_verified?: boolean;
  [key: string]: unknown;
}

/** OIDC Discovery document shape. */
export interface OpenIDConfiguration {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
  introspection_endpoint?: string;
  revocation_endpoint?: string;
  device_authorization_endpoint?: string;
  check_session_iframe?: string;
  response_types_supported: string[];
  grant_types_supported: string[];
  subject_types_supported: string[];
  id_token_signing_alg_values_supported: string[];
  scopes_supported: string[];
  token_endpoint_auth_methods_supported: string[];
  claims_supported: string[];
  code_challenge_methods_supported?: string[];
  /** RFC 9126: where authorization requests can be pushed. */
  pushed_authorization_request_endpoint?: string;
  /** RFC 9126: the realm accepts only pushed authorization requests. */
  require_pushed_authorization_requests?: boolean;
}

/** Session expiry is reported separately from explicit logout (`undefined`). */
export type LogoutReason = 'session-expired' | undefined;

/** Events emitted by IdenplaneClient. */
export type IdenplaneEventMap = {
  /** Fired after successful login or callback */
  login: TokenResponse;
  /** Fired after logout or when a rejected refresh ends the session. */
  logout: LogoutReason;
  /** Fired after a token refresh */
  tokenRefresh: TokenResponse;
  /** Fired on any authentication error */
  error: Error;
  /** Fired after init() completes (true if authenticated) */
  ready: boolean;
  /** Alias for 'login' — kept for backward compatibility */
  authenticated: TokenResponse;
  /** Alias for 'tokenRefresh' — kept for backward compatibility */
  tokenRefreshed: TokenResponse;
};
