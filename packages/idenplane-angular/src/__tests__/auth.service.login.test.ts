import '@angular/compiler'; // Load Angular's partially compiled HTTP dependencies in Vitest.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HTTP_INTERCEPTORS } from '@angular/common/http';
import { createEnvironmentInjector, Injector, runInInjectionContext, type EnvironmentInjector } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { filter } from 'rxjs/operators';
import { IDENPLANE_CONFIG } from '../auth.config.js';
import { AUTH_INTERCEPTOR_PROVIDER, AuthInterceptor } from '../auth.interceptor.js';
import { IdenplaneModule, provideIdenplane } from '../auth.module.js';
import { AuthService } from '../auth.service.js';
import type { LoginOptions } from '../auth.service.js';

const IDP = 'https://idp.example.com';

function stubBrowser() {
  const location = { href: 'https://app.example.com/' };
  const values = new Map<string, string>();
  vi.stubGlobal('window', {
    location,
    history: { replaceState: vi.fn() },
    sessionStorage: {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => void values.set(k, v),
      removeItem: (k: string) => void values.delete(k),
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        authorization_endpoint: `${IDP}/realms/demo/protocol/openid-connect/auth`,
        token_endpoint: `${IDP}/realms/demo/protocol/openid-connect/token`,
      }),
    })),
  );
  return location;
}

const config = {
  url: IDP,
  realm: 'demo',
  clientId: 'demo-app',
  redirectUri: 'https://app.example.com/callback',
  autoRefresh: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('provideIdenplane', () => {
  it.each([
    ['forRoot', [IdenplaneModule.forRoot(config)]],
    ['independent factory provider', [provideIdenplane(config), AUTH_INTERCEPTOR_PROVIDER]],
  ] as const)('registers the legacy interceptor via %s', (_name, providers) => {
    stubBrowser();
    const injector = createEnvironmentInjector([...providers], Injector.NULL as EnvironmentInjector);
    try {
      expect(injector.get(HTTP_INTERCEPTORS)).toEqual([expect.any(AuthInterceptor)]);
    } finally {
      injector.destroy();
    }
  });

  it('has a root factory that injects the configuration token', () => {
    stubBrowser();
    const injector = Injector.create({ providers: [{ provide: IDENPLANE_CONFIG, useValue: config }] });
    expect(AuthService.ɵprov.providedIn).toBe('root');
    const auth = runInInjectionContext(injector, () => AuthService.ɵprov.factory());
    expect(auth.bearerTokenOrigins.has(IDP)).toBe(true);
    auth.ngOnDestroy();
  });

  it('creates AuthService through its factory and clears its state on a rejected refresh', async () => {
    stubBrowser();
    const injector = createEnvironmentInjector([provideIdenplane(config)], Injector.NULL as EnvironmentInjector);
    try {
      const auth = injector.get(AuthService);
      expect(injector.get(AuthService)).toBe(auth);
      const claims = btoa(JSON.stringify({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 600 }));
      auth.client['storage'].set('access_token', `header.${claims}.signature`);
      auth.client['storage'].set('refresh_token', 'old-refresh-token');
      await firstValueFrom(auth.isLoading$.pipe(filter((loading) => !loading)));
      expect(auth.isAuthenticated).toBe(true);

      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'invalid_grant' }, { status: 400 })));
      await expect(auth.client.refreshTokens()).rejects.toThrow('invalid_grant');
      expect(auth.isAuthenticated).toBe(false);
      expect(auth.user).toBeNull();
    } finally {
      injector.destroy();
    }
  });
});

describe('AuthService callback', () => {
  it('publishes auth, user and loading state once each on successful sign-in', async () => {
    const location = stubBrowser();
    const initial = new AuthService(config);
    await initial.login();
    initial.ngOnDestroy();

    const params = new URL(location.href).searchParams;
    location.href = `${config.redirectUri}?code=test-code&state=${params.get('state')}`;
    const claims = { sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 600 };
    const tokens = {
      access_token: `header.${btoa(JSON.stringify(claims))}.signature`,
      id_token: `header.${btoa(JSON.stringify({ ...claims, nonce: params.get('nonce') }))}.signature`,
    };
    const fetchDiscovery = fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (url.endsWith('/token') ? Response.json(tokens) : fetchDiscovery(url))),
    );

    const auth = new AuthService(config);
    const authenticated: boolean[] = [];
    const users: (string | null)[] = [];
    const loading: boolean[] = [];
    auth.isAuthenticated$.subscribe((value) => authenticated.push(value));
    auth.user$.subscribe((user) => users.push(user?.sub ?? null));
    auth.isLoading$.subscribe((value) => loading.push(value));
    await firstValueFrom(auth.isLoading$.pipe(filter((value) => !value)));

    expect(authenticated).toEqual([false, true]);
    expect(users).toEqual([null, 'user-1']);
    expect(loading).toEqual([true, false]);
    auth.ngOnDestroy();
  });

  it('reports an OAuth error redirect through authError$', async () => {
    const location = stubBrowser();
    const initial = new AuthService(config);
    await initial.login();
    initial.ngOnDestroy();

    const state = new URL(location.href).searchParams.get('state');
    location.href = `${config.redirectUri}?error=access_denied&error_description=User%20denied&state=${state}`;

    const auth = new AuthService(config);
    const errors: (string | null)[] = [];
    auth.authError$.subscribe((err) => errors.push(err?.message ?? null));
    await firstValueFrom(auth.isLoading$.pipe(filter((value) => !value)));

    expect(errors).toContain('User denied');
    expect(await firstValueFrom(auth.isAuthenticated$)).toBe(false);
    auth.ngOnDestroy();
  });
});

describe('AuthService.login() options', () => {
  it('passes the authorization request options to the login URL', async () => {
    const location = stubBrowser();
    const auth = new AuthService(config);
    const options: LoginOptions = {
      uiLocales: ['ar', 'en'],
      loginHint: 'alice@example.com',
      prompt: 'login',
      acrValues: 'mfa',
      idpHint: 'google',
      extraParams: { max_age: '300' },
    };
    await auth.login(options);
    const url = new URL(location.href);
    expect(url.origin + url.pathname).toBe(`${IDP}/realms/demo/protocol/openid-connect/auth`);
    expect(url.searchParams.get('ui_locales')).toBe('ar en');
    expect(url.searchParams.get('login_hint')).toBe('alice@example.com');
    expect(url.searchParams.get('prompt')).toBe('login');
    expect(url.searchParams.get('acr_values')).toBe('mfa');
    expect(url.searchParams.get('kc_idp_hint')).toBe('google');
    expect(url.searchParams.get('max_age')).toBe('300');
    auth.ngOnDestroy();
  });

  it('uses uiLocales from the configuration', async () => {
    const location = stubBrowser();
    const auth = new AuthService({ ...config, uiLocales: 'fr' });
    await auth.login();
    expect(new URL(location.href).searchParams.get('ui_locales')).toBe('fr');
    auth.ngOnDestroy();
  });

  it('refuses extraParams that override a protected parameter', async () => {
    const location = stubBrowser();
    const auth = new AuthService(config);
    await expect(auth.login({ extraParams: { redirect_uri: 'https://evil.example.com' } })).rejects.toThrow(
      'extraParams cannot set "redirect_uri"',
    );
    expect(location.href).toBe('https://app.example.com/');
    auth.ngOnDestroy();
  });
});
