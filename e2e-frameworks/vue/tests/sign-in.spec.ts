import { expect, test, type Page } from '@playwright/test';
import { appOrigin, clientId, postLogoutRedirectUri, redirectUri } from '../src/registration';
import { issuer, sessionTypes } from './setup';

const protocol = `${issuer}/protocol/openid-connect`;

async function expectSignedOut(page: Page) {
  await expect(page.getByText('Signed out', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
}

test('the guard sends a signed-out visitor to login with the requested path', async ({ page }) => {
  const destination = '/dashboard?tab=profile';
  await page.goto(destination);
  await expect(page).toHaveURL(
    (url) =>
      url.origin === appOrigin &&
      url.pathname === '/login' &&
      url.searchParams.get('next') === destination,
  );
  await expectSignedOut(page);
});

test('hosted PKCE sign-in, UserInfo, reload and server logout', async ({ page }) => {
  const { id, username, password } = JSON.parse(process.env.VUE_TEST_USER!);
  await page.goto('/');
  await expectSignedOut(page);

  const [authorization] = await Promise.all([
    page.waitForRequest((request) => request.url().startsWith(`${protocol}/auth?`)),
    page.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ]);
  const params = new URL(authorization.url()).searchParams;
  expect(params.get('client_id')).toBe(clientId);
  expect(params.get('redirect_uri')).toBe(redirectUri);
  expect(params.get('response_type')).toBe('code');
  expect(params.get('code_challenge_method')).toBe('S256');
  expect(params.get('code_challenge')).toMatch(/^[\w-]{43}$/);
  expect(params.get('nonce')).toBeTruthy();
  expect(params.get('state')).toBeTruthy();

  await expect(page).toHaveURL((url) => url.origin + url.pathname === `${issuer}/login`);
  await page.getByLabel('Username or email', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  // Observe the navigation before the plugin removes the code from the address bar.
  const [callback, exchange] = await Promise.all([
    page.waitForRequest(
      (request) => request.isNavigationRequest() && request.url().startsWith(`${redirectUri}?`),
    ),
    page.waitForResponse((r) => r.url() === `${protocol}/token` && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Sign In', exact: true }).click(),
  ]);
  const returned = new URL(callback.url()).searchParams;
  expect(returned.get('code')).toBeTruthy();
  expect(returned.get('state')).toBe(params.get('state'));
  expect(exchange.status()).toBe(200);

  const greeting = page.getByRole('heading', { name: `Hello, ${username}`, exact: true });
  await expect(page).toHaveURL('/dashboard');
  await expect(greeting).toBeVisible();

  const [userInfo] = await Promise.all([
    page.waitForResponse((r) => r.url() === `${protocol}/userinfo` && r.request().method() === 'GET'),
    page.getByRole('button', { name: 'Load profile' }).click(),
  ]);
  expect(userInfo.status()).toBe(200);
  const { access_token } = await exchange.json();
  const authorizationHeader = await userInfo.request().headerValue('authorization');
  // Keep both credentials out of assertion diffs.
  expect(
    typeof access_token === 'string' && access_token.length > 0 &&
      authorizationHeader === `Bearer ${access_token}`,
    'The SDK sends the access token from the code exchange to UserInfo',
  ).toBe(true);
  expect((await userInfo.json()).sub).toBe(id);
  await expect(page.locator('output')).toHaveText(id);

  await page.reload();
  await expect(page).toHaveURL('/dashboard');
  await expect(greeting).toBeVisible();
  expect(await sessionTypes(id)).toEqual(['oauth', 'sso']);

  const [logout, browserLogout] = await Promise.all([
    page.waitForResponse((r) => r.url() === `${protocol}/logout` && r.request().method() === 'POST'),
    page.waitForRequest(
      (request) => request.isNavigationRequest() && request.url().startsWith(`${protocol}/logout?`),
    ),
    page.getByRole('button', { name: 'Sign out' }).click(),
  ]);
  expect(logout.status()).toBe(204);
  const logoutParams = new URL(browserLogout.url()).searchParams;
  expect(logoutParams.get('post_logout_redirect_uri')).toBe(postLogoutRedirectUri);
  expect(logoutParams.get('id_token_hint')).toBeTruthy();
  await expect(page).toHaveURL(postLogoutRedirectUri);
  await expectSignedOut(page);
  await expect.poll(() => sessionTypes(id)).toEqual([]);
});
