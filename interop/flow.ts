import { resolve } from 'node:path';
import { expect, test, type Browser, type Page, type Response } from '@playwright/test';
import { enterPassword } from '../walkthrough/sign-in';
import { decodeJwt } from '../scripts/ci/lib/idenplane.mjs';
import { adminApi, adminRealm, discover, idenplaneOrigin, oidcApps, realm, tokenLifetime, user } from './apps.mjs';

type App = typeof oidcApps[keyof typeof oidcApps];
type BrowserStep = (page: Page) => Promise<void>;
const hostedLogin = `${idenplaneOrigin}/realms/${realm}/login`;
const ssoCookie = 'IDENPLANE_SESSION';

function atEndpoint(url: string, endpoint: string) {
  const target = new URL(url);
  return target.origin + target.pathname === endpoint;
}

export function authorizationCallback(page: Page, app: App) {
  return page.waitForResponse((response) => response.request().isNavigationRequest() &&
    atEndpoint(response.url(), app.callback) && new URL(response.url()).searchParams.has('code'));
}

export async function expectPasswordPage(page: Page) {
  await expect(page, 'The visitor reaches the Idenplane sign-in page').toHaveURL((url) =>
    atEndpoint(url.href, hostedLogin));
  await expect(page.getByLabel('Password', { exact: true }), 'Idenplane asks the visitor for their password').toBeVisible();
}

export async function initialLogin(page: Page, app: App, start: BrowserStep) {
  await start(page);
  await expectPasswordPage(page);
  const state = page.locator('#login-form input[name="state"]');
  const originalState = await state.inputValue();
  expect(Boolean(originalState), 'The sign-in page carries the application’s login request').toBe(true);

  await page.goBack();
  await expect(page, 'Back returns the visitor to the application’s sign-in screen').toHaveURL((url) =>
    url.origin === app.origin);
  await page.goForward();
  await expectPasswordPage(page);
  await page.reload();
  await expectPasswordPage(page);
  await expect(state, 'Reload keeps the application’s original login request').toHaveValue(originalState);

  const [returned] = await Promise.all([authorizationCallback(page, app), enterPassword(page, user.username, user.password)]);
  expect(new URL(returned.url()).searchParams.get('state'), 'The application gets back the state it sent before the reload')
    .toBe(originalState);
  expect(returned.status(), 'The application accepts the sign-in callback and returns the visitor to the app').toBeLessThan(400);
  return Date.now();
}

export async function ssoLogin(page: Page, app: App, start: BrowserStep, signedIn: BrowserStep) {
  const prompts: string[] = [];
  const observe = (response: Response) => {
    if (response.request().isNavigationRequest() && atEndpoint(response.url(), hostedLogin) && response.status() === 200) {
      prompts.push(new URL(response.url()).pathname);
    }
  };
  page.on('response', observe);
  try {
    const [returned] = await Promise.all([authorizationCallback(page, app), start(page)]);
    const completedAt = Date.now();
    expect(returned.status(), 'The second application sign-in accepts the callback').toBeLessThan(400);
    await signedIn(page);
    expect(prompts, 'The visitor signs in again without seeing the Idenplane password form').toEqual([]);
    return completedAt;
  } finally {
    page.off('response', observe);
  }
}

export async function withSso(
  browser: Browser,
  original: Page,
  app: App,
  start: BrowserStep,
  signedIn: BrowserStep,
  useSession?: (page: Page, completedAt: number) => Promise<void>,
) {
  const cookies = await original.context().cookies(hostedLogin);
  expect(cookies.some(({ name }) => name === ssoCookie), 'Idenplane has remembered the visitor’s sign-in').toBe(true);
  const context = await browser.newContext({ locale: 'en-US' });
  const page = await context.newPage();
  try {
    await context.addCookies(cookies);
    expect(await context.cookies(app.origin), 'The visitor starts the second sign-in with no existing application session').toEqual([]);
    const completedAt = await ssoLogin(page, app, start, signedIn);
    await useSession?.(page, completedAt);
  } catch (error) {
    await page.screenshot({ path: test.info().outputPath('second-session.png'), timeout: 3_000 }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

export function loginTokensExpireBy(callbackCompletedAt: number) {
  // The app redeems the code before responding to the callback. For apps that
  // keep the JWTs server-side this is an upper bound on both initial expiries.
  return callbackCompletedAt + tokenLifetime * 1_000;
}

export async function waitForExpiry(expiresAt: number) {
  await expect.poll(() => Date.now(), {
    timeout: Math.max(0, expiresAt - Date.now()) + 5_000,
    intervals: [250, 500, 1_000],
    message: 'The visitor is still in the app when the original tokens expire',
  }).toBeGreaterThan(expiresAt);
}

interface LoginEvent {
  type: string;
  clientId: string;
  sessionId: string;
}

async function events(query: Record<string, string>): Promise<LoginEvent[]> {
  return adminApi(resolve(__dirname, '../.env')).admin('GET', `${adminRealm}/events?${new URLSearchParams(query)}`, undefined);
}

export async function expectRefresh(app: App, after: number) {
  // The successful refresh_token grant registers TOKEN_REFRESH in the login events API.
  await expect.poll(() => events({
    type: 'TOKEN_REFRESH',
    clientId: app.name,
    dateFrom: new Date(after).toISOString(),
  }), {
    timeout: 12_000,
    message: `The visitor’s ${app.name} session continues through a successful refresh at Idenplane`,
  }).toContainEqual(expect.objectContaining({ type: 'TOKEN_REFRESH', clientId: app.name }));
}

export async function expectSignedOut(
  page: Page,
  app: App,
  signOut: BrowserStep,
  start: BrowserStep,
  requireExpiredHint = false,
) {
  const { end_session_endpoint: endpoint } = await discover();
  const [response] = await Promise.all([
    page.waitForResponse((candidate) => candidate.request().isNavigationRequest() && atEndpoint(candidate.url(), endpoint)),
    signOut(page),
  ]);
  const url = new URL(response.url());
  expect(url.searchParams.get('post_logout_redirect_uri'), 'The app asks Idenplane to return the visitor to its signed-out page')
    .toBe(app.signedOut);
  const redirect = response.headers()['location'];
  expect(redirect && new URL(redirect, url).href,
    'Idenplane sends the visitor to the application’s registered signed-out page').toBe(app.signedOut);
  await expect(page, 'The visitor lands on the application’s signed-out page').toHaveURL(app.signedOut);

  if (requireExpiredHint) {
    const hint = url.searchParams.get('id_token_hint');
    expect(Boolean(hint), 'The application sends its original sign-in token when the visitor signs out').toBe(true);
    const { exp, iat, sid } = decodeJwt(hint!).payload as { exp: number; iat: number; sid: string };
    expect(exp - iat, 'Idenplane issued the visitor an ID token with the realm’s 60-second lifetime').toBe(tokenLifetime);
    expect(exp * 1_000, 'The visitor signed out after their original ID token expired').toBeLessThanOrEqual(Date.now());
    await expect.poll(() => events({ type: 'LOGOUT' }), {
      message: 'Idenplane ends the application session identified by the expired sign-in token',
      timeout: 12_000,
    }).toContainEqual(expect.objectContaining({ type: 'LOGOUT', sessionId: sid }));
  }

  const cookies = await page.context().cookies(hostedLogin);
  expect(cookies.some(({ name }) => name === ssoCookie), 'Idenplane clears the visitor’s single sign-on cookie').toBe(false);
  await start(page);
  await expectPasswordPage(page);
}

export async function userId(): Promise<string> {
  const params = new URLSearchParams({ username: user.username });
  const { users } = await adminApi(resolve(__dirname, '../.env')).admin('GET', `${adminRealm}/users?${params}`, undefined) as {
    users: { id: string; username: string }[];
  };
  const visitor = users.find(({ username }) => username === user.username);
  if (!visitor) throw new Error('The interop visitor is missing from Idenplane');
  return visitor.id;
}
