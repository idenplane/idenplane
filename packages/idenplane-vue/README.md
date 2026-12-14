# idenplane-vue

Vue 3 SDK for [Idenplane](https://github.com/idenplane/idenplane) — composables, a Vue plugin, Vue Router guard, and an `AuthProvider` component.

## Before you start

[Create a realm, a public client, and a user](https://docs.idenplane.com/guides/first-app) with a password. Use realm `my-realm` and client ID `my-app`. Enable `authorization_code` and `refresh_token` on the client and register these exact values.

| Client setting | Value |
|---|---|
| Redirect URI | `http://localhost:5173/callback` |
| Web origin | `http://localhost:5173` |
| Post-logout redirect URI | `http://localhost:5173/` |

For the `/admin` route, [assign the `admin` realm role](https://docs.idenplane.com/guides/authorization#assigning-roles-to-users) to your test user. Request the `roles` scope for realm and client role checks. It enables the `realm_access` and `resource_access` claims in the access token.

## Installation

```bash
npm create vue@latest vue-app -- --typescript
cd vue-app
npm install idenplane-vue idenplane-sdk vue-router
```

## Quick Start

### 1. Create one client and install the plugin

Create the client in its own module, so the plugin, the router guard and your components share one instance (one session, one `init()`):

```typescript
// src/auth.ts
import { IdenplaneClient } from 'idenplane-vue';

export const idenplane = new IdenplaneClient({
  url: 'http://localhost:3000',
  realm: 'my-realm',
  clientId: 'my-app',
  redirectUri: 'http://localhost:5173/callback',
  postLogoutRedirectUri: 'http://localhost:5173/',
  scopes: ['openid', 'profile', 'email', 'roles'],
  storage: 'sessionStorage',
});
```

```typescript
// src/main.ts
import { createApp } from 'vue';
import { IdenplanePlugin } from 'idenplane-vue';
import App from './App.vue';
import router from './router';
import { idenplane } from './auth';

const app = createApp(App);
app.use(IdenplanePlugin, { client: idenplane });
app.use(router);
app.mount('#app');
```

The quickstart uses `sessionStorage` to restore tokens on reload in the same tab. The SDK's default `memory` storage is cleared on reload. Scripts on the app's origin can read Web Storage tokens.

Replace the scaffold's root component with:

```vue
<!-- src/App.vue -->
<template>
  <RouterView />
</template>
```

### 2. Create the route components

```vue
<!-- src/Home.vue -->
<template>
  <RouterLink to="/dashboard">Dashboard</RouterLink>
  <RouterLink to="/admin">Admin</RouterLink>
</template>
```

```vue
<!-- src/Login.vue -->
<script setup lang="ts">
import { useAuth } from 'idenplane-vue';
import { useRoute } from 'vue-router';

const route = useRoute();
const { login, isLoading } = useAuth();

async function signIn() {
  const next = route.query.next;
  if (typeof next === 'string' && /^\/(admin|dashboard)([?#]|$)/.test(next)) {
    sessionStorage.setItem('idenplane:next', next);
  } else {
    sessionStorage.removeItem('idenplane:next');
  }
  await login();
}
</script>

<template>
  <p v-if="route.query.error === 'forbidden'">This page requires the admin role.</p>
  <button :disabled="isLoading" @click="signIn">Sign in</button>
</template>
```

```vue
<!-- src/Dashboard.vue -->
<script setup lang="ts">
import { useAuth } from 'idenplane-vue';

const { user, logout } = useAuth();
</script>

<template>
  <h1>Hello, {{ user?.preferred_username }}</h1>
  <button @click="logout">Sign out</button>
</template>
```

```vue
<!-- src/Admin.vue -->
<template>
  <h1>Admin</h1>
  <RouterLink to="/dashboard">Dashboard</RouterLink>
</template>
```

### 3. Handle the callback and protect routes

Keep `/callback` and `/login` public. When `/callback` receives `?code=…&state=…`, the plugin and `useAuth()` share the SDK's code exchange. Wait until `useAuth()` finishes loading, then return to the guard's `next` path saved by the sign-in page. Keep the registered callback URI fixed.

```vue
<!-- src/Callback.vue -->
<script setup lang="ts">
import { watchEffect } from 'vue';
import { useAuth } from 'idenplane-vue';
import { useRouter } from 'vue-router';

const router = useRouter();
const { isAuthenticated, isLoading } = useAuth();

watchEffect(() => {
  if (!isLoading.value && isAuthenticated.value) {
    const next = sessionStorage.getItem('idenplane:next');
    sessionStorage.removeItem('idenplane:next');
    void router.replace(next ?? '/dashboard');
  }
});
</script>

<template>
  <p v-if="isLoading">Signing you in…</p>
  <RouterLink v-else-if="!isAuthenticated" to="/login">Try signing in again</RouterLink>
</template>
```

```typescript
// src/router/index.ts
import { createRouter, createWebHistory } from 'vue-router';
import { createAuthGuard } from 'idenplane-vue';
import { idenplane } from '../auth'; // the client the plugin was given
import Admin from '../Admin.vue';
import Callback from '../Callback.vue';
import Dashboard from '../Dashboard.vue';
import Home from '../Home.vue';
import Login from '../Login.vue';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: Home },
    { path: '/login', component: Login },
    { path: '/callback', component: Callback },
    {
      path: '/dashboard',
      component: Dashboard,
      meta: { requiresAuth: true },
    },
    {
      path: '/admin',
      component: Admin,
      meta: { requiresAuth: true, roles: ['admin'] },
    },
  ],
});

router.beforeEach(createAuthGuard({ loginRoute: '/login' }, idenplane));

export default router;
```

Start the app and open `http://localhost:5173`.

```bash
npm run dev -- --port 5173 --strictPort
```

### Open the login page in the app's language

`login()` takes the authorization request options of `idenplane-sdk` 2.1+:

```vue
<!-- src/LocalizedSignIn.vue -->
<script setup lang="ts">
import { useAuth } from 'idenplane-vue';

defineProps<{ locale: string }>();
const { login } = useAuth();
</script>

<template>
  <button @click="login({ uiLocales: locale })">Sign in</button>
</template>
```

To send a language on every login, set `uiLocales` on the client. A `uiLocales` passed to `login()` wins. Use `useBrowserLocale: true` to send the browser's languages. `extraParams` cannot set `client_id`, `redirect_uri`, `response_type`, `state`, `nonce`, `code_challenge`, `code_challenge_method` or `scope`: `login()` throws. See [Login options](../idenplane-js/README.md#login-options).

## AuthProvider component (scoped context)

Instead of the plugin, `AuthProvider` provides a client to a component subtree and starts its `init()`. To use it in the quickstart, remove the plugin registration in `src/main.ts` and keep the same client in the guard and provider.

```vue
<!-- src/App.vue -->
<template>
  <AuthProvider :client="idenplane">
    <RouterView />
  </AuthProvider>
</template>

<script setup lang="ts">
import { AuthProvider } from 'idenplane-vue';
import { idenplane } from './auth';
</script>
```


## User info and permissions

The example uses a Vue SDK release with `hasAnyRole` and `hasAllRoles`.

```vue
<!-- src/UserStatus.vue -->
<script setup lang="ts">
import { usePermissions, useUser } from 'idenplane-vue';

const { user } = useUser();
const { hasRole, hasAnyRole } = usePermissions();
</script>

<template>
  <p v-if="user?.email_verified">Email verified</p>
  <RouterLink v-if="hasRole('admin')" to="/admin">Admin</RouterLink>
  <p v-if="hasAnyRole(['editor', 'admin'])">You can edit content.</p>
</template>
```

## API Reference

### Plugin

- `IdenplanePlugin` — Vue plugin: `app.use(IdenplanePlugin, { client })` to provide an existing client, or `app.use(IdenplanePlugin, IdenplaneConfig)` to let the plugin create one

### Composables

- `useAuth()` — `{ isAuthenticated, user, isLoading, login, logout, getToken, client }`; `login(options?: LoginOptions)` takes `scope`, `uiLocales`, `loginHint`, `prompt`, `acrValues`, `idpHint` and `extraParams`
- `useUser()` — `{ user, isLoading, refresh }`
- `usePermissions()` — `{ roles, hasRole, hasPermission, hasAnyRole, hasAllRoles }`. `roles` is a computed ref of realm roles. `hasAnyRole(roles)` and `hasAllRoles(roles)` accept an array of realm role names

### Navigation Guard

- `createAuthGuard(options?, client?)` — returns a `NavigationGuard`. Pass the shared client as `client`.
  - `options.loginRoute` — redirect path (default: `'/login'`)
  - `options.roles` — global required roles

### Components

- `<AuthProvider>` — provides a client to a component subtree and calls its `init()`. Props: `client`, or `url`, `realm`, `client-id`, `redirect-uri` (plus optional `scopes`, `storage`, `auto-refresh`, `ui-locales`)

## License

MIT
