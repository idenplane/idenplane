/**
 * Response headers a browser client of an allowed origin may read (CORS
 * `Access-Control-Expose-Headers`).
 *
 * - `DPoP-Nonce`, `WWW-Authenticate`: DPoP (RFC 9449), the server's nonce
 *   and the DPoP challenge of a refusal.
 * - `Deprecation`, `Link`: a deprecated feature, such as the token
 *   endpoint's password grant, says when it was deprecated (RFC 9745) and
 *   links to the docs that explain it (`rel="deprecation"`).
 */
export const CORS_EXPOSED_HEADERS: readonly string[] = [
  'DPoP-Nonce',
  'WWW-Authenticate',
  'Deprecation',
  'Link',
];
