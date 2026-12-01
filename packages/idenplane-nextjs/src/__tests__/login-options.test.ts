import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { IdenplaneClient } from '../index.js';
import type { LoginOptions } from '../index.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('login options through idenplane-nextjs', () => {
  it('types the authorization request options', () => {
    expectTypeOf<LoginOptions>().toHaveProperty('uiLocales');
    expectTypeOf<LoginOptions>().toHaveProperty('loginHint');
    expectTypeOf<LoginOptions>().toHaveProperty('prompt');
    expectTypeOf<LoginOptions>().toHaveProperty('acrValues');
    expectTypeOf<LoginOptions>().toHaveProperty('idpHint');
    expectTypeOf<LoginOptions>().toHaveProperty('extraParams');
  });

  it('opens the login page in the requested language', async () => {
    const location = { href: 'https://app.example.com/' };
    const values = new Map<string, string>();
    vi.stubGlobal('window', {
      location,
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
          authorization_endpoint: 'https://idp.example.com/realms/demo/protocol/openid-connect/auth',
          token_endpoint: 'https://idp.example.com/realms/demo/protocol/openid-connect/token',
        }),
      })),
    );
    const client = new IdenplaneClient({
      url: 'https://idp.example.com',
      realm: 'demo',
      clientId: 'demo-app',
      redirectUri: 'https://app.example.com/callback',
      autoRefresh: false,
    });
    const options: LoginOptions = { uiLocales: 'ar', loginHint: 'alice@example.com' };
    await client.login(options);
    const url = new URL(location.href);
    expect(url.searchParams.get('ui_locales')).toBe('ar');
    expect(url.searchParams.get('login_hint')).toBe('alice@example.com');
  });
});
