<p align="center">
  <img src="https://idenplane.com/logo.svg" alt="Idenplane" width="60" />
</p>

<h2 align="center">idenplane-sdk</h2>

<p align="center">
  <strong>Official client SDK for <a href="https://idenplane.com">Idenplane</a></strong><br />
  <sub>Zero-dependency TypeScript SDK with OAuth 2.0 PKCE, token management, React bindings, and Next.js support.</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0.0-blue" alt="v1.0.0" />
  <img src="https://img.shields.io/badge/bundle-~5KB_gzipped-green" alt="bundle size" />
  <img src="https://img.shields.io/badge/TypeScript-first-blue" alt="TypeScript" />
  <img src="https://img.shields.io/badge/React-18%2B-61dafb" alt="React 18+" />
</p>

---

## Install

```bash
npm install idenplane-sdk
```

---

## Quick Start

### Vanilla JavaScript / TypeScript

```typescript
import { IdenplaneClient } from 'idenplane-sdk';

const idenplane = new IdenplaneClient({
  url: 'http://localhost:3000',
  realm: 'my-realm',
  clientId: 'my-app',
  redirectUri: 'http://localhost:5173/callback',
  storage: 'sessionStorage',
});

// Initialize (restores existing session if any)
await idenplane.init();

if (!idenplane.isAuthenticated()) {
  // Redirects to Idenplane login page
  await idenplane.login();
}
```

On your callback page:

```typescript
const idenplane = new IdenplaneClient({/* same config */});
const success = await idenplane.handleCallback();
if (success) {
  const user = idenplane.getUserInfo();
  console.log(`Welcome, ${user?.name}!`);
}
```

Use the same `storage: 'sessionStorage'` setting on both pages to keep tokens
across a full-page navigation after the callback in the same tab. Page scripts
can read tokens in `sessionStorage`. The SDK defaults to `memory` to limit XSS
exposure, and a full page load discards those tokens. With `memory`, complete
the callback and continue in the same document in a single-page app, or
configure `refreshStrategy: 'silent'` and the [iframe callback](#token-refresh-strategies).
With that setup, `init()` can sign in again if the browser can access an active
Idenplane session in the iframe.

### React

```tsx
import {
  AuthProvider,
  useAuth,
  useUser,
  usePermissions,
} from 'idenplane-sdk/react';

function App() {
  return (
    <AuthProvider
      serverUrl="http://localhost:3000"
      realm="my-realm"
      clientId="my-app"
      redirectUri="http://localhost:5173/callback"
      onLogin={(tokens) => console.log('Logged in!')}
      onLogout={() => console.log('Logged out!')}
      onError={(err) => console.error('Auth error:', err)}
    >
      <Main />
    </AuthProvider>
  );
}

function Main() {
  const { isAuthenticated, isLoading, login, logout, getToken } = useAuth();
  const user = useUser();
  const { hasRole, hasPermission, roles } = usePermissions();

  if (isLoading) return <div>Loading...</div>;

  if (!isAuthenticated) {
    return <button onClick={() => login()}>Sign In</button>;
  }

  return (
    <div>
      <p>Welcome, {user?.name}!</p>
      <p>Token: {getToken()}</p>
      {hasRole('admin') && <p>You are an admin.</p>}
      {hasPermission('read:reports') && <p>You can read reports.</p>}
      <p>Your roles: {roles.join(', ')}</p>
      <button onClick={() => logout()}>Sign Out</button>
    </div>
  );
}
```

### AuthProvider with pre-built client

```tsx
import { IdenplaneClient } from 'idenplane-sdk';
import { AuthProvider } from 'idenplane-sdk/react';

const client = new IdenplaneClient({
  url: 'http://localhost:3000',
  realm: 'my-realm',
  clientId: 'my-app',
  redirectUri: 'http://localhost:5173/callback',
  refreshStrategy: 'rotation', // 'rotation' | 'silent' | 'eager'
  storage: 'sessionStorage', // 'sessionStorage' | 'localStorage' | 'memory'
});

function App() {
  return (
    <AuthProvider client={client}>
      <Main />
    </AuthProvider>
  );
}
```

### ProtectedRoute

```tsx
import { AuthProvider, ProtectedRoute } from 'idenplane-sdk/react';
import { useNavigate } from 'react-router-dom';

function AdminPage() {
  const navigate = useNavigate();

  return (
    <ProtectedRoute
      roles={['admin']}
      fallback={<div>Loading...</div>}
      onUnauthorized={() => {
        navigate('/login');
        return null;
      }}
      onForbidden={() => <div>Access denied. Admin role required.</div>}
    >
      <AdminDashboard />
    </ProtectedRoute>
  );
}
```

---

## Token Refresh Strategies

Configure how the SDK refreshes tokens via the `refreshStrategy` option:

| Strategy   | Description                                                          |
| ---------- | -------------------------------------------------------------------- |
| `rotation` | _(default)_ Uses refresh token grant to get a new access token       |
| `eager`    | Like `rotation`, but refreshes proactively at 2× the `refreshBuffer` |
| `silent`   | Uses a hidden iframe with `prompt=none` for silent re-auth           |

```typescript
const client = new IdenplaneClient({
  url: 'http://localhost:3000',
  realm: 'my-realm',
  clientId: 'my-app',
  redirectUri: 'http://localhost:5173/callback',
  refreshStrategy: 'eager', // refresh 60 seconds before expiry (2× default 30s)
  refreshBuffer: 30, // seconds before expiry to trigger refresh
  autoRefresh: true, // enable automatic refresh (default: true)
});
```

For the `silent` strategy, your app's redirect URI page must post a message back to the parent window:

```html
<!-- /callback page for silent refresh -->
<script>
  const params = new URLSearchParams(window.location.search);
  window.parent.postMessage(
    {
      type: 'idenplane:silent_callback',
      code: params.get('code'),
      state: params.get('state'),
      error: params.get('error'),
    },
    window.location.origin,
  );
</script>
```

---

## Event System

Subscribe to SDK events to react to authentication state changes:

```typescript
const client = new IdenplaneClient({ ... });

// Subscribe — returns an unsubscribe function
const unsubscribe = client.on('login', (tokens) => {
  console.log('User logged in, token:', tokens.access_token);
});

client.on('logout', () => {
  console.log('User logged out');
});

client.on('tokenRefresh', (tokens) => {
  console.log('Token refreshed silently');
});

client.on('error', (error) => {
  console.error('Auth error:', error.message);
});

client.on('ready', (isAuthenticated) => {
  console.log('Client initialized, authenticated:', isAuthenticated);
});

// Unsubscribe when done
unsubscribe();
// or
client.off('login', myHandler);
```

Alternatively, pass callbacks directly in the config:

```typescript
const client = new IdenplaneClient({
  url: 'http://localhost:3000',
  realm: 'my-realm',
  clientId: 'my-app',
  redirectUri: '/callback',
  onLogin: (tokens) => saveSession(tokens),
  onLogout: (reason) => {
    if (reason === undefined) clearSession();
  },
  onError: (err) => reportError(err),
  onTokenRefresh: (tokens) => updateSession(tokens),
});
```

---

## Next.js Integration

### Server-side authentication in API routes

```typescript
// pages/api/profile.ts  (or app/api/profile/route.ts)
import type { NextApiRequest, NextApiResponse } from 'next';
import { getServerSideAuth } from 'idenplane-sdk/server';

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  const { user, isAuthenticated } = await getServerSideAuth(req, {
    issuerUrl: 'http://localhost:3000',
    realm: 'my-realm',
    audience: 'my-spa', // the client ID(s) whose tokens this API accepts
  });

  if (!isAuthenticated) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  res.json({
    id: user!.sub,
    username: user!.preferred_username,
    email: user!.email,
  });
}
```

### getServerSideProps

```typescript
import { getServerSideAuth } from 'idenplane-sdk/server';

export const getServerSideProps = async ({ req }) => {
  const { user, isAuthenticated } = await getServerSideAuth(req, {
    issuerUrl: 'http://localhost:3000',
    realm: 'my-realm',
    audience: 'my-spa', // the client ID(s) whose tokens this API accepts
  });

  if (!isAuthenticated) {
    return { redirect: { destination: '/login', permanent: false } };
  }

  return {
    props: {
      user: { sub: user!.sub, name: user!.name, email: user!.email },
    },
  };
};
```

### Next.js Middleware

```typescript
// middleware.ts
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { createNextMiddleware } from 'idenplane-sdk/server';

const authMiddleware = createNextMiddleware({
  issuerUrl: 'http://localhost:3000',
  realm: 'my-realm',
  audience: 'my-spa', // the client ID(s) whose tokens this API accepts
  protectedPaths: ['/dashboard', '/api/protected'],
  loginPath: '/login',
  forbiddenPath: '/403',
});

export async function middleware(request: NextRequest) {
  const result = await authMiddleware(request as any);

  if (result?.redirect) {
    return NextResponse.redirect(new URL(result.redirect, request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next|public|favicon.ico).*)'],
};
```

---

## Login options

`login()` takes optional authorization request parameters, so the hosted login page can open in your app's language, prefill the user, or go straight to an identity provider:

```typescript
// Open the login page in the app's language
await idenplane.login({ uiLocales: 'ar' }); // ui_locales=ar
await idenplane.login({ uiLocales: ['fr-CA', 'fr'] }); // ui_locales=fr-CA fr

// Or once for every login (a uiLocales passed to login() wins)
const idenplane = new IdenplaneClient({ /* ... */ uiLocales: i18n.language });
// Opt in to the browser's languages when nothing else is set
const idenplane = new IdenplaneClient({ /* ... */ useBrowserLocale: true });
```

| Option        | Sent as                        | Example                                              |
| ------------- | ------------------------------ | ---------------------------------------------------- |
| `uiLocales`   | `ui_locales` (space-separated) | `'ar'`, `['fr-CA', 'fr']`                            |
| `loginHint`   | `login_hint`                   | `'alice@example.com'`                                |
| `prompt`      | `prompt`                       | `'login'`, `'consent'`, `'select_account'`, `'none'` |
| `acrValues`   | `acr_values` (space-separated) | `'mfa'`                                              |
| `idpHint`     | `kc_idp_hint`                  | `'google'` (identity provider alias)                 |
| `extraParams` | as given                       | `{ max_age: '300' }`                                 |
| `scope`       | `scope`                        | `['openid', 'profile']`                              |

The named options win over an `extraParams` entry of the same name. `extraParams` cannot set the parameters the SDK sets itself (`client_id`, `redirect_uri`, `response_type`, `state`, `nonce`, `code_challenge`, `code_challenge_method`, `scope`): `login()` throws before it navigates. The silent-refresh iframe (`prompt=none`) does not use these options. Needs `idenplane-sdk` 2.1.0 or newer.

In React, `useAuth().login({ uiLocales: 'ar' })` takes the same options, and `<AuthProvider uiLocales="ar">` sets the default.

### Pushed authorization requests

With pushed authorization requests (RFC 9126), `login()` first sends the authorization request to the server's PAR endpoint and then sends the browser to the authorization endpoint with only `client_id` and the `request_uri` it got back, so the request's parameters never appear in the browser's address bar. By default the SDK does this when discovery says the realm requires it (`require_pushed_authorization_requests`). Set `pushedAuthorizationRequests: true` for a client that requires it on its own, or to use it whenever the server offers it; `false` turns it off. The browser calls the PAR endpoint, so the app's origin must be one of the client's web origins.

```typescript
const idenplane = new IdenplaneClient({ /* ... */ pushedAuthorizationRequests: true });
```

## Login transaction and logout behavior

Tokens default to memory. During a login redirect, the SDK saves the PKCE verifier, state, and a fresh nonce in tab-scoped `sessionStorage`. This transaction is isolated by server, realm, client, and callback URI, expires after ten minutes, and is removed after a successful code exchange or logout. Login fails before redirecting if the browser cannot save the transaction. Memory tokens are lost on a full page reload. Persistent token storage remains an explicit opt-in.

If a code exchange returns an ID token, its `nonce` must match the one sent in the authorization request. A missing or mismatched nonce causes `handleCallback()` to emit an `error` event and reject with an `Error` before storing any tokens. With the silent iframe strategy, `refreshTokens()` also rejects on a nonce failure and leaves the existing tokens in place. This check does not apply to the refresh token grant.

In a browser, `logout()` revokes the refresh token, clears local authentication, and navigates to the discovered OpenID Connect logout endpoint to end the browser SSO session. The ID token is sent as `id_token_hint`; access and refresh tokens are not placed in the navigation URL. Set `postLogoutRedirectUri` to a URI registered in the client's `postLogoutRedirectUris` to return to your application. Without an ID token the SDK omits the return URI. If discovery is unavailable, local logout still occurs but provider logout cannot be guaranteed. Server-side logout uses POST without browser navigation.

## DPoP (sender-constrained tokens)

With `dpop: true` the client creates an ECDSA P-256 key with Web Crypto whose private key is **non-extractable**: page script can sign with it but can never read it. Every token request (code exchange, refresh) and UserInfo call carries a `DPoP` proof ([RFC 9449](https://www.rfc-editor.org/rfc/rfc9449)), and Idenplane binds the access token (and, for this public client, the refresh token) to the key. A token copied out of the page is refused anywhere without the key.

```typescript
const idenplane = new IdenplaneClient({
  url: 'https://auth.example.com',
  realm: 'my-realm',
  clientId: 'my-spa',
  redirectUri: 'https://app.example.com/callback',
  dpop: true,
});

// Calling your own API with a bound token:
const url = 'https://api.example.com/orders';
const res = await fetch(url, {
  headers: {
    Authorization: `DPoP ${idenplane.getAccessToken()}`,
    DPoP: (await idenplane.createDpopProof('GET', url))!,
  },
});
```

- The key is kept in IndexedDB when `storage` is `sessionStorage` or `localStorage` (the stored refresh token is bound to it), and in memory with the default `memory` storage. `logout()` discards it.
- When the server asks for a nonce (`use_dpop_nonce`), the request is retried once with the `DPoP-Nonce` it sent.
- `login()` binds the authorization code to the key from the start ([RFC 9449 §10](https://www.rfc-editor.org/rfc/rfc9449#section-10)): it sends the key's thumbprint as `dpop_jkt`, and a pushed authorization request also carries a `DPoP` proof (§10.1), so a code intercepted on its way back is useless without the key. This needs a key that survives the login redirect: it is done when the key is kept in IndexedDB (`storage: 'sessionStorage'` or `'localStorage'`). With the default `storage: 'memory'`, or when the browser refuses to store the key, the code is left unbound and the tokens are bound at the code exchange, as before.
- The silent refresh (`refreshStrategy: 'silent'`, a hidden iframe with `prompt=none`) does the same: its code exchange carries a proof, and its authorization request carries `dpop_jkt` when the key is kept in IndexedDB. Up to `idenplane-sdk` 2.2.0 it exchanged the code without a proof and got unbound tokens.
- UserInfo uses the `DPoP` scheme only for a token that is actually bound (`cnf.jkt`), so `dpop: true` also works against a server that issues Bearer tokens.

## SSR Compatibility

The SDK is fully SSR-safe. When `window` is undefined (e.g., in Node.js / Next.js):

- Storage automatically falls back to `MemoryStorage`
- `login()` throws without a browser; `logout()` still revokes refresh tokens and clears local state without navigating
- `init()` and token operations work without errors

```typescript
// This works safely in both browser and SSR environments
const client = new IdenplaneClient({
  url: 'http://localhost:3000',
  realm: 'my-realm',
  clientId: 'my-app',
  redirectUri: '/callback',
  storage: 'memory', // explicit for SSR, or falls back automatically
});
```

---

## API Reference

### `IdenplaneClient`

#### Constructor

```typescript
new IdenplaneClient(config: IdenplaneConfig)
```

| Option                  | Type                                             | Default                          | Description                                                                                     |
| ----------------------- | ------------------------------------------------ | -------------------------------- | ----------------------------------------------------------------------------------------------- |
| `url`                   | `string`                                         | _required_                       | Idenplane server URL                                                                            |
| `realm`                 | `string`                                         | _required_                       | Realm name                                                                                      |
| `clientId`              | `string`                                         | _required_                       | OAuth2 client ID (PUBLIC client)                                                                |
| `redirectUri`           | `string`                                         | _required_                       | Callback URL after login                                                                        |
| `scopes`                | `string[]`                                       | `['openid', 'profile', 'email']` | OAuth2 scopes to request                                                                        |
| `storage`               | `'sessionStorage' \| 'localStorage' \| 'memory'` | `'memory'`                       | Where to persist tokens (separate from the short-lived login transaction)                       |
| `autoRefresh`           | `boolean`                                        | `true`                           | Automatically refresh tokens before expiry                                                      |
| `refreshBuffer`         | `number`                                         | `30`                             | Seconds before expiry to trigger refresh                                                        |
| `refreshStrategy`       | `'rotation' \| 'silent' \| 'eager'`              | `'rotation'`                     | Token refresh strategy                                                                          |
| `postLogoutRedirectUri` | `string`                                         | —                                | URL to redirect after logout                                                                    |
| `uiLocales`             | `string \| string[]`                             | —                                | Language(s) of the hosted login page, sent as `ui_locales` on every `login()`                   |
| `useBrowserLocale`      | `boolean`                                        | `false`                          | Send the browser's languages (`navigator.languages`) as `ui_locales` when no `uiLocales` is set |
| `pushedAuthorizationRequests` | `boolean`                              | —                                | Push the authorization request (RFC 9126): `true` whenever offered, `false` never; unset, only when the realm requires it |
| `dpop`                  | `boolean`                                        | `false`                          | Bind tokens to a non-extractable browser key with DPoP (RFC 9449); see [DPoP](#dpop-sender-constrained-tokens) |
| `onLogin`               | `(tokens: TokenResponse) => void`                | —                                | Called on successful login                                                                      |
| `onLogout`              | `(reason?: 'session-expired') => void`            | —                                | Called on explicit logout or when refresh is rejected                                             |
| `onError`               | `(error: Error) => void`                         | —                                | Called on error                                                                                 |
| `onTokenRefresh`        | `(tokens: TokenResponse) => void`                | —                                | Called on token refresh                                                                         |

#### Methods

| Method                          | Returns                     | Description                                                            |
| ------------------------------- | --------------------------- | ---------------------------------------------------------------------- |
| `init()`                        | `Promise<boolean>`          | Initialize client, restore session. Returns `true` if authenticated    |
| `login(options?)`               | `Promise<void>`             | Redirect to Idenplane login page (see [Login options](#login-options)) |
| `handleCallback(url?)`          | `Promise<boolean>`          | Exchange authorization code for tokens                                 |
| `logout()`                      | `Promise<void>`             | Clear tokens and call server logout endpoint                           |
| `getAccessToken()`              | `string \| null`            | Current access token (null if expired)                                 |
| `getTokenClaims()`              | `TokenClaims \| null`       | Parsed access token JWT payload                                        |
| `getIdTokenClaims()`            | `TokenClaims \| null`       | Parsed ID token JWT payload                                            |
| `isAuthenticated()`             | `boolean`                   | Whether user has a valid, non-expired access token                     |
| `fetchUserInfo()`               | `Promise<UserInfo \| null>` | Fetch user info from the server UserInfo endpoint                      |
| `getUserInfo()`                 | `UserInfo \| null`          | Cached UserInfo response or all ID token claims, including custom claims |
| `hasRealmRole(role)`            | `boolean`                   | Check if user has a realm-level role                                   |
| `hasClientRole(clientId, role)` | `boolean`                   | Check if user has a client-level role                                  |
| `hasPermission(permission)`     | `boolean`                   | Check realm or default client role                                     |
| `getRealmRoles()`               | `string[]`                  | All realm roles for the current user                                   |
| `getClientRoles(clientId)`      | `string[]`                  | All client roles for a specific client                                 |
| `refreshTokens()`               | `Promise<TokenResponse>`    | Manually trigger a token refresh                                       |
| `createDpopProof(method, url)`  | `Promise<string \| null>`   | A DPoP proof for calling your API with the current token (`dpop: true`) |
| `getDpopThumbprint()`           | `Promise<string \| null>`   | The RFC 7638 thumbprint of the DPoP key (`cnf.jkt` of bound tokens)    |
| `on(event, handler)`            | `() => void`                | Subscribe to SDK events — returns unsubscribe function                 |
| `off(event, handler)`           | `void`                      | Unsubscribe from SDK events                                            |

#### Events

| Event          | Payload         | Fires When                                         |
| -------------- | --------------- | -------------------------------------------------- |
| `login`        | `TokenResponse` | After successful login or callback                 |
| `logout`       | —               | After logout completes                             |
| `tokenRefresh` | `TokenResponse` | After a silent token refresh                       |
| `error`        | `Error`         | On any authentication error                        |
| `ready`        | `boolean`       | After `init()` completes (`true` if authenticated) |

---

### React

Import from `idenplane-sdk/react`.

#### `<AuthProvider>`

| Prop                 | Type                               | Description                                                    |
| -------------------- | ---------------------------------- | -------------------------------------------------------------- |
| `client`             | `IdenplaneClient`                  | Pre-built client (mutually exclusive with inline config props) |
| `serverUrl`          | `string`                           | Idenplane server URL (alternative to `client`)                 |
| `realm`              | `string`                           | Realm name (alternative to `client`)                           |
| `clientId`           | `string`                           | OAuth2 client ID (alternative to `client`)                     |
| `redirectUri`        | `string`                           | Redirect URI (alternative to `client`)                         |
| `scope`              | `string[]`                         | OAuth2 scopes                                                  |
| `autoHandleCallback` | `boolean`                          | Auto-handle `/callback` redirect (default: `true`)             |
| `onReady`            | `(authenticated: boolean) => void` | Called when initialization is complete                         |
| `onLogin`            | `(tokens: TokenResponse) => void`  | Called on login                                                |
| `onLogout`           | `(reason?: 'session-expired') => void` | Called on explicit logout or when refresh is rejected         |
| `onError`            | `(error: Error) => void`           | Called on error                                                |
| `onTokenRefresh`     | `(tokens: TokenResponse) => void`  | Called on token refresh                                        |

#### `useAuth()`

```typescript
const { isAuthenticated, isLoading, login, logout, getToken, user, client } =
  useAuth();
```

| Property          | Type                          | Description                    |
| ----------------- | ----------------------------- | ------------------------------ |
| `isAuthenticated` | `boolean`                     | Whether the user is logged in  |
| `isLoading`       | `boolean`                     | `true` during initialization   |
| `login`           | `(options?) => Promise<void>` | Trigger login redirect         |
| `logout`          | `() => Promise<void>`         | Trigger logout                 |
| `getToken`        | `() => string \| null`        | Get current access token       |
| `user`            | `UserInfo \| null`            | Current user profile           |
| `client`          | `IdenplaneClient`             | Underlying SDK client instance |

#### `useUser()`

```typescript
const user = useUser();
// user?.sub, user?.name, user?.email, user?.preferred_username, etc.
```

Returns the current user's profile information, or `null` if not authenticated.

#### `usePermissions()`

```typescript
const { hasRole, hasPermission, roles } = usePermissions();

hasRole('admin'); // boolean — check realm role
hasPermission('read:reports'); // boolean — check realm or client role
roles; // string[] — all realm roles
```

#### `<ProtectedRoute>`

| Prop             | Type                      | Description                        |
| ---------------- | ------------------------- | ---------------------------------- |
| `roles`          | `string[]`                | Required realm roles (optional)    |
| `fallback`       | `ReactNode`               | Shown while loading                |
| `onUnauthorized` | `() => ReactNode \| null` | Called when not authenticated      |
| `onForbidden`    | `() => ReactNode \| null` | Called when lacking required roles |

---

### Server (`idenplane-sdk/server`)

#### `verifyToken(token, config, options?)`

Verifies an Idenplane access token: the signature against the realm's JWKS
(asymmetric algorithms only), the issuer (`{issuerUrl}/realms/{realm}`), the
audience, `exp`, and that the token really is an access token
(`typ: "Bearer"`).

```typescript
const payload = await verifyToken(accessToken, {
  issuerUrl: 'http://localhost:3000',
  realm: 'my-realm',
  audience: 'my-spa', // the client ID(s) whose tokens this API accepts
});
```

**`audience` is required** (since 2.0.0). An Idenplane access token's `aud`
is the `client_id` of the client that requested it, so set `audience` to the
client ID of the application that calls this API (your SPA, mobile app or
service account), or an array of them. A token issued to any other client of
the realm is rejected. Admin impersonation tokens carry the realm name as `aud` (not a client ID); add the realm name to `audience` if this API should accept them. Without this check an API would accept every access
token the realm ever issued, to any application. A missing or empty
`audience` throws a configuration error; the request helpers below throw it
when they are created.

**Only access tokens are accepted** (since 2.0.0). The realm signs ID tokens
(`typ: "ID"`), logout tokens and admin tokens with the same key as access
tokens. `verifyToken` rejects anything whose `typ` claim is not `"Bearer"`
with `InvalidTokenTypeError` (`code: 'invalid_token'`), so an ID token
taken from a logout URL or a log cannot be replayed as an access token.

**Certificate-bound tokens (RFC 8705).** A client registered with
`tlsClientCertificateBoundAccessTokens` receives tokens carrying
`cnf: { "x5t#S256": … }`, valid only together with the mutual-TLS client
certificate they were issued to. Pass the certificate the request presented,
as its DER bytes or its thumbprint:

```typescript
import { verifyToken, computeX5tS256 } from 'idenplane-sdk/server';

// Node https server with requestCert: true
const der = req.socket.getPeerX509Certificate()?.raw;
const payload = await verifyToken(accessToken, config, { certificate: der });

// or, behind a proxy that forwards the thumbprint you trust
const payload2 = await verifyToken(accessToken, config, {
  certificateThumbprint: await computeX5tS256(der),
});
```

A bound token verified without a certificate, or with a different one, is
rejected with `CertificateBindingError` (`code: 'invalid_token'`); answer it
with `401` and `WWW-Authenticate: Bearer error="invalid_token"`. Unbound
tokens verify exactly as before. `getServerSideAuth`, `createNextMiddleware`,
`createIdenplaneMiddleware` and `createIdenplaneGuard` pass no certificate, so
they reject bound tokens: call `verifyToken` yourself on routes that accept
them.

`computeX5tS256(der)` returns the RFC 8705 thumbprint (base64url SHA-256 of
the DER, unpadded). It uses Web Crypto, so it also runs in edge runtimes.

#### `requestAuthorizationDecision(config, subjectToken, question)`

Asks the realm's authorization policies whether the user of an access token
may do an action, through the decision API
(`POST /realms/{realm}/authz/decision`). The calling application
authenticates as a confidential client (`clientSecret` with HTTP Basic, or a
`clientAssertion` for private_key_jwt); `subjectToken` is the user's access
token, issued to that client or meant for it. The server builds the subject
(roles, groups, attributes, organizations, token claims) itself.

```typescript
import { requestAuthorizationDecision } from 'idenplane-sdk/server';

const { decision, policies } = await requestAuthorizationDecision(
  {
    issuerUrl: 'https://idp.example.com',
    realm: 'my-realm',
    clientId: 'orders-api',
    clientSecret: process.env.ORDERS_API_SECRET!,
  },
  accessToken,
  { action: 'approve', resource: { type: 'order', id: '42' } },
);
if (decision !== 'PERMIT') return res.status(403).end();
```

`decision` is `PERMIT`, `DENY` or `NOT_APPLICABLE` (no policy matched).
`requestAuthorizationDecisions(config, subjectToken, questions)` asks up to
50 questions about the same user in one request and returns the answers in
order. A refused request (bad client credentials, an inactive or foreign
token) throws `AuthorizationDecisionError` with the HTTP `status` and the
OAuth `error`.

#### `getServerSideAuth(req, config)`

Helper for Next.js API routes and `getServerSideProps`.

#### `createNextMiddleware(config)`

Factory for Next.js middleware with route protection.

#### `createIdenplaneMiddleware(config)`

Express middleware for token validation.

#### `createIdenplaneGuard(config)`

NestJS guard factory for token validation.

### Webhooks (`idenplane-sdk/webhooks`)

Verifies the `X-Idenplane-Signature: t=<unix seconds>,v1=<hex>` header of a webhook delivery: `v1` must be the HMAC-SHA256 of `<t>.<raw body>` with the webhook's secret, and `t` must be within the tolerance window (300 seconds by default), so a captured delivery cannot be replayed later. Web Crypto only (no `jose`), so it runs on Node.js 18+, Deno, Bun, Cloudflare Workers and Edge runtimes.

```typescript
import express from 'express';
import {
  constructWebhookEvent,
  WebhookVerificationError,
} from 'idenplane-sdk/webhooks';

app.post(
  '/webhooks/idenplane',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    try {
      const event = await constructWebhookEvent({
        payload: req.body, // the raw body (Buffer), not parsed JSON
        signatureHeader: req.header('X-Idenplane-Signature'),
        secret: process.env.WEBHOOK_SIGNING_SECRET!,
      });
      console.log(event.eventType, event.realmId);
      res.sendStatus(200);
    } catch (err) {
      if (err instanceof WebhookVerificationError)
        return res.status(401).send(err.code);
      throw err;
    }
  },
);
```

| Export                            | Description                                                                                           |
| --------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `verifyWebhookSignature(options)` | Resolves if the delivery is authentic and recent, rejects with a `WebhookVerificationError` otherwise |
| `constructWebhookEvent(options)`  | Verifies, then returns the parsed JSON body                                                           |
| `WebhookVerificationError`        | `code` is `missing_header`, `malformed_header`, `timestamp_out_of_range` or `signature_mismatch`      |

Options: `payload` (the raw body: `string`, `Uint8Array`/`Buffer` or `ArrayBuffer`), `signatureHeader`, `secret`, `toleranceSeconds` (default 300) and `now` (Unix seconds, for tests). See the [Webhooks guide](https://docs.idenplane.com/guides/webhooks#verifying-the-signature) for the signature format.

---

## Backend Integration

### Express

```typescript
import express from 'express';
import { createIdenplaneMiddleware } from 'idenplane-sdk/server';

const app = express();
const idenplane = createIdenplaneMiddleware({
  issuerUrl: 'http://localhost:3000',
  realm: 'my-realm',
  audience: 'my-spa', // the client ID(s) whose tokens this API accepts
  requiredRoles: ['user'], // optional
});

app.get('/api/profile', idenplane, (req: any, res) => {
  res.json(req.user); // IdenplaneTokenPayload
});
```

### NestJS

```typescript
import { createIdenplaneGuard } from 'idenplane-sdk/server';

const IdenplaneGuard = createIdenplaneGuard({
  issuerUrl: 'http://localhost:3000',
  realm: 'my-realm',
  audience: 'my-spa', // the client ID(s) whose tokens this API accepts
});

@Controller('api')
export class AppController {
  @Get('profile')
  @UseGuards(IdenplaneGuard)
  getProfile(@Req() req) {
    return req.user;
  }
}
```

---

## Attaching Tokens to API Requests

```typescript
// With fetch
const res = await fetch('/api/profile', {
  headers: {
    Authorization: `Bearer ${idenplane.getAccessToken()}`,
  },
});

// With axios interceptor
api.interceptors.request.use((config) => {
  const token = idenplane.getAccessToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});
```

---

## Full SPA Callback Flow (React Router)

```tsx
// main.tsx
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider, ProtectedRoute } from 'idenplane-sdk/react';

function App() {
  return (
    <AuthProvider
      serverUrl="http://localhost:3000"
      realm="my-realm"
      clientId="my-app"
      redirectUri="http://localhost:5173/callback"
    >
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute
                onUnauthorized={() => {
                  window.location.href = '/login';
                  return null;
                }}
              >
                <Dashboard />
              </ProtectedRoute>
            }
          />
          <Route path="/login" element={<Login />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
```

---

## Error Handling

```typescript
idenplane.on('error', (error) => {
  console.error('Auth error:', error.message);

  // Common errors:
  // - "No refresh token available" — user needs to re-login
  // - "State mismatch — possible CSRF attack"
  // - "Missing PKCE verifier"
  // - "ID token nonce mismatch" — start a new login
  // - "token_exchange_failed" — authorization code invalid or expired
});
```

---

## Idenplane Client Setup

For the SDK to work, register a **PUBLIC** client in Idenplane:

1. Open the Idenplane Admin Console at `/console`
2. Navigate to your realm > **Clients** > **Create**
3. Set **Client Type** to `PUBLIC`
4. Add your app's URL to **Redirect URIs** (e.g., `http://localhost:5173/callback`)
5. Add your app's origin to **Web Origins** (e.g., `http://localhost:5173`)
6. Enable the `authorization_code` and `refresh_token` grant types

---

## License

MIT

---

<p align="center">
  Part of <a href="https://idenplane.com">Idenplane</a> — Open-source Identity & Access Management
</p>
