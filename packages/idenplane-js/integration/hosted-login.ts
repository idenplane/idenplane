import { expect, vi } from 'vitest';
import { handleSilentCallback } from '../src/index.js';

/** A new tab can start with a copy of another tab's sessionStorage. */
export function openTab(href: string, snapshot?: Map<string, string>) {
  const values = new Map(snapshot);
  const sessionStorage = {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      values.set(key, value);
    },
    removeItem(key: string) {
      values.delete(key);
    },
    clear: () => values.clear(),
  };
  const location = new URL(href);
  const history = {
    replaceState(_state: unknown, _title: string, url: string) {
      location.href = new URL(url, location.href).href;
    },
  };
  vi.stubGlobal('sessionStorage', sessionStorage);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { sessionStorage, location, history }));
  return values;
}

// Read quoted attributes from the hosted Handlebars template in any order.
function attributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const [, name, , value] of tag.matchAll(/([\w-]+)\s*=\s*(["'])(.*?)\2/gs)) {
    attrs[name] = value
      .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }
  return attrs;
}

function redirect(response: Response, expected: string): URL {
  expect(response.status, new URL(response.url).pathname).toBe(302);
  const location = response.headers.get('location');
  if (!location) throw new Error('Redirect without a Location header');
  const target = new URL(location, response.url);
  expect(target.searchParams.get('error')).toBeNull();
  expect(target.origin + target.pathname).toBe(expected);
  return target;
}

/** Carry the realm's cookies across hosted pages, including Secure cookies on localhost. */
export class HostedLogin {
  private readonly cookies = new Map<string, string>();
  private readonly issuer: string;

  constructor(issuer: string) {
    this.issuer = issuer;
  }

  private async request(url: URL, body?: URLSearchParams) {
    // Never forward cookies or credentials to an application redirect.
    expect(url.href.startsWith(this.issuer + '/')).toBe(true);
    const cookie = [...this.cookies].map(([name, value]) => name + '=' + value).join('; ');
    const response = await fetch(url, {
      redirect: 'manual',
      method: body ? 'POST' : 'GET',
      headers: cookie ? { cookie } : {},
      body,
    });
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(';', 1);
      const index = pair.indexOf('=');
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    if (response.status === 302) await response.body?.cancel();
    return response;
  }

  async signIn(authorize: URL, username: string, password: string): Promise<URL> {
    const login = this.issuer + '/login';
    const start = await this.request(authorize);
    const page = await this.request(redirect(start, login));
    expect(page.status).toBe(200);
    const html = await page.text();
    const form = html.match(/<form\b([^>]*\bid=["']login-form["'][^>]*)>([\s\S]*?)<\/form>/i);
    if (!form) throw new Error('Hosted login page is missing #login-form');
    const { action, method } = attributes(form[1]);
    expect(method.toUpperCase()).toBe('POST');
    const submit = new URL(action, page.url);
    expect(submit.href).toBe(login);
    const fields = new URLSearchParams();
    for (const [tag] of form[2].matchAll(/<input\b[^>]*>/gi)) {
      const { name, type, value } = attributes(tag);
      if (type === 'hidden' && name) fields.append(name, value ?? '');
      if (name === 'username') fields.set(name, username);
      if (name === 'password') fields.set(name, password);
    }
    expect(fields.has('username')).toBe(true);
    expect(fields.has('password')).toBe(true);
    for (const [name, value] of authorize.searchParams) {
      expect(fields.getAll(name), 'hidden ' + name).toEqual([value]);
    }
    const realm = this.issuer.split('/').at(-1);
    expect(fields.get('_csrf')).toBeTruthy();
    expect(fields.get('_csrf')).toBe(this.cookies.get('XSRF-TOKEN-' + realm));
    return this.callback(await this.request(submit, fields), authorize);
  }

  private callback(response: Response, authorize: URL) {
    const callback = redirect(response, authorize.searchParams.get('redirect_uri')!);
    expect(callback.searchParams.getAll('state')).toEqual([authorize.searchParams.get('state')]);
    expect(callback.searchParams.get('code')).toBeTruthy();
    return callback;
  }

  /** Let the SDK set iframe.src, then deliver the real SSO redirect from the callback page. */
  async loadSilentFrame(frame: { src: string }, replaceNonce: boolean) {
    await vi.waitFor(() => expect(frame.src).toBeTruthy());
    const url = new URL(frame.src);
    expect(url.searchParams.get('prompt')).toBe('none');
    const nonce = url.searchParams.get('nonce');
    expect(nonce).toBeTruthy();
    if (replaceNonce) url.searchParams.set('nonce', 'substituted-nonce');
    const callback = this.callback(await this.request(url), url);

    const parent = window;
    const postMessage = vi.fn();
    vi.stubGlobal('window', { location: callback, parent: { postMessage } });
    try {
      handleSilentCallback();
    } finally {
      vi.stubGlobal('window', parent);
    }
    const [[data, targetOrigin]] = postMessage.mock.calls;
    expect(targetOrigin).toBe(parent.location.origin);
    parent.dispatchEvent(new MessageEvent('message', { origin: callback.origin, data }));
    return nonce;
  }

  async signOut(url: URL, returnUri: string) {
    expect(this.cookies.has('IDENPLANE_SESSION')).toBe(true);
    const target = redirect(await this.request(url), returnUri);
    expect(target.href).toBe(returnUri);
    expect(this.cookies.has('IDENPLANE_SESSION')).toBe(false);
  }
}
