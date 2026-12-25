/**
 * Axios client for the admin API.
 *
 * Credentials are stored in module-level variables (heap memory) rather than
 * sessionStorage, preventing XSS scripts from reading them via the Storage API
 * (issue #330).  The React AuthContext keeps these variables up to date through
 * the exported helpers below.
 */

import axios, { type InternalAxiosRequestConfig } from 'axios';
import { normalizeApiError } from './errors';
import { loginPath } from '../auth/returnTo';
import { hasInlineFeedback } from '../utils/getErrorMessage';

// ---------------------------------------------------------------------------
// In-memory credential store — module-level, never written to Web Storage.
// ---------------------------------------------------------------------------
let _apiKey: string | null = null;
let _token: string | null = null;
let pendingRefresh: Promise<string | null> | null = null;
let redirectingToLogin = false;

/** Called by AuthContext after a successful login. */
export function setCredentials(opts: { apiKey?: string; token?: string }) {
  redirectingToLogin = false;
  _apiKey = opts.apiKey ?? null;
  _token = opts.token ?? null;
}

/** Called on logout or a 401 response. */
export function clearCredentials() {
  _apiKey = null;
  _token = null;
}

/** Returns true when any credential is present (used by ProtectedRoute). */
export function hasCredentials(): boolean {
  return _apiKey !== null || _token !== null;
}

/**
 * Attempts to rehydrate the in-memory access token from the httpOnly
 * admin_rt cookie via GET /admin/auth/refresh.  Returns the token on
 * success, null if the cookie is missing or expired.
 */
export function refreshSession(): Promise<string | null> {
  if (pendingRefresh) return pendingRefresh;

  const currentToken = _token;
  const currentApiKey = _apiKey;
  pendingRefresh = axios
    .get<{ access_token: string }>('/admin/auth/refresh', { withCredentials: true })
    .then(({ data }) => {
      if (_token !== currentToken || _apiKey !== currentApiKey) return _token;
      if (data.access_token) setCredentials({ token: data.access_token });
      return data.access_token ?? null;
    })
    .catch(() => (_token !== currentToken ? _token : null))
    .finally(() => { pendingRefresh = null; });
  return pendingRefresh;
}

// ---------------------------------------------------------------------------
// 403 announcements
// ---------------------------------------------------------------------------
/** The window event ForbiddenNotice listens for. */
export const FORBIDDEN_EVENT = 'idenplane:forbidden';

export interface ForbiddenDetail {
  message: string;
}

/** Compatibility notice for direct requests outside the query caches. */
export function announceForbidden(body: unknown) {
  const { message } = normalizeApiError({ response: { status: 403, data: body } }, {});
  window.dispatchEvent(
    new CustomEvent<ForbiddenDetail>(FORBIDDEN_EVENT, { detail: { message } }),
  );
}

const interrupted = new WeakSet<object>();
const pendingRefusals = new WeakMap<object, number>();

/** The login redirect or MFA prompt owns this response. */
export function isAuthInterruption(error: unknown): boolean {
  return typeof error === 'object' && error !== null && interrupted.has(error);
}

/** A query, mutation or dialog already owns this refusal. */
export function claimForbidden(error: unknown) {
  if (typeof error !== 'object' || error === null) return;
  const timer = pendingRefusals.get(error);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    pendingRefusals.delete(error);
  }
}

// ---------------------------------------------------------------------------
// Admin console MFA
// ---------------------------------------------------------------------------
/**
 * The window event StepUpPrompt listens for: the server refused a request
 * because of admin MFA (`detail.code`).
 */
export const ADMIN_MFA_EVENT = 'idenplane:admin-mfa';
/** Fired by StepUpPrompt when a step-up ends: `detail.ok` says how. */
export const STEP_UP_DONE_EVENT = 'idenplane:step-up-done';

const ADMIN_MFA_CODES = new Set([
  'admin_mfa_enrolment_required',
  'admin_mfa_step_up_required',
  'admin_recent_mfa_required',
]);

export interface AdminMfaEventDetail {
  code: string;
}

/** The admin-MFA refusal code in a 403 body, if there is one. */
export function adminMfaCodeOf(body: unknown): string | null {
  const code =
    body && typeof body === 'object' && 'code' in body
      ? (body as { code: unknown }).code
      : undefined;
  return typeof code === 'string' && ADMIN_MFA_CODES.has(code) ? code : null;
}

/** Resolves when the step-up the server asked for ends: true if verified. */
export function waitForStepUp(): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (event: Event) => {
      window.removeEventListener(STEP_UP_DONE_EVENT, done);
      resolve((event as CustomEvent<{ ok: boolean }>).detail?.ok === true);
    };
    window.addEventListener(STEP_UP_DONE_EVENT, done);
  });
}

// ---------------------------------------------------------------------------
// Axios instances
// ---------------------------------------------------------------------------
// Both instances share the same in-memory credential injection and 401
// handling; they differ only in baseURL. `apiClient` targets the admin API
// (mounted under `/admin/...`), while `rootClient` targets root-mounted
// controllers that have no `/admin` prefix (e.g. setup-wizard, the realm
// registration endpoints) — mirroring how getHealthStatus reaches `/health`.
type AdminRequestConfig = InternalAxiosRequestConfig & { retriedSession?: boolean };

function createClient(baseURL: string) {
  const instance = axios.create({ baseURL });

  instance.interceptors.request.use((config) => {
    if (_token) {
      config.headers['Authorization'] = `Bearer ${_token}`;
    }
    if (_apiKey) {
      config.headers['x-admin-api-key'] = _apiKey;
    }
    return config;
  });

  instance.interceptors.response.use(
    (response) => response,
    async (error) => {
      const isOnLoginPage = /^\/console\/login\/?$/.test(window.location.pathname);
      if (error.response?.status === 401 && !isOnLoginPage) {
        const request = error.config as AdminRequestConfig | undefined;
        const authorization = request?.headers.get('Authorization');
        if (request && !request.retriedSession && _token &&
            typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
          // A different tab can renew the cookie while this tab still holds
          // the old bearer. Retry only if there is a replacement bearer.
          const failedToken = authorization.slice(7);
          const latest = _token === failedToken ? await refreshSession() : _token;
          if (latest && latest !== failedToken && latest === _token) {
            request.retriedSession = true;
            return instance.request(request);
          }
        }
        interrupted.add(error);
        // Concurrent 401s must not overwrite the first redirect after it clears
        // the credentials, losing the reason for signing in again.
        if (!redirectingToLogin) {
          redirectingToLogin = true;
          const expired = hasCredentials();
          clearCredentials();
          const { pathname, search, hash } = window.location;
          window.location.href = loginPath(pathname + search + hash) + (expired ? '&expired=1' : '');
        }
      }
      // An MFA refusal belongs exclusively to StepUpPrompt.
      if (error.response?.status === 403) {
        const mfaCode = adminMfaCodeOf(error.response?.data);
        if (mfaCode) {
          interrupted.add(error);
          window.dispatchEvent(
            new CustomEvent<AdminMfaEventDetail>(ADMIN_MFA_EVENT, {
              detail: { code: mfaCode },
            }),
          );
        } else {
          // Give the rejected promise to Query first. Direct API calls still
          // get the role-aware refusal if no cache took responsibility.
          pendingRefusals.set(error, window.setTimeout(() => {
            pendingRefusals.delete(error);
            if (!hasInlineFeedback(error)) announceForbidden(error.response.data);
          }, 0));
        }
      }
      return Promise.reject(error);
    },
  );

  return instance;
}

const apiClient = createClient(import.meta.env.VITE_API_BASE || '/admin');

/** Targets root-mounted controllers (no `/admin` prefix). */
export const rootClient = createClient('/');

export default apiClient;
