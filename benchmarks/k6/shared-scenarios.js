/**
 * Shared scenarios and utilities for Idenplane OAuth k6 load tests.
 *
 * This module provides common functionality shared across all OAuth flow test scripts:
 * - Custom metrics (error rates, trends)
 * - Response checking helpers
 * - Token storage management
 * - Common configuration
 */

import http from 'k6/http';
import { check } from 'k6';
import crypto from 'k6/crypto';
import encoding from 'k6/encoding';
import { Rate, Trend, Gauge, Counter } from 'k6/metrics';

// ─── Custom Metrics ────────────────────────────────────────────────────────────

/** Error rate metric for tracking failed requests */
export const errorRate = new Rate('oauth_errors');

/** Token issuance duration trend */
export const tokenIssuanceDuration = new Trend('token_issuance_duration');

/** Introspection duration trend */
export const introspectionDuration = new Trend('introspection_duration');

/** Userinfo endpoint duration trend */
export const userinfoDuration = new Trend('userinfo_duration');

/** Active tokens gauge (tracks current valid tokens) */
export const activeTokensGauge = new Gauge('active_tokens_count');

/** Token refresh counter */
export const tokenRefreshCounter = new Counter('token_refresh_total');

/** Token validation errors counter */
export const tokenValidationErrors = new Counter('token_validation_errors');

// ─── Configuration ─────────────────────────────────────────────────────────────

/** Default target URL - override with TARGET_URL env var */
export const DEFAULT_TARGET_URL = __ENV.TARGET_URL || 'http://localhost:3000';

/** Default realm for tests - override with REALM_NAME env var */
export const DEFAULT_REALM = __ENV.REALM_NAME || 'test-realm';

/** Virtual users - override with VUS env var */
export const DEFAULT_VUS = parseInt(__ENV.VUS || '50', 10);

/** Test duration - override with DURATION env var */
export const DEFAULT_DURATION = __ENV.DURATION || '60s';

/** Ramp-up time - override with RAMP_UP env var */
export const DEFAULT_RAMP_UP = __ENV.RAMP_UP || '10s';

/** Admin API key - override with ADMIN_API_KEY env var */
export const ADMIN_API_KEY = __ENV.ADMIN_API_KEY || '';

/** Test client credentials */
export const TEST_CLIENT_ID = __ENV.TEST_CLIENT_ID || 'test-client';
export const TEST_CLIENT_SECRET = __ENV.TEST_CLIENT_SECRET || 'test-client-secret';

/** Test user credentials */
export const TEST_USERNAME = __ENV.TEST_USERNAME || 'testuser';
export const TEST_PASSWORD = __ENV.TEST_PASSWORD || 'TestPassword123!';

// ─── URL Helpers ───────────────────────────────────────────────────────────────

/**
 * Build OAuth endpoint URLs for a given realm.
 * @param {string} realmName - The realm name
 * @param {string} baseUrl - The base URL of the Idenplane server
 * @returns {Object} Object containing all OAuth endpoint URLs
 */
export function buildOAuthUrls(realmName = DEFAULT_REALM, baseUrl = DEFAULT_TARGET_URL) {
  // Paths as served (src/tokens, src/oauth, src/well-known controllers).
  const realmPath = `/realms/${realmName}/protocol/openid-connect`;
  return {
    token: `${baseUrl}${realmPath}/token`,
    tokenIntrospect: `${baseUrl}${realmPath}/token/introspect`,
    tokenRevoke: `${baseUrl}${realmPath}/revoke`,
    userinfo: `${baseUrl}${realmPath}/userinfo`,
    authorize: `${baseUrl}${realmPath}/auth`,
    logout: `${baseUrl}${realmPath}/logout`,
    jwks: `${baseUrl}${realmPath}/certs`,
    wellKnown: `${baseUrl}/realms/${realmName}/.well-known/openid-configuration`,
  };
}

// ─── Token Storage ─────────────────────────────────────────────────────────────

/**
 * Shared token state for simulating realistic token lifecycle.
 * Uses a simple in-memory Map keyed by VU ID.
 */
class TokenStore {
  constructor() {
    this.tokens = new Map();
  }

  /**
   * Store a token for a VU
   * @param {string} vuId - Virtual user identifier
   * @param {Object} tokenData - Token data to store
   */
  set(vuId, tokenData) {
    this.tokens.set(vuId, {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt: Date.now() + (tokenData.expires_in || 300) * 1000,
      clientId: tokenData.client_id || TEST_CLIENT_ID,
    });
    activeTokensGauge.add(this.tokens.size);
  }

  /**
   * Get a token for a VU
   * @param {string} vuId - Virtual user identifier
   * @returns {Object|null} Token data or null if not found/expired
   */
  get(vuId) {
    const token = this.tokens.get(vuId);
    if (!token) return null;

    // Check if token is expired (with 30 second buffer)
    if (Date.now() > token.expiresAt - 30000) {
      this.tokens.delete(vuId);
      return null;
    }

    return token;
  }

  /**
   * Get a valid access token for a VU, refreshing if necessary
   * @param {string} vuId - Virtual user identifier
   * @returns {string|null} Access token or null
   */
  getValidToken(vuId) {
    const token = this.get(vuId);
    return token ? token.accessToken : null;
  }

  /**
   * Delete a token for a VU
   * @param {string} vuId - Virtual user identifier
   */
  delete(vuId) {
    this.tokens.delete(vuId);
    activeTokensGauge.add(this.tokens.size);
  }

  /**
   * Clear all tokens
   */
  clear() {
    this.tokens.clear();
    activeTokensGauge.add(0);
  }

  /**
   * Get current token count
   * @returns {number} Number of stored tokens
   */
  size() {
    return this.tokens.size;
  }
}

/** Global token store instance */
export const tokenStore = new TokenStore();

// ─── Response Helpers ─────────────────────────────────────────────────────────

/**
 * Content-Type for form data (OAuth standard)
 */
export const FORM_HEADERS = {
  'Content-Type': 'application/x-www-form-urlencoded',
};

/**
 * Content-Type for JSON data
 */
export const JSON_HEADERS = {
  'Content-Type': 'application/json',
};

/**
 * Get Authorization headers with Bearer token
 * @param {string} accessToken - The access token
 * @returns {Object} Headers object with Authorization header
 */
export function getBearerHeaders(accessToken) {
  return {
    'Authorization': `Bearer ${accessToken}`,
  };
}

/**
 * Get admin API key headers
 * @returns {Object} Headers object with API key
 */
export function getAdminHeaders() {
  const headers = { ...JSON_HEADERS };
  if (ADMIN_API_KEY) {
    headers['X-API-Key'] = ADMIN_API_KEY;
  }
  return headers;
}

/**
 * Check and handle HTTP response, tracking errors and metrics.
 * @param {Object} res - k6 HTTP response object
 * @param {string} context - Context label for metrics
 * @param {Object} tags - Additional tags for metrics
 * @returns {boolean} True if response was successful (2xx)
 */
export function checkResponse(res, context = '', tags = {}) {
  const success = res.status >= 200 && res.status < 400;

  if (!success) {
    errorRate.add(1, { context, status: res.status, ...tags });
    tokenValidationErrors.add(1, { context, status: res.status });
  } else {
    errorRate.add(0, { context, ...tags });
  }

  check(res, {
    [`${context}: status is 2xx`]: () => success,
    [`${context}: response time < 500ms`]: () => res.timings.duration < 500,
  });

  return success;
}

/**
 * Parse form-encoded response body.
 * @param {string} body - Response body string
 * @returns {Object} Parsed key-value object
 */
export function parseFormBody(body) {
  const params = parseForm(body);
  const result = {};
  for (const [key, value] of params) {
    result[key] = value;
  }
  return result;
}

// ─── OAuth Operations ─────────────────────────────────────────────────────────

/** Where the authorization server sends the code: one of the client's redirect URIs. */
export const TEST_REDIRECT_URI = __ENV.TEST_REDIRECT_URI || 'http://localhost/callback';

const HTML_ENTITIES = {
  '&amp;': '&',
  '&quot;': '"',
  '&#x27;': "'",
  '&#39;': "'",
  '&lt;': '<',
  '&gt;': '>',
  '&#x3D;': '=',
  '&#x60;': '`',
  '&#x2F;': '/',
};

/** Decode the entities Handlebars escapes, in one pass. */
function decodeEntities(s) {
  return s.replace(/&(?:amp|quot|#x27|#39|lt|gt|#x3D|#x60|#x2F);/g, (e) => HTML_ENTITIES[e]);
}

/** The hidden inputs of the page's first POST form (CSRF token, OAuth parameters). */
function hiddenFields(html) {
  const start = html.search(/<form[^>]*method="POST"/i);
  const scope = start >= 0 ? html.slice(start, html.indexOf('</form>', start)) : html;
  const out = {};
  const re = /<input type="hidden" name="([^"]+)" value="([^"]*)"/g;
  let m;
  while ((m = re.exec(scope)) !== null) out[m[1]] = decodeEntities(m[2]);
  return out;
}

/** The action of the page's first POST form, or null. */
function formAction(html) {
  const m = /<form[^>]*method="POST"[^>]*action="([^"]+)"/i.exec(html);
  return m ? decodeEntities(m[1]) : null;
}

/**
 * One browser request. Cookies are kept by hand in `jar` (name → value): the
 * hosted pages set `Secure` cookies, which k6's own jar will not send back
 * over plain http. Redirects are never followed: the caller decides.
 */
function browse(method, url, body, jar, tags) {
  const cookie = Object.keys(jar)
    .map((k) => `${k}=${jar[k]}`)
    .join('; ');
  const headers = body ? { ...FORM_HEADERS } : {};
  if (cookie) headers.Cookie = cookie;
  const res = http.request(method, url, body || null, {
    headers,
    redirects: 0,
    jar: new http.CookieJar(),
    tags,
  });
  for (const name of Object.keys(res.cookies || {})) {
    for (const c of res.cookies[name]) {
      const expired = c.value === '' || c.max_age < 0 || (c.expires > 0 && c.expires < Date.now());
      if (expired) delete jar[name];
      else jar[name] = c.value;
    }
  }
  return res;
}

/**
 * Signs the user in the way a browser does since 1.0 removed the password
 * grant: the authorization code flow with PKCE, through the hosted login
 * page. GET /auth, follow to the login page, post its form (with its CSRF
 * token and hidden fields), and follow until the redirect URI.
 *
 * `options.password === null` posts the form without a password.
 *
 * @returns {{code: string|null, codeVerifier: string, redirectUri: string, res: Object}}
 *   `code` is null when the sign-in did not end at the redirect URI with one
 *   (`res` is the last response).
 */
export function signInOnLoginPage(tokenUrl, options = {}) {
  const origin = tokenUrl.match(/^https?:\/\/[^/]+/)[0];
  const oidcPath = tokenUrl.slice(origin.length).replace(/\/token$/, '');
  const realmPath = oidcPath.replace(/\/protocol\/openid-connect$/, '');
  const redirectUri = options.redirect_uri || TEST_REDIRECT_URI;
  const codeVerifier = encoding.b64encode(crypto.randomBytes(32), 'rawurl');
  const state = encoding.b64encode(crypto.randomBytes(12), 'rawurl');
  const tags = options.tags || {};
  const jar = {};
  // A relative Location, or an absolute one on the server's own BASE_URL:
  // the path, on the URL the load is sent to.
  const absolute = (location) => {
    const m = /^https?:\/\/[^/]+(\/.*)?$/.exec(location);
    return origin + (m ? m[1] || '/' : location);
  };

  const query = formEncode({
    client_id: options.client_id || TEST_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: options.scope || 'openid',
    state,
    nonce: encoding.b64encode(crypto.randomBytes(12), 'rawurl'),
    code_challenge: crypto.sha256(codeVerifier, 'base64rawurl'),
    code_challenge_method: 'S256',
  });
  let res = browse('GET', `${origin}${oidcPath}/auth?${query}`, null, jar, { ...tags, step: 'authorize' });
  let posted = false;
  for (let hop = 0; hop < 10; hop++) {
    const location = res.headers['Location'];
    if (location && location.indexOf(redirectUri) === 0) {
      const params = parseForm(location.slice(location.indexOf('?') + 1));
      const code = params.get('state') === state ? params.get('code') || null : null;
      return { code, codeVerifier, redirectUri, res };
    }
    if (res.status >= 300 && res.status < 400 && location) {
      res = browse('GET', absolute(location), null, jar, { ...tags, step: 'redirect' });
      continue;
    }
    if (res.status === 200 && !posted && /name="password"/.test(String(res.body))) {
      posted = true;
      const html = String(res.body);
      const password = options.password === null ? undefined : options.password || TEST_PASSWORD;
      const fields = { ...hiddenFields(html), username: options.username || TEST_USERNAME, password };
      res = browse('POST', absolute(formAction(html) || `${realmPath}/login`), formEncode(fields), jar, {
        ...tags,
        step: 'login',
      });
      continue;
    }
    break;
  }
  return { code: null, codeVerifier, redirectUri, res };
}

/**
 * A user's tokens: {@link signInOnLoginPage}, then the code redeemed at the
 * token endpoint (authorization_code grant with the PKCE verifier).
 * @param {string} tokenUrl - Token endpoint URL
 * @param {string} vuId - Virtual user identifier
 * @param {Object} options - client_id, client_secret, username, password, scope, redirect_uri
 * @returns {Object|null} Token response or null on failure
 */
export function requestUserToken(tokenUrl, vuId, options = {}) {
  const startTime = Date.now();
  const signIn = signInOnLoginPage(tokenUrl, { ...options, tags: { operation: 'sign_in', vu_id: vuId } });
  if (!signIn.code) {
    errorRate.add(1, { context: 'sign_in', status: signIn.res.status, vu_id: vuId });
    check(signIn.res, { 'sign_in: reached the redirect URI with a code': () => false });
    tokenIssuanceDuration.add(Date.now() - startTime);
    return null;
  }

  const res = http.post(
    tokenUrl,
    formEncode({
      grant_type: 'authorization_code',
      code: signIn.code,
      redirect_uri: signIn.redirectUri,
      code_verifier: signIn.codeVerifier,
      client_id: options.client_id || TEST_CLIENT_ID,
      client_secret: options.client_secret || TEST_CLIENT_SECRET,
    }),
    {
      headers: FORM_HEADERS,
      tags: { operation: 'authorization_code', vu_id: vuId },
    },
  );

  tokenIssuanceDuration.add(Date.now() - startTime);

  if (checkResponse(res, 'authorization_code_grant', { vu_id: vuId })) {
    const body = JSON.parse(res.body);
    tokenStore.set(vuId, {
      access_token: body.access_token,
      refresh_token: body.refresh_token,
      expires_in: body.expires_in,
      client_id: options.client_id || TEST_CLIENT_ID,
    });
    return body;
  }

  return null;
}

/**
 * Request a new token using client credentials grant.
 * @param {string} tokenUrl - Token endpoint URL
 * @param {string} vuId - Virtual user identifier
 * @param {Object} options - Additional options
 * @returns {Object|null} Token response or null on failure
 */
export function requestClientCredentialsToken(tokenUrl, vuId, options = {}) {
  const params = formEncode({
    grant_type: 'client_credentials',
    client_id: options.client_id || TEST_CLIENT_ID,
    client_secret: options.client_secret || TEST_CLIENT_SECRET,
    scope: options.scope || 'openid',
  });

  const startTime = Date.now();
  const res = http.post(tokenUrl, params.toString(), {
    headers: FORM_HEADERS,
    tags: { operation: 'client_credentials', vu_id: vuId },
  });

  tokenIssuanceDuration.add(Date.now() - startTime);

  if (checkResponse(res, 'client_credentials_grant', { vu_id: vuId })) {
    const body = JSON.parse(res.body);
    tokenStore.set(vuId, {
      access_token: body.access_token,
      refresh_token: null,
      expires_in: body.expires_in,
      client_id: options.client_id || TEST_CLIENT_ID,
    });
    return body;
  }

  return null;
}

/**
 * Refresh an access token using a refresh token.
 * @param {string} tokenUrl - Token endpoint URL
 * @param {string} vuId - Virtual user identifier
 * @param {string} refreshToken - The refresh token
 * @returns {Object|null} Token response or null on failure
 */
export function refreshToken(tokenUrl, vuId, refreshToken) {
  const params = formEncode({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: TEST_CLIENT_ID,
    client_secret: TEST_CLIENT_SECRET,
  });

  const startTime = Date.now();
  const res = http.post(tokenUrl, params.toString(), {
    headers: FORM_HEADERS,
    tags: { operation: 'refresh_token', vu_id: vuId },
  });

  tokenIssuanceDuration.add(Date.now() - startTime);

  if (checkResponse(res, 'refresh_token_grant', { vu_id: vuId })) {
    const body = JSON.parse(res.body);
    tokenStore.set(vuId, {
      access_token: body.access_token,
      refresh_token: body.refresh_token,
      expires_in: body.expires_in,
      client_id: TEST_CLIENT_ID,
    });
    tokenRefreshCounter.add(1, { vu_id: vuId });
    return body;
  }

  return null;
}

/**
 * Introspect a token to check its validity.
 * @param {string} introspectUrl - Introspection endpoint URL
 * @param {string} token - The token to introspect
 * @param {string} context - Context label for metrics
 * @returns {Object|null} Introspection response or null on failure
 */
export function introspectToken(introspectUrl, token, context = 'introspection') {
  const params = formEncode({
    token: token,
    client_id: TEST_CLIENT_ID,
    client_secret: TEST_CLIENT_SECRET,
  });

  const startTime = Date.now();
  const res = http.post(introspectUrl, params.toString(), {
    headers: FORM_HEADERS,
    tags: { operation: 'token_introspection' },
  });

  introspectionDuration.add(Date.now() - startTime);

  if (checkResponse(res, context)) {
    return JSON.parse(res.body);
  }

  return null;
}

/**
 * Call the userinfo endpoint with an access token.
 * @param {string} userinfoUrl - Userinfo endpoint URL
 * @param {string} accessToken - The access token
 * @param {string} context - Context label for metrics
 * @returns {Object|null} Userinfo response or null on failure
 */
export function callUserinfo(userinfoUrl, accessToken, context = 'userinfo') {
  const startTime = Date.now();
  const res = http.get(userinfoUrl, {
    headers: getBearerHeaders(accessToken),
    tags: { operation: 'userinfo' },
  });

  userinfoDuration.add(Date.now() - startTime);

  if (checkResponse(res, context)) {
    return JSON.parse(res.body);
  }

  return null;
}

/**
 * Get a valid token for a VU, refreshing if expired.
 * @param {string} tokenUrl - Token endpoint URL
 * @param {string} vuId - Virtual user identifier
 * @param {Object} refreshData - Token data with refresh_token if available
 * @returns {Object|null} Token response or null on failure
 */
export function getOrRefreshToken(tokenUrl, vuId, refreshData) {
  const token = tokenStore.get(vuId);

  // If we have a valid token, return it directly
  if (token) {
    return {
      access_token: token.accessToken,
      refresh_token: token.refreshToken,
      expires_at: token.expiresAt,
    };
  }

  // If we have refresh data, try to refresh
  if (refreshData && refreshData.refresh_token) {
    const refreshed = refreshToken(tokenUrl, vuId, refreshData.refresh_token);
    if (refreshed) return refreshed;
  }

  // Otherwise, sign in again
  return requestUserToken(tokenUrl, vuId);
}

/**
 * Revoke a token and clean up from token store.
 * @param {string} revokeUrl - Revocation endpoint URL
 * @param {string} vuId - Virtual user identifier
 * @param {string} token - The token to revoke
 * @param {string} context - Context label for metrics
 * @returns {boolean} True if successful
 */
export function revokeToken(revokeUrl, token, context = 'token_revoke') {
  const params = formEncode({
    token: token,
    client_id: TEST_CLIENT_ID,
    client_secret: TEST_CLIENT_SECRET,
  });

  const res = http.post(revokeUrl, params.toString(), {
    headers: FORM_HEADERS,
    tags: { operation: 'token_revoke' },
  });

  return checkResponse(res, context);
}

// ─── Default k6 Options ───────────────────────────────────────────────────────

/**
 * Standard k6 options for OAuth load tests.
 * Can be merged with additional thresholds or stages as needed.
 */
export const defaultOptions = {
  stages: [
    { duration: DEFAULT_RAMP_UP, target: DEFAULT_VUS },
    { duration: DEFAULT_DURATION, target: DEFAULT_VUS },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    'http_req_duration': ['p(95)<500', 'p(99)<1000'],
    'http_req_failed': ['rate<0.05'],
    'oauth_errors': ['rate<0.1'],
    'token_issuance_duration': ['p(95)<300'],
    'introspection_duration': ['p(95)<200'],
    'userinfo_duration': ['p(95)<200'],
  },
  summaryTimeUnit: 'ms',
};

// ─── Form encoding ─────────────────────────────────────────────────────────────
// k6's JavaScript runtime has no URLSearchParams.

/** Encode an object as application/x-www-form-urlencoded. */
export function formEncode(fields) {
  return Object.keys(fields)
    .filter((k) => fields[k] !== undefined && fields[k] !== null)
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(fields[k]))}`)
    .join('&');
}

/** Decode application/x-www-form-urlencoded into a Map-like object. */
function parseForm(body) {
  const map = new Map();
  for (const pair of String(body || '').split('&')) {
    if (!pair) continue;
    const i = pair.indexOf('=');
    const key = decodeURIComponent((i < 0 ? pair : pair.slice(0, i)).replace(/\+/g, ' '));
    const value = i < 0 ? '' : decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
    map.set(key, value);
  }
  return map;
}
