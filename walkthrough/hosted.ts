import { expect, type Page } from '@playwright/test';
import { admin, html, password, suffix, type AuthRequest, type Client, type Theme } from './fixtures';

export const protocol = (realm: string) => `/realms/${realm}/protocol/openid-connect`;
const exact = { exact: true };

export function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}

export function link(page: Page, name: string) {
  return page.getByRole('link', { name, exact: true });
}

export function field(page: Page, name: string) {
  return page.getByLabel(name, exact);
}

export function identity(realm: string) {
  const username = `visitor-${suffix()}`;
  return { username, email: `${username}@${realm}.example.test` };
}

export async function createUser(page: Page, realm: string) {
  const user = identity(realm);
  await admin(page.request, 'POST', `/admin/realms/${realm}/users`, {
    ...user, firstName: 'Walkthrough', lastName: 'Visitor', password, emailVerified: true,
  });
  return user;
}

export async function themed(page: Page, theme: Theme, screen: string, area = 'login') {
  await expect(page.locator('.auth-container .auth-card'), `The visitor sees the themed card on ${screen}`).toBeVisible();
  const css = theme === 'midnight' ? 'midnight.css' : 'auth.css';
  await expect(page.locator(`link[rel="stylesheet"][href="/themes/${theme}/${area}/resources/css/${css}"]`),
    `The ${screen} document links the ${theme} stylesheet`).toHaveCount(1);
}

export async function begin(page: Page, flow: AuthRequest) {
  html(await page.goto(`${protocol(flow.realm)}/auth?${flow.params}`), 'sign-in');
  await signInRequest(page, flow);
}

export async function signInRequest(page: Page, flow: AuthRequest) {
  await expect(page, 'The visitor sees their realm’s sign-in page').toHaveURL(
    (url) => url.pathname === `/realms/${flow.realm}/login`,
  );
  for (const key of ['client_id', 'redirect_uri', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method', 'response_mode']) {
    await expect(page.locator(`#login-form input[name="${key}"]`),
      `The sign-in form still carries ${key} for the visitor’s application`).toHaveValue(flow.params.get(key)!);
  }
}

export async function enterPassword(page: Page, username: string, value = password) {
  await field(page, 'Username or email').fill(username);
  await field(page, 'Password').fill(value);
  await button(page, 'Sign In').click();
}

export async function callback(page: Page, flow: AuthRequest, mode = 'query') {
  await expect(page, 'The visitor lands on the application callback').toHaveURL(
    (url) => url.origin + url.pathname === flow.redirect,
  );
  const url = new URL(page.url());
  const [method, posted] = (await page.locator('body').innerText()).split('\n');
  expect(method, 'The application listener receives the response with the requested HTTP method')
    .toBe(mode === 'form_post' ? 'POST' : 'GET');
  if (mode !== 'query') {
    expect(url.searchParams.has('code'), 'The application callback URL’s query has no code in this response mode').toBe(false);
  }
  const returned = mode === 'form_post' ? new URLSearchParams(posted)
    : mode === 'fragment' ? new URLSearchParams(url.hash.slice(1)) : url.searchParams;
  expect(returned.get('state'), 'The application receives the same state it sent with the authorization request').toBe(flow.state);
  expect(returned.get('code'), 'The application receives an authorization code').toBeTruthy();
  return returned.get('code')!;
}

export async function mailLink(page: Page, recipient: string, path: string) {
  const inbox = await page.context().newPage();
  try {
    await inbox.goto(process.env.WALKTHROUGH_MAIL_URL ?? 'http://localhost:8025');
    let received: string | undefined;
    await expect.poll(async () => {
      const mail = await inbox.evaluate(async () =>
        (await fetch(location.href, { cache: 'no-store' })).json(),
      ) as { recipients: string[]; raw: string }[];
      for (const message of mail.filter((item) => item.recipients.includes(recipient))) {
        const separator = message.raw.indexOf('\r\n\r\n');
        const headers = message.raw.slice(0, separator);
        const body = message.raw.slice(separator + 4);
        const markup = /Content-Transfer-Encoding: base64/i.test(headers)
          ? Buffer.from(body, 'base64').toString()
          : body.replace(/=\r\n/g, '').replace(/=([\da-f]{2})/gi,
            (_, byte: string) => String.fromCharCode(Number.parseInt(byte, 16)));
        received = await inbox.evaluate(({ markup, path }) => {
          const doc = new DOMParser().parseFromString(markup, 'text/html');
          return Array.from(doc.querySelectorAll('a[href]')).find((a) => {
            const url = new URL((a as HTMLAnchorElement).href);
            return url.pathname === path && url.searchParams.has('token');
          })?.getAttribute('href') ?? undefined;
        }, { markup, path });
        if (received) break;
      }
      return Boolean(received);
    }, { timeout: 10_000, message: `The visitor receives an email containing the ${path} link` }).toBe(true);
    return received!;
  } finally {
    await inbox.close();
  }
}

export async function discovery(page: Page, realm: string) {
  const response = await page.goto(`/realms/${realm}/.well-known/openid-configuration`);
  expect(response?.status(), 'The application can read the published OpenID configuration').toBe(200);
  return await response!.json() as {
    token_endpoint: string;
    userinfo_endpoint: string;
    end_session_endpoint: string;
    revocation_endpoint: string;
  };
}

export async function browserFetch(page: Page, url: string, fields?: Record<string, string>, accessToken?: string) {
  return page.evaluate(async ({ url, fields, accessToken }) => {
    const response = await fetch(url, {
      method: fields ? 'POST' : 'GET',
      body: fields && new URLSearchParams(fields),
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
    });
    const body = await response.text();
    const isJson = response.headers.get('content-type')?.includes('json');
    return { status: response.status, body: body && isJson ? JSON.parse(body) : body };
  }, { url, fields, accessToken });
}

export function clientAuth(client: Client) {
  return {
    client_id: client.clientId,
    ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
  };
}

export async function exchange(page: Page, endpoint: string, client: Client, flow: AuthRequest, code: string) {
  const response = await browserFetch(page, endpoint, {
    ...clientAuth(client), grant_type: 'authorization_code', code,
    redirect_uri: flow.redirect, code_verifier: flow.verifier,
  });
  expect(response.status, 'The application can exchange the code for tokens').toBe(200);
  const tokens = response.body as { access_token: string; id_token: string; refresh_token: string };
  expect(tokens, 'The application receives access, ID and refresh tokens').toMatchObject({
    access_token: expect.any(String), id_token: expect.any(String), refresh_token: expect.any(String),
  });
  return tokens;
}
