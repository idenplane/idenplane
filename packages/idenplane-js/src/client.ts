import type {
  IdenplaneConfig,
  IdenplaneEventMap,
  LoginOptions,
  OpenIDConfiguration,
  TokenClaims,
  TokenResponse,
  UserInfo,
} from './types.js';
import {
  generateCodeChallenge,
  generateCodeVerifier,
  generateState,
} from './pkce.js';
import { getRolesFromToken, isTokenExpired, parseJwt } from './token.js';
import { createStorage, type TokenStorage } from './storage.js';
import {
  assertIdTokenNonce,
  saveLoginTransaction,
  readLoginTransaction,
  clearLoginTransaction,
} from './login-transaction.js';
import { EventEmitter } from './events.js';
import { DiscoveryClient } from './discovery.js';
import { TokenRefresher } from './token-refresh.js';
import {
  applyAuthorizationParams,
  assertNoProtectedParams,
  browserLocales,
} from './authorization-params.js';
import { DpopSigner, defaultDpopKeyStore } from './dpop.js';

const DEFAULT_SCOPES = ['openid', 'profile', 'email'];
const DEFAULT_REFRESH_BUFFER = 30; // seconds before expiry to trigger refresh

/**
 * Reject non-HTTPS server URLs, since they would send access tokens, refresh
 * tokens, and PKCE verifiers over the wire in plaintext. Loopback hosts
 * (localhost, 127.0.0.1, ::1) are always exempt because local development
 * has no TLS to offer; anywhere else, opt in explicitly with
 * `allowInsecureHttp: true` if plaintext HTTP is genuinely intended (e.g. an
 * internal network).
 */
function assertSecureServerUrl(
  url: string,
  allowInsecureHttp: boolean | undefined,
): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Idenplane: invalid server URL "${url}"`);
  }
  if (parsed.protocol === 'https:') return;
  if (parsed.protocol === 'http:') {
    const isLoopback =
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1';
    if (isLoopback || allowInsecureHttp) return;
    throw new Error(
      `Idenplane: refusing insecure "http://" server URL "${url}". ` +
        `Use "https://", or pass allowInsecureHttp: true if this is intentional.`,
    );
  }
  throw new Error(
    `Idenplane: server URL must use "https://" (got "${parsed.protocol}//" in "${url}")`,
  );
}

/**
 * Call this function on the page that serves as the silent-refresh redirect URI.
 *
 * Bug #438-1 fix: the `silentRefresh()` iframe flow requires the redirect-URI
 * page to post an `idenplane:silent_callback` message back to the parent window.
 * Without this, the parent's `message` event listener never fires and every
 * silent refresh times out after 10 seconds.
 *
 * The redirect URI page (e.g. `/silent-callback.html`) must call this helper:
 *
 * ```html
 * <!-- public/silent-callback.html -->
 * <script type="module">
 *   import { handleSilentCallback } from 'idenplane-sdk';
 *   handleSilentCallback();
 * </script>
 * ```
 *
 * The function reads `code`, `state`, and `error` from the current URL's
 * search params and posts them to the parent window via `postMessage`.
 * It is a no-op outside of a browser iframe context.
 */
export function handleSilentCallback(): void {
  if (typeof window === 'undefined') return;
  // Only act when running inside an iframe
  if (window.parent === window) return;

  const params = new URL(window.location.href).searchParams;
  const code = params.get('code');
  const state = params.get('state');
  const error = params.get('error');
  const errorDescription = params.get('error_description');

  window.parent.postMessage(
    {
      type: 'idenplane:silent_callback',
      code,
      state,
      error: errorDescription ?? error,
    },
    window.location.origin,
  );
}

export class IdenplaneClient {
  private config: Required<
    Pick<IdenplaneConfig, 'url' | 'realm' | 'clientId' | 'redirectUri'>
  > & {
    scopes: string[];
    autoRefresh: boolean;
    refreshBuffer: number;
    refreshStrategy: 'silent' | 'rotation' | 'eager';
    silentRedirectUri?: string;
    postLogoutRedirectUri?: string;
    uiLocales?: string | string[];
    useBrowserLocale: boolean;
    pushedAuthorizationRequests?: boolean;
    onLogin?: (tokens: TokenResponse) => void;
    onLogout?: IdenplaneConfig['onLogout'];
    onError?: (error: Error) => void;
    onTokenRefresh?: (tokens: TokenResponse) => void;
  };

  private storage: TokenStorage;
  /** RFC 9449: set when `dpop` is on; signs a proof for every token and UserInfo request. */
  private readonly dpop: DpopSigner | null;
  private events = new EventEmitter<IdenplaneEventMap>();
  private discoveryClient: DiscoveryClient;
  private tokenRefresher: TokenRefresher;
  private cachedUserInfo: { token: string; user: UserInfo } | null = null;
  // Keyed by the raw token string, so a token change (refresh, login, logout)
  // naturally invalidates the cache without needing to hook into every
  // storage mutation site.
  private cachedTokenClaims: { token: string; claims: TokenClaims } | null =
    null;
  private initialized = false;
  // Bug #4 fix: guard against concurrent calls to init() (e.g. React StrictMode
  // double-mount, multiple components calling init simultaneously).
  private _initializing = false;
  private _initPromise: Promise<boolean> | null = null;
  private callbackPromise: Promise<boolean> | null = null;

  constructor(config: IdenplaneConfig) {
    assertSecureServerUrl(config.url, config.allowInsecureHttp);
    this.config = {
      url: config.url.replace(/\/$/, ''),
      realm: config.realm,
      clientId: config.clientId,
      redirectUri: config.redirectUri,
      scopes: config.scopes ?? DEFAULT_SCOPES,
      autoRefresh: config.autoRefresh ?? true,
      refreshBuffer: config.refreshBuffer ?? DEFAULT_REFRESH_BUFFER,
      refreshStrategy: config.refreshStrategy ?? 'rotation',
      silentRedirectUri: config.silentRedirectUri,
      postLogoutRedirectUri: config.postLogoutRedirectUri,
      uiLocales: config.uiLocales,
      useBrowserLocale: config.useBrowserLocale ?? false,
      pushedAuthorizationRequests: config.pushedAuthorizationRequests,
      onLogin: config.onLogin,
      onLogout: config.onLogout,
      onError: config.onError,
      onTokenRefresh: config.onTokenRefresh,
    };
    // Default to in-memory storage to prevent XSS token theft.
    // sessionStorage/localStorage are accessible to any JS on the page.
    // Users can opt-in to persistent storage if they accept the risk.
    this.storage = createStorage(config.storage ?? 'memory');
    this.dpop = config.dpop
      ? new DpopSigner(
          defaultDpopKeyStore(config.storage ?? 'memory', `${this.config.url}|${config.realm}|${config.clientId}`),
        )
      : null;

    this.discoveryClient = new DiscoveryClient(
      this.config.url,
      this.config.realm,
    );
    this.tokenRefresher = new TokenRefresher({
      storage: this.storage,
      events: this.events,
      getOidcConfig: () => this.discoveryClient.getConfig(),
      storeTokens: (tokens) => this.storeTokens(tokens),
      clearTokens: () => this.clearTokens(),
      clientId: this.config.clientId,
      scopes: this.config.scopes,
      redirectUri: this.config.redirectUri,
      silentRedirectUri: this.config.silentRedirectUri,
      refreshStrategy: this.config.refreshStrategy,
      refreshBuffer: this.config.refreshBuffer,
      autoRefresh: this.config.autoRefresh,
      sharedStorage: config.storage === 'localStorage' && typeof window !== 'undefined',
      tokenFetch: (url, init) => this.tokenFetch(url, init),
      codeBindingThumbprint: async () => (await this.dpop?.codeBindingThumbprint()) ?? null,
    });

    // Wire up callback-style config options to the event system
    if (config.onLogin) {
      this.events.on('login', config.onLogin);
    }
    if (config.onLogout) {
      this.events.on('logout', config.onLogout);
    }
    if (config.onError) {
      this.events.on('error', config.onError);
    }
    if (config.onTokenRefresh) {
      this.events.on('tokenRefresh', config.onTokenRefresh);
    }
  }

  // ── Initialization ──────────────────────────────────────────────

  /**
   * Initialize the client: fetch OIDC discovery document and restore any
   * existing session from storage. Must be called before other methods.
   */
  async init(): Promise<boolean> {
    // Bug #4 fix: if init() is already in flight, return the same promise so
    // concurrent callers coalesce onto a single initialization run.
    if (this._initializing && this._initPromise) return this._initPromise;
    if (this.initialized) return this.isAuthenticated();

    this._initializing = true;
    this._initPromise = this._init().finally(() => {
      this._initializing = false;
    });
    return this._initPromise;
  }

  private async _init(): Promise<boolean> {
    await this.discoveryClient.fetchDiscovery();

    const accessToken = this.storage.get('access_token');
    if (accessToken) {
      try {
        const claims = parseJwt(accessToken);
        if (!isTokenExpired(claims)) {
          this.tokenRefresher.scheduleRefresh();
          this.initialized = true;
          this.events.emit('ready', true);
          return true;
        }
      } catch {
        // Token is malformed, try refresh
      }

      // Try to refresh if we have a refresh token
      const refreshToken = this.storage.get('refresh_token');
      if (refreshToken) {
        try {
          await this.refreshTokens();
          this.initialized = true;
          this.events.emit('ready', true);
          return true;
        } catch {
          // The refresher clears tokens on a definitive rejection. Keep them
          // after a network or server failure so a later attempt can recover.
        }
      } else {
        this.clearTokens();
      }
    }

    // Attempt silent auth if strategy is 'silent'
    if (
      this.config.refreshStrategy === 'silent' &&
      typeof window !== 'undefined'
    ) {
      try {
        const silentSuccess = await this.tokenRefresher.silentAuthenticate();
        this.initialized = true;
        this.events.emit('ready', silentSuccess);
        return silentSuccess;
      } catch {
        // Silent auth failed — user needs to login
      }
    }

    this.initialized = true;
    this.events.emit('ready', false);
    return false;
  }

  // ── Auth Flow ───────────────────────────────────────────────────

  /**
   * Redirect the user to the Idenplane login page.
   * Generates a PKCE challenge, state (unless supplied), and a fresh OIDC nonce.
   *
   * Optional authorization parameters (`uiLocales`, `loginHint`, `prompt`,
   * `acrValues`, `idpHint`, `extraParams`) are added to the request, e.g.
   * `login({ uiLocales: 'ar' })` opens the login page in Arabic.
   */
  async login(options?: LoginOptions): Promise<void> {
    if (typeof window === 'undefined') {
      throw new Error('login() is not supported in server-side environments');
    }
    // Refuse a protected extraParams entry before storing or navigating.
    assertNoProtectedParams(options?.extraParams);

    const config = await this.getOidcConfig();
    const verifier = generateCodeVerifier();
    const challenge = await generateCodeChallenge(verifier);
    const state = options?.state ?? generateState();
    const nonce = generateState();
    const scopes = options?.scope ?? this.config.scopes;

    saveLoginTransaction(this.config, this.storage, state, verifier, nonce);

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      scope: scopes.join(' '),
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    applyAuthorizationParams(params, {
      ...options,
      uiLocales:
        options?.uiLocales ??
        this.config.uiLocales ??
        (this.config.useBrowserLocale ? browserLocales() : undefined),
    });
    // RFC 9449 §10: with DPoP, the code is bound to the key from the start,
    // when the key outlives this page (the callback page must find it).
    const dpopJkt = (await this.dpop?.codeBindingThumbprint()) ?? null;
    if (dpopJkt) params.set('dpop_jkt', dpopJkt);

    const parEndpoint = config.pushed_authorization_request_endpoint;
    const usePar =
      !!parEndpoint &&
      (this.config.pushedAuthorizationRequests ??
        config.require_pushed_authorization_requests === true);
    if (usePar) {
      window.location.href = await this.pushAuthorizationRequest(
        parEndpoint,
        config.authorization_endpoint,
        params,
        dpopJkt !== null,
      );
      return;
    }

    window.location.href = `${config.authorization_endpoint}?${params.toString()}`;
  }

  /**
   * RFC 9126: pushes the authorization request (this public client
   * authenticates with its client_id alone) and returns the authorization
   * URL carrying only client_id and the request_uri it got back. With
   * `withDpopProof`, the request carries a DPoP proof of the key too
   * (RFC 9449 §10.1), and is sent again once if the server asks for a nonce.
   */
  private async pushAuthorizationRequest(
    parEndpoint: string,
    authorizationEndpoint: string,
    params: URLSearchParams,
    withDpopProof = false,
  ): Promise<string> {
    const init: RequestInit = {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    };
    const response =
      withDpopProof && this.dpop
        ? await this.dpop.fetch(parEndpoint, init)
        : await fetch(parEndpoint, init);
    const body = (await response.json().catch(() => ({}))) as {
      request_uri?: unknown;
      error?: unknown;
      error_description?: unknown;
    };
    if (!response.ok || typeof body.request_uri !== 'string') {
      const reason =
        typeof body.error === 'string' ? body.error : `HTTP ${response.status}`;
      const detail =
        typeof body.error_description === 'string'
          ? `: ${body.error_description}`
          : '';
      throw new Error(
        `Pushed authorization request failed (${reason})${detail}`,
      );
    }
    const query = new URLSearchParams({
      client_id: this.config.clientId,
      request_uri: body.request_uri,
    });
    return `${authorizationEndpoint}?${query.toString()}`;
  }

  /**
   * Handle the callback after login redirect. Exchanges the authorization
   * code for tokens. Call this on your redirect URI page.
   * Returns true if tokens were obtained successfully.
   * Rejects if a returned ID token has a missing or mismatched nonce.
   */
  async handleCallback(url?: string): Promise<boolean> {
    // Deduplicate concurrent calls (e.g. React StrictMode double-mount)
    if (this.callbackPromise) return this.callbackPromise;
    this.callbackPromise = this._handleCallback(url);
    try {
      return await this.callbackPromise;
    } finally {
      this.callbackPromise = null;
    }
  }

  private async _handleCallback(url?: string): Promise<boolean> {
    const currentUrl =
      url ?? (typeof window !== 'undefined' ? window.location.href : '');
    const params = new URL(currentUrl).searchParams;
    const code = params.get('code');
    const state = params.get('state');
    const error = params.get('error');

    if (error) {
      try {
        if (state && readLoginTransaction(this.config, this.storage)?.state === state) {
          clearLoginTransaction(this.config, this.storage);
        }
      } catch {
        // Blocked browser storage must not prevent reporting the OAuth error.
      }
      const description = params.get('error_description') ?? error;
      this.events.emit('error', new Error(description));
      return false;
    }

    if (!code) {
      return false;
    }

    // Verify state — fail-closed: reject if stored state is missing or mismatched
    const transaction = readLoginTransaction(this.config, this.storage);
    if (!transaction?.state || state !== transaction.state) {
      this.events.emit(
        'error',
        new Error('State mismatch — possible CSRF attack'),
      );
      return false;
    }

    const verifier = transaction.verifier;
    if (!verifier) {
      this.events.emit('error', new Error('Missing PKCE verifier'));
      return false;
    }

    const config = await this.getOidcConfig();
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.config.redirectUri,
      client_id: this.config.clientId,
      code_verifier: verifier,
    });

    const response = await this.tokenFetch(config.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!response.ok) {
      const err = await response
        .json()
        .catch(() => ({ error: 'token_exchange_failed' }));
      this.events.emit('error', new Error(err.error_description ?? err.error));
      return false;
    }

    const tokens: TokenResponse = await response.json();
    // The code has been spent even if the ID token fails validation.
    clearLoginTransaction(this.config, this.storage);
    try {
      assertIdTokenNonce(tokens.id_token, transaction.nonce);
    } catch (error) {
      if (error instanceof Error) this.events.emit('error', error);
      throw error;
    }
    this.storeTokens(tokens);
    this.tokenRefresher.scheduleRefresh();

    // Clean authorization code from URL
    if (typeof window !== 'undefined') {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('code');
      cleanUrl.searchParams.delete('state');
      cleanUrl.searchParams.delete('session_state');
      window.history.replaceState({}, '', cleanUrl.toString());
    }

    this.events.emit('login', tokens);
    // Backward compatibility alias
    this.events.emit('authenticated', tokens);
    return true;
  }

  /**
   * Log the user out. Clears local tokens and calls the server logout endpoint.
   */
  async logout(): Promise<void> {
    this.tokenRefresher.invalidateRefresh();
    const refreshToken = this.storage.get('refresh_token');
    const idToken = this.storage.get('id_token');
    let browserLogoutUrl: string | undefined;

    try {
      const config = await this.getOidcConfig();
      if (config.end_session_endpoint) {
        if (typeof window !== 'undefined') {
          const url = new URL(config.end_session_endpoint);
          if (idToken) url.searchParams.set('id_token_hint', idToken);
          // The provider validates this URI against the client's registration.
          if (idToken && this.config.postLogoutRedirectUri) {
            url.searchParams.set(
              'post_logout_redirect_uri',
              this.config.postLogoutRedirectUri,
            );
          }
          browserLogoutUrl = url.toString();
        }
        if (refreshToken) {
          const body = new URLSearchParams({
            client_id: this.config.clientId,
            refresh_token: refreshToken,
          });
          await fetch(config.end_session_endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString(),
          });
        }
      }
    } catch {
      // Local logout and an already-resolved browser logout still proceed.
    }

    try {
      clearLoginTransaction(this.config, this.storage);
    } catch {
      // Denied browser transaction storage must not prevent local logout.
    }
    this.clearTokens();
    await this.dpop?.reset();
    this.events.emit('logout', undefined);

    if (typeof window !== 'undefined') {
      if (browserLogoutUrl) {
        window.location.href = browserLogoutUrl;
      } else if (this.config.postLogoutRedirectUri) {
        window.location.href = this.config.postLogoutRedirectUri;
      }
    }
  }

  // ── Token Access ────────────────────────────────────────────────

  /**
   * Get the current access token string.
   * Returns null if not authenticated or the token is expired.
   */
  getAccessToken(): string | null {
    const token = this.storage.get('access_token');
    if (!token) return null;

    try {
      const claims = parseJwt(token);
      if (isTokenExpired(claims)) return null;
      return token;
    } catch {
      return null;
    }
  }

  /** Get the parsed claims from the current access token. */
  getTokenClaims(): TokenClaims | null {
    const token = this.storage.get('access_token');
    if (!token) return null;

    if (this.cachedTokenClaims?.token === token) {
      return this.cachedTokenClaims.claims;
    }

    try {
      const claims = parseJwt(token);
      this.cachedTokenClaims = { token, claims };
      return claims;
    } catch {
      return null;
    }
  }

  /** Get the parsed claims from the current ID token. */
  getIdTokenClaims(): TokenClaims | null {
    const token = this.storage.get('id_token');
    if (!token) return null;

    try {
      return parseJwt(token);
    } catch {
      return null;
    }
  }

  /** Check if the user is currently authenticated with a valid access token. */
  isAuthenticated(): boolean {
    return this.getAccessToken() !== null;
  }

  // ── User Info ───────────────────────────────────────────────────

  /**
   * Fetch fresh user info from the userinfo endpoint.
   * Caches the result — use getUserInfo() to retrieve cached data.
   */
  async fetchUserInfo(): Promise<UserInfo | null> {
    const token = this.getAccessToken();
    if (!token) return null;

    const config = await this.getOidcConfig();
    // A DPoP-bound token (cnf.jkt) goes with the DPoP scheme and a proof; a
    // Bearer token (a server that did not bind it) stays Bearer.
    const response =
      this.dpop && this.isDpopBound(token)
        ? await this.dpop.fetch(config.userinfo_endpoint, {}, token)
        : await fetch(config.userinfo_endpoint, {
            headers: { Authorization: `Bearer ${token}` },
          });

    if (!response.ok) return null;

    const user: UserInfo = await response.json();
    this.cachedUserInfo = { token, user };
    return user;
  }

  /**
   * Get cached user info or all claims from the ID token, including custom claims.
   * Call fetchUserInfo() first for fresh server data.
   */
  getUserInfo(): UserInfo | null {
    if (this.cachedUserInfo?.token === this.storage.get('access_token')) {
      return this.cachedUserInfo.user;
    }
    return this.getIdTokenClaims();
  }

  // ── Role Helpers ────────────────────────────────────────────────

  /** Check if the user has a specific realm role. */
  hasRealmRole(role: string): boolean {
    return getRolesFromToken(this.getTokenClaims()).includes(role);
  }

  /** Check if the user has a specific client role. */
  hasClientRole(clientId: string, role: string): boolean {
    return getRolesFromToken(this.getTokenClaims(), clientId).includes(role);
  }

  /** Get all realm roles for the current user. */
  getRealmRoles(): string[] {
    return getRolesFromToken(this.getTokenClaims());
  }

  /** Get all client roles for a specific client. */
  getClientRoles(clientId: string): string[] {
    return getRolesFromToken(this.getTokenClaims(), clientId);
  }

  /**
   * Check if the user has a specific permission.
   * Checks both realm roles and client roles for the configured clientId.
   */
  hasPermission(permission: string): boolean {
    return (
      this.hasRealmRole(permission) ||
      this.hasClientRole(this.config.clientId, permission)
    );
  }

  // ── Token Refresh ───────────────────────────────────────────────

  /**
   * Manually refresh using the configured strategy. Silent iframe refresh
   * rejects if a returned ID token has a missing or mismatched nonce.
   * This is called automatically when autoRefresh is enabled.
   */
  refreshTokens(): Promise<TokenResponse> {
    return this.tokenRefresher.refresh();
  }

  // ── Events ──────────────────────────────────────────────────────

  /** Subscribe to an event. Returns an unsubscribe function. */
  on<K extends keyof IdenplaneEventMap>(
    event: K,
    handler: IdenplaneEventMap[K] extends void
      ? () => void
      : (data: IdenplaneEventMap[K]) => void,
  ): () => void {
    this.events.on(event, handler);
    return () => this.events.off(event, handler);
  }

  /** Unsubscribe from an event. */
  off<K extends keyof IdenplaneEventMap>(
    event: K,
    handler: IdenplaneEventMap[K] extends void
      ? () => void
      : (data: IdenplaneEventMap[K]) => void,
  ): void {
    this.events.off(event, handler);
  }

  // ── Public Helpers ──────────────────────────────────────────────────────

  /**
   * Returns a snapshot of the client's current configuration.
   * Useful for SDK extensions that need the base URL and realm.
   */
  getConfig(): Readonly<{
    url: string;
    realm: string;
    clientId: string;
    redirectUri: string;
    scopes: string[];
    autoRefresh: boolean;
    refreshBuffer: number;
    refreshStrategy: 'silent' | 'rotation' | 'eager';
    silentRedirectUri?: string;
    postLogoutRedirectUri?: string;
  }> {
    return {
      url: this.config.url,
      realm: this.config.realm,
      clientId: this.config.clientId,
      redirectUri: this.config.redirectUri,
      scopes: this.config.scopes,
      autoRefresh: this.config.autoRefresh,
      refreshBuffer: this.config.refreshBuffer,
      refreshStrategy: this.config.refreshStrategy,
      silentRedirectUri: this.config.silentRedirectUri,
      postLogoutRedirectUri: this.config.postLogoutRedirectUri,
    };
  }

  // ── DPoP (RFC 9449) ─────────────────────────────────────────────

  /**
   * A DPoP proof for calling your own API with the current access token
   * (`Authorization: DPoP <token>` plus this as the `DPoP` header). Null
   * when `dpop` is off or there is no access token.
   */
  async createDpopProof(method: string, url: string): Promise<string | null> {
    const token = this.getAccessToken();
    if (!this.dpop || !token) return null;
    return this.dpop.proof(method, url, token);
  }

  /** The RFC 7638 thumbprint of the DPoP key, or null when `dpop` is off. */
  async getDpopThumbprint(): Promise<string | null> {
    return this.dpop ? this.dpop.thumbprint() : null;
  }

  // ── Internal ────────────────────────────────────────────────────

  /** A token endpoint request: with a DPoP proof when `dpop` is on. */
  private tokenFetch(url: string, init: RequestInit): Promise<Response> {
    return this.dpop ? this.dpop.fetch(url, init) : fetch(url, init);
  }

  private isDpopBound(token: string): boolean {
    try {
      const cnf = (parseJwt(token) as { cnf?: { jkt?: unknown } }).cnf;
      return typeof cnf?.jkt === 'string';
    } catch {
      return false;
    }
  }


  private async getOidcConfig(): Promise<OpenIDConfiguration> {
    return this.discoveryClient.getConfig();
  }

  private storeTokens(tokens: TokenResponse): void {
    this.storage.set('access_token', tokens.access_token);
    if (tokens.refresh_token) {
      this.storage.set('refresh_token', tokens.refresh_token);
    }
    if (tokens.id_token) {
      this.storage.set('id_token', tokens.id_token);
    }
    // Clear cached user info so it's re-fetched with new token
    this.cachedUserInfo = null;
  }

  private clearTokens(): void {
    this.tokenRefresher.invalidateRefresh();
    this.storage.clear();
    this.cachedUserInfo = null;
  }
}
