# idenplane-nextjs

Next.js SDK for [Idenplane](https://github.com/idenplane/idenplane) — integrates Idenplane OIDC authentication into Next.js applications with support for the App Router, Pages Router, middleware, and Server Components.

## Before you start

[Create a realm, a public client, and a user](https://docs.idenplane.com/guides/first-app) with a password. Use realm `my-realm` and client ID `my-app`. Enable `authorization_code` and `refresh_token` on the client and register these exact values.

| Client setting | Value |
|---|---|
| Redirect URI | `http://localhost:3001/callback` |
| Web origin | `http://localhost:3001` |
| Post-logout redirect URI | `http://localhost:3001/` |

For a new project, run `npx create-next-app@latest next-app` and choose TypeScript and App Router. Run the install command in your project directory. The paths below assume you chose to keep `app/` at the project root.

## Installation

```bash
npm install idenplane-nextjs idenplane-sdk jose
```

`jose` is needed by the server-side helpers (`/server`, `/api`, `/session`), which verify tokens against the realm's JWKS.

## How the pieces fit

Sign-in happens in the browser: `AuthProvider` runs the authorization code flow with PKCE and keeps the tokens in the browser. Nothing sends those tokens to your Next.js server on page navigation, so:

- **Your own API routes** (`withAuth`, `withAuthHandler`) read the access token from the `Authorization: Bearer` header. Send it from the browser with `getToken()`.
- **Middleware and Server Components** (`createAuthMiddleware`, `getServerAuth`, `getServerUser`) read it from an HttpOnly cookie, `idenplane_access_token`. Mount the `idenplane-nextjs/session` route handler and call `syncSessionCookie(client)` in the browser: it stores the token in that cookie after sign-in and after every refresh, and clears it on sign-out.

The token-verifying helpers take an `audience`. Use the calling client's ID for a token without a resource indicator, or the resource identifier for a token issued to an API.

For a design where the browser never holds tokens at all, see the server-session (BFF) mode of the [Next.js quickstart](https://github.com/idenplane/idenplane/tree/dev/examples/nextjs-quickstart).

## Quick Start

Use `sessionStorage` to restore browser auth after a reload in the same tab. The SDK's default `memory` storage is cleared on reload, even if the server cookie is still present. Scripts on the application origin can access browser tokens.

The session cookie is shared across tabs. A fresh tab shows the signed-out browser UI until it signs in, and server-rendered pages can still recognize the cookie.

### 1. Create the client, sync the cookie, and wrap your app

```tsx
// app/providers.tsx
'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { AuthProvider, IdenplaneClient, syncSessionCookie } from 'idenplane-nextjs';

const SessionReady = createContext(false);

export function useSessionReady() {
  return useContext(SessionReady);
}

export function Providers({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [sessionReady, setSessionReady] = useState(false);
  const [client] = useState(
    () =>
      new IdenplaneClient({
        url: 'http://localhost:3000',
        realm: 'my-realm',
        clientId: 'my-app',
        redirectUri: 'http://localhost:3001/callback',
        postLogoutRedirectUri: 'http://localhost:3001/',
        scopes: ['openid', 'profile', 'email', 'roles'],
        storage: 'sessionStorage',
      }),
  );

  useEffect(() => syncSessionCookie(client, {
    onSynced(authenticated) {
      setSessionReady(authenticated);
      if (!authenticated) router.refresh();
    },
  }), [client, router]);

  return (
    <AuthProvider client={client}>
      <SessionReady.Provider value={sessionReady}>{children}</SessionReady.Provider>
    </AuthProvider>
  );
}
```

Wrap the contents of your root layout in `Providers`. Keep your existing metadata, font setup, and body classes if the scaffold added them. A minimal layout with the scaffold's global stylesheet looks like this.

```tsx
// app/layout.tsx
import type { ReactNode } from 'react';
import './globals.css';
import { NavBar } from './nav-bar';
import { Providers } from './providers';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <NavBar />
          {children}
        </Providers>
      </body>
    </html>
  );
}
```

### 2. Mount the session cookie route

```typescript
// app/api/auth/session/route.ts
import { createSessionCookieHandlers } from 'idenplane-nextjs/session';

export const { POST, DELETE } = createSessionCookieHandlers({
  serverUrl: 'http://localhost:3000',
  realm: 'my-realm',
  audience: 'my-app',
});
```

`POST` verifies the access token (signature, issuer, audience, expiry and `typ: "Bearer"`) and sets `idenplane_access_token` as `HttpOnly; Secure; SameSite=Lax; Path=/`, expiring with the token. `DELETE` clears it. Both refuse cross-site requests (checked with `Sec-Fetch-Site` and `Origin`), so another site cannot plant its own token in a user's browser.

### 3. Add the navigation, login, and callback

```tsx
// app/nav-bar.tsx
'use client';

import Link from 'next/link';
import { useAuth } from 'idenplane-nextjs';

export function NavBar() {
  const { isAuthenticated, user, logout, isLoading } = useAuth();

  async function signOut() {
    await fetch('/api/auth/session', { method: 'DELETE' });
    await logout();
  }

  return (
    <nav>
      <Link href="/">Home</Link>{' '}
      <Link href="/dashboard" prefetch={false}>Dashboard</Link>{' '}
      {isLoading ? (
        <span>Loading...</span>
      ) : isAuthenticated ? (
        <>
          <span>{user?.preferred_username}</span>{' '}
          <button onClick={signOut}>Sign out</button>
        </>
      ) : (
        <Link href="/login">Sign in</Link>
      )}
    </nav>
  );
}
```

```tsx
// app/login/page.tsx
'use client';

import { useAuth } from 'idenplane-nextjs';

export default function LoginPage() {
  const { login, isLoading } = useAuth();

  async function signIn() {
    const next = new URLSearchParams(window.location.search).get('next');
    // Only accept dashboard paths from the guard.
    if (next === '/dashboard' || next?.startsWith('/dashboard/')) {
      sessionStorage.setItem('idenplane:next', next);
    } else {
      sessionStorage.removeItem('idenplane:next');
    }
    await login();
  }

  return <button disabled={isLoading} onClick={signIn}>Sign in with Idenplane</button>;
}
```

```tsx
// app/callback/page.tsx
'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from 'idenplane-nextjs';
import { useSessionReady } from '../providers';

export default function CallbackPage() {
  const router = useRouter();
  const { isAuthenticated, isLoading } = useAuth();
  const sessionReady = useSessionReady();

  useEffect(() => {
    if (isLoading || !isAuthenticated || !sessionReady) return;
    const next = sessionStorage.getItem('idenplane:next');
    sessionStorage.removeItem('idenplane:next');
    router.replace(next ?? '/');
  }, [isLoading, isAuthenticated, sessionReady, router]);

  if (!isLoading && !isAuthenticated) return <Link href="/login">Try signing in again</Link>;
  return <p>Signing you in…</p>;
}
```

`AuthProvider` exchanges the code on `/callback`. The callback waits for that exchange and the session cookie write before navigating to the original page. The navigation clears the server cookie before starting sign-out, and Idenplane returns the browser to the registered post-logout URI.

### 4. Redirect signed-out users

For Next.js 16 and later, save this file as `proxy.ts` next to `app/`. For Next.js 15, save the same file as `middleware.ts`. Both versions use the default export.

```typescript
// proxy.ts (Next.js 16+) or middleware.ts (Next.js 15)
import { NextResponse, type NextRequest } from 'next/server';
import { createAuthMiddleware } from 'idenplane-nextjs/middleware';

const authMiddleware = createAuthMiddleware({
  serverUrl: 'http://localhost:3000',
  realm: 'my-realm',
  clientId: 'my-app',
  protectedPaths: ['/dashboard'],
  loginPath: '/login',
});

export default function authGuard(request: NextRequest) {
  return authMiddleware(request, NextResponse);
}

export const config = {
  matcher: ['/dashboard/:path*'],
};
```

### 5. Add a protected Server Component

Next.js 16 with `cacheComponents: true` requires a `Suspense` boundary around the component that reads `cookies()`. The same page works on Next.js 15.

```tsx
// app/dashboard/page.tsx
import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getServerUser } from 'idenplane-nextjs/server';

export default function DashboardPage() {
  return (
    <Suspense fallback={<p>Loading dashboard…</p>}>
      <Dashboard />
    </Suspense>
  );
}

async function Dashboard() {
  const user = await getServerUser(await cookies(), {
    serverUrl: 'http://localhost:3000',
    realm: 'my-realm',
    audience: 'my-app',
  });

  if (!user) redirect('/login?next=/dashboard');

  return <h1>Hello, {user.preferred_username}!</h1>;
}
```

Start Next.js and open `http://localhost:3001/dashboard`.

```bash
npm run dev -- --port 3001
```

### 6. API Routes (Pages Router)

In a Pages Router app, use this instead of the App Router handler below. Both use `/api/profile`.

```typescript
// pages/api/profile.ts
import { withAuth } from 'idenplane-nextjs/api';

export default withAuth(
  { serverUrl: 'http://localhost:3000', realm: 'my-realm', audience: 'my-app' },
  (req, res) => {
    res.json({ user: req.authUser });
  },
);
```

### 7. Route Handlers (App Router)

```typescript
// app/api/profile/route.ts
import { withAuthHandler } from 'idenplane-nextjs/api';

export const GET = withAuthHandler(
  { serverUrl: 'http://localhost:3000', realm: 'my-realm', audience: 'my-app' },
  (_req, user) => Response.json({ user }),
);
```

Call these with the access token from the browser:

```tsx
// app/profile-button.tsx
'use client';

import { useAuth } from 'idenplane-nextjs';

export function ProfileButton() {
  const { getToken, isAuthenticated } = useAuth();

  async function loadProfile() {
    const token = getToken();
    if (!token) return;
    const response = await fetch('/api/profile', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`Profile request failed: ${response.status}`);
    console.log(await response.json());
  }

  return <button onClick={loadProfile} disabled={!isAuthenticated}>Load profile</button>;
}
```

## API Reference

### `idenplane-nextjs` (default export)

Re-exports from `idenplane-sdk/react`:

- `AuthProvider` / `IdenplaneProvider` — context provider
- `useAuth()` — authentication state and actions; `login(options?: LoginOptions)` (see above)
- `useUser()` — current user info
- `usePermissions()` — role and permission helpers
- `ProtectedRoute` — render-gate component
- `IdenplaneClient` — raw client class

And:

- `syncSessionCookie(client, { endpoint?, onError?, onSynced? })` — keeps the session cookie in step with the client; returns a function that stops it. `endpoint` defaults to `/api/auth/session`. `onSynced(authenticated)` runs after a successful cookie write or deletion.

### `idenplane-nextjs/session`

- `createSessionCookieHandlers({ serverUrl, realm, audience, cookieName?, secure?, allowedOrigins?, allowInsecureHttp? })` — returns `{ POST, DELETE }` route handlers.

### `idenplane-nextjs/middleware`

- `createAuthMiddleware({ serverUrl, realm, clientId, protectedPaths?, loginPath?, cookieName?, allowInsecureHttp? })` — Redirect guard for Proxy or Middleware. `loginPath` defaults to `/login`.

### `idenplane-nextjs/server`

- `getServerAuth(cookies, { serverUrl, realm, audience, cookieName?, allowInsecureHttp? })` — returns `AuthSession | null` (`{ accessToken, payload, isAuthenticated }`)
- `getServerUser(cookies, config)` — returns `User | null`

### `idenplane-nextjs/api`

- `withAuth({ serverUrl, realm, audience, requiredRoles?, allowInsecureHttp? }, handler)` — Pages Router API handler wrapper
- `withAuthHandler(config, handler)` — App Router Route Handler wrapper

## Upgrading from 1.x

- `withAuth`, `withAuthHandler`, `getServerAuth` and `getServerUser` require `audience`, and throw a configuration error without it.
- `getServerAuth` and `getServerUser` now verify the cookie's token (they used to decode it without checking the signature), so they need a configuration object and `jose`.
- Tokens are verified with `idenplane-sdk` 2.x, which also refuses ID tokens and other non-access tokens.
- Nothing in 1.x set the `idenplane_access_token` cookie these helpers read. Add the `idenplane-nextjs/session` route and `syncSessionCookie` (steps 1 and 2).
- In Next.js 15 and later, `cookies()` returns a Promise: pass `await cookies()`.

## License

MIT
