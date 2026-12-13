# idenplane-angular

Angular SDK for [Idenplane](https://github.com/idenplane/idenplane) — an injectable `AuthService`, functional providers, a route guard, and an HTTP interceptor.

## Installation

```bash
npm install idenplane-angular idenplane-sdk rxjs
```

## Quick Start

### 1. Register the providers

```typescript
// app.config.ts
import { type ApplicationConfig } from '@angular/core';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { authInterceptor, provideIdenplane } from 'idenplane-angular';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter(routes),
    provideIdenplane({
      url: 'http://localhost:3000',
      realm: 'my-realm',
      clientId: 'my-app',
      redirectUri: 'http://localhost:4200/callback',
      storage: 'sessionStorage',
      bearerTokenOrigins: ['http://localhost:8080'],
    }),
    provideHttpClient(withInterceptors([authInterceptor])),
  ],
};
```

Use `appConfig` in `bootstrapApplication(AppComponent, appConfig)`. Register the callback URI with your Idenplane client and give the Angular app a public `/callback` route. `AuthService` exchanges the code when it starts up on that route.

### 2. Inject `AuthService`

```typescript
import { AsyncPipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import { AuthService } from 'idenplane-angular';

@Component({
  selector: 'app-nav',
  standalone: true,
  imports: [AsyncPipe],
  template: `
    @if (auth.isLoading$ | async) {
      <span>Loading...</span>
    } @else if (auth.isAuthenticated$ | async) {
      <span>{{ (auth.user$ | async)?.name }}</span>
      <button (click)="auth.logout()">Sign Out</button>
    } @else {
      <button (click)="auth.login()">Sign In</button>
    }
  `,
})
export class NavComponent {
  readonly auth = inject(AuthService);
}
```

### Open the login page in the app's language

`login()` takes the authorization request options of `idenplane-sdk` 2.1+:

```typescript
this.auth.login({ uiLocales: 'ar' });                     // ui_locales=ar
this.auth.login({ uiLocales: [this.locale], loginHint: 'alice@example.com' });
this.auth.login({ idpHint: 'google' });                   // kc_idp_hint
this.auth.login({ prompt: 'login', acrValues: 'mfa', extraParams: { max_age: '300' } });
```

To send a language on every login, add `uiLocales` to the configuration (`provideIdenplane({ ..., uiLocales: 'ar' })`, for example from Angular's `LOCALE_ID`); a `uiLocales` passed to `login()` wins. `useBrowserLocale: true` sends the browser's languages instead. `extraParams` cannot set `client_id`, `redirect_uri`, `response_type`, `state`, `nonce`, `code_challenge`, `code_challenge_method` or `scope`: `login()` throws.

### 3. Protect routes with `authGuard`

```typescript
// app.routes.ts
import { Routes } from '@angular/router';
import { authGuard } from 'idenplane-angular';

export const routes: Routes = [
  { path: '', component: HomeComponent },
  {
    path: 'dashboard',
    component: DashboardComponent,
    canActivate: [authGuard],
  },
  {
    path: 'admin',
    component: AdminComponent,
    canActivate: [authGuard],
    data: { roles: ['admin'] },
  },
];
```

### 4. Attach access tokens to API requests

The `authInterceptor` registered above attaches the access token to the Idenplane server and the exact origins in `bearerTokenOrigins`. Add your application's origin to that list to authenticate relative URLs such as `/api/orders`. For a trusted request that returns a 401, the interceptor refreshes the session and retries once. If refresh fails, the caller receives the original 401.

## API Reference

### `provideIdenplane(config)`

Registers the configuration and the `AuthService` factory. In an NgModule application, use the module's `providers` array. Replace `imports: [IdenplaneModule.forRoot(config)]` or `importProvidersFrom(IdenplaneModule.forRoot(config))` with `provideIdenplane(config)` in application providers. Applications that provide `IDENPLANE_CONFIG` directly can still inject `AuthService` from the root injector.

The deprecated `IdenplaneModule.forRoot(config)` can also go directly in `providers`. It includes the class-based interceptor provider for `provideHttpClient(withInterceptorsFromDi())`.

### `AuthService`

| Member | Type | Description |
|--------|------|-------------|
| `isAuthenticated$` | `Observable<boolean>` | Reactive auth state |
| `isLoading$` | `Observable<boolean>` | True while initializing |
| `user$` | `Observable<UserInfo \| null>` | Current user |
| `isAuthenticated` | `boolean` | Synchronous getter |
| `user` | `UserInfo \| null` | Synchronous getter |
| `login(opts?: LoginOptions)` | `Promise<void>` | Redirect to login; `opts`: `scope`, `uiLocales`, `loginHint`, `prompt`, `acrValues`, `idpHint`, `extraParams` |
| `logout()` | `Promise<void>` | Log out |
| `getToken()` | `string \| null` | Current access token |
| `hasRole(role)` | `boolean` | Realm role check |
| `hasPermission(perm)` | `boolean` | Permission check |
| `getRoles()` | `string[]` | All realm roles |

### `authGuard`

Functional `CanActivateFn` guard. Reads `route.data.roles` and `route.data.loginPath`. `AuthGuard` remains an alias.

### `AUTH_INTERCEPTOR_PROVIDER`

Registers the legacy `AuthInterceptor` class through a factory. Use it with `provideHttpClient(withInterceptorsFromDi())` when you configure the SDK separately from `IdenplaneModule.forRoot()`.

### `authInterceptor`

Functional interceptor for use with `withInterceptors([authInterceptor])`. Same origin rules.

### `shouldAttachToken(url, origins, baseUrl?)`, `resolveBearerTokenOrigins(config)`, `normalizeOrigin(origin)`

The matching helpers the interceptors use, exported for custom interceptors (for example `fetch` wrappers or WebSocket clients) that need the same rule.

## License

MIT
