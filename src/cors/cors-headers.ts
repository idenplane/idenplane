/**
 * Response headers a browser client of an allowed origin may read (CORS
 * `Access-Control-Expose-Headers`).
 *
 * - `DPoP-Nonce`, `WWW-Authenticate`: DPoP (RFC 9449), the server's nonce
 *   and the DPoP challenge of a refusal.
 *
 * `Deprecation` and `Link` were exposed for the password grant's RFC 9745
 * deprecation headers until 1.0 removed the grant.
 */
export const CORS_EXPOSED_HEADERS: readonly string[] = [
  'DPoP-Nonce',
  'WWW-Authenticate',
];
