import { afterEach, describe, expect, it, vi } from 'vitest';
import { IdenplaneClient } from '../client.js';
import { applyAuthorizationParams } from '../authorization-params.js';
import { performSilentRefresh } from '../silent-refresh.js';
import type { IdenplaneConfig } from '../types.js';

const config: IdenplaneConfig = {
  url: 'http://localhost:3000',
  realm: 'test',
  clientId: 'browser',
  redirectUri: 'http://localhost:3001/callback',
  autoRefresh: false,
};

function setup(navigatorValue?: { languages?: string[]; language?: string }) {
  const values = new Map<string, string>();
  const storage = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => {
      values.set(k, v);
    },
    removeItem: (k: string) => {
      values.delete(k);
    },
  };
  const location = { href: 'http://localhost:3001/' };
  vi.stubGlobal('window', { sessionStorage: storage, location, history: { replaceState: vi.fn() } });
  vi.stubGlobal('navigator', navigatorValue);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ authorization_endpoint: config.url + '/authorize', token_endpoint: config.url + '/token' }),
    })),
  );
  return { location, values };
}

async function loginUrl(clientConfig: IdenplaneConfig, options?: Parameters<IdenplaneClient['login']>[0]) {
  const { location } = setup();
  await new IdenplaneClient(clientConfig).login(options);
  return new URL(location.href);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('login() authorization parameters', () => {
  const fixedParams = [
    'client_id', 'code_challenge', 'code_challenge_method', 'nonce',
    'redirect_uri', 'response_type', 'scope', 'state',
  ];

  it('sends only the fixed parameters by default', async () => {
    const url = await loginUrl(config);
    expect([...url.searchParams.keys()].sort()).toEqual(fixedParams);
  });

  it('generates an independent nonce for every login even when the caller reuses state', async () => {
    const { location } = setup();
    const client = new IdenplaneClient(config);
    const state = 'app-state';
    await client.login({ state });
    const first = new URL(location.href).searchParams.get('nonce');
    expect(first).toBeTruthy();
    expect(first).not.toBe(state);

    await client.login({ state });
    const second = new URL(location.href).searchParams.get('nonce');
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
  });

  it('adds ui_locales, login_hint, prompt, acr_values and kc_idp_hint', async () => {
    const url = await loginUrl(config, {
      uiLocales: ['ar', 'en'],
      loginHint: 'alice@example.com',
      prompt: 'login',
      acrValues: ['mfa', 'phr'],
      idpHint: 'google',
    });
    expect(url.searchParams.get('ui_locales')).toBe('ar en');
    expect(url.searchParams.get('login_hint')).toBe('alice@example.com');
    expect(url.searchParams.get('prompt')).toBe('login');
    expect(url.searchParams.get('acr_values')).toBe('mfa phr');
    expect(url.searchParams.get('kc_idp_hint')).toBe('google');
    expect(url.searchParams.get('client_id')).toBe('browser');
  });

  it('accepts uiLocales as a string', async () => {
    const url = await loginUrl(config, { uiLocales: 'fr-CA' });
    expect(url.searchParams.get('ui_locales')).toBe('fr-CA');
  });

  it('uses the configured uiLocales, and a login option overrides it', async () => {
    expect((await loginUrl({ ...config, uiLocales: 'de' })).searchParams.get('ui_locales')).toBe('de');
    expect((await loginUrl({ ...config, uiLocales: 'de' }, { uiLocales: 'ar' })).searchParams.get('ui_locales')).toBe(
      'ar',
    );
  });

  it("does not send the browser's language unless useBrowserLocale is set", async () => {
    const { location } = setup({ languages: ['pt-BR', 'pt'], language: 'pt-BR' });
    await new IdenplaneClient(config).login();
    expect(new URL(location.href).searchParams.has('ui_locales')).toBe(false);

    await new IdenplaneClient({ ...config, useBrowserLocale: true }).login();
    expect(new URL(location.href).searchParams.get('ui_locales')).toBe('pt-BR pt');

    await new IdenplaneClient({ ...config, useBrowserLocale: true, uiLocales: 'es' }).login();
    expect(new URL(location.href).searchParams.get('ui_locales')).toBe('es');
  });

  it('adds extraParams, and the named options win over the same name', async () => {
    const url = await loginUrl(config, {
      uiLocales: 'ar',
      extraParams: { ui_locales: 'en', max_age: '300', claims_locales: 'ar' },
    });
    expect(url.searchParams.get('max_age')).toBe('300');
    expect(url.searchParams.get('claims_locales')).toBe('ar');
    expect(url.searchParams.get('ui_locales')).toBe('ar');
  });

  it.each(fixedParams)('refuses extraParams.%s without navigating', async (key) => {
    const { location, values } = setup();
    await expect(new IdenplaneClient(config).login({ extraParams: { [key]: 'attacker' } })).rejects.toThrow(
      `extraParams cannot set "${key}"`,
    );
    expect(location.href).toBe('http://localhost:3001/');
    expect(values.size).toBe(0);
  });

  it('points scope to its own option', () => {
    expect(() => applyAuthorizationParams(new URLSearchParams(), { extraParams: { scope: 'admin' } })).toThrow(
      'use the scope option instead',
    );
  });

  it('can request prompt=none for a login', async () => {
    const url = await loginUrl(config, { prompt: 'none' });
    expect(url.searchParams.get('prompt')).toBe('none');
  });
});

describe('silent refresh', () => {
  it('keeps prompt=none and its fixed parameters', async () => {
    vi.useFakeTimers();
    const values = new Map<string, string>();
    const iframe = { style: {} as Record<string, string>, src: '' };
    vi.stubGlobal('window', {
      location: { origin: 'http://localhost:3001' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('document', {
      createElement: () => iframe,
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
    });
    const pending = performSilentRefresh(
      {
        storage: {
          get: (k: string) => values.get(k) ?? null,
          set: (k: string, v: string) => void values.set(k, v),
          remove: (k: string) => void values.delete(k),
          clear: () => values.clear(),
        },
        clientId: 'browser',
        scopes: ['openid'],
        redirectUri: config.redirectUri,
        silentRedirectUri: 'http://localhost:3001/silent',
        getOidcConfig: async () => ({
          authorization_endpoint: config.url + '/authorize',
          token_endpoint: config.url + '/token',
        }),
      },
      { current: null },
    );
    const settled = pending.catch((err: Error) => err);
    await vi.waitFor(() => expect(iframe.src).not.toBe(''));
    const url = new URL(iframe.src);
    expect(url.searchParams.get('prompt')).toBe('none');
    expect(url.searchParams.has('ui_locales')).toBe(false);
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:3001/silent');
    vi.advanceTimersByTime(10_001);
    expect(await settled).toBeInstanceOf(Error);
  });
});
