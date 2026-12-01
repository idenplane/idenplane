/**
 * idenplane-nextjs — Next.js SDK for Idenplane
 *
 * Re-exports the core React components from `idenplane-sdk/react` so you can
 * import everything from a single package entry point.
 *
 * For server-side utilities import from the dedicated sub-paths:
 *   - `idenplane-nextjs/middleware`  — Next.js Edge middleware
 *   - `idenplane-nextjs/server`      — Server Component helpers
 *   - `idenplane-nextjs/api`         — API route helpers
 *   - `idenplane-nextjs/session`     — route handlers that set and clear the
 *                                       HttpOnly access-token cookie
 */
import type { IdenplaneClient as CoreClient } from 'idenplane-sdk/react';

export {
  AuthProvider,
  IdenplaneProvider,
  useAuth,
  useIdenplane,
  useUser,
  usePermissions,
  useRoles,
  ProtectedRoute,
  IdenplaneClient,
} from 'idenplane-sdk/react';

export { syncSessionCookie } from './session-client.js';
export type { SyncSessionCookieOptions } from './session-client.js';

/**
 * Options of `useAuth().login()`: `scope`, `state`, and the authorization
 * request parameters of `idenplane-sdk` 2.1+ (`uiLocales`, `loginHint`,
 * `prompt`, `acrValues`, `idpHint`, `extraParams`).
 */
export type LoginOptions = NonNullable<Parameters<CoreClient['login']>[0]>;

export type {
  AuthProviderProps,
  IdenplaneProviderProps,
  ProtectedRouteProps,
  IdenplaneConfig,
  TokenResponse,
  TokenClaims,
  UserInfo,
} from 'idenplane-sdk/react';
