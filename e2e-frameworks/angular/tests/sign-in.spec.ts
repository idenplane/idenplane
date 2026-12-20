import { expect, test, type Page } from '@playwright/test';
import { appOrigin, client, sessionTypes, testUser } from './setup';

function responseFor(page: Page, method: 'GET' | 'POST', url: string) {
  // Ignore the CORS preflight, which has the same URL as the UserInfo GET.
  return page.waitForResponse(response =>
    response.url() === url && response.request().method() === method,
  );
}

async function expectSignedOut(page: Page) {
  await expect(page.getByText('Signed out', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
  await expect(page.getByTestId('email')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toHaveCount(0);
}

test('authGuard sends a signed-out dashboard visit to sign-in', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page).toHaveURL(url =>
    url.origin === appOrigin && url.pathname === '/login' && url.searchParams.get('next') === '/dashboard',
  );
  await expectSignedOut(page);
});

test('hosted sign-in, origin-scoped bearer token, reload and server logout', async ({ page }) => {
  const user = testUser();
  const issuer = `${client.url}/realms/${user.realm}`;
  const protocol = `${issuer}/protocol/openid-connect`;
  const signIn = page.getByRole('button', { name: 'Sign In', exact: true });
  const email = page.getByTestId('email');
  const subject = page.getByTestId('subject');

  await page.goto('/');
  await expectSignedOut(page);
  await signIn.click();
  await expect(page).toHaveURL(url => url.origin + url.pathname === `${issuer}/login`);
  const form = page.locator('#login-form');
  await expect(form.locator('input[name="client_id"]')).toHaveValue(client.clientId);
  await expect(form.locator('input[name="redirect_uri"]')).toHaveValue(client.redirectUri);
  await expect(form.locator('input[name="response_type"]')).toHaveValue('code');
  await expect(form.locator('input[name="state"]')).toHaveValue(/\S/);
  await expect(form.locator('input[name="code_challenge_method"]')).toHaveValue('S256');
  await expect(form.locator('input[name="code_challenge"]')).toHaveValue(/^[\w-]{43}$/);
  await expect(form.locator('input[name="nonce"]')).toHaveValue(/\S/);

  await page.getByLabel('Username or email', { exact: true }).fill(user.username);
  await page.getByLabel('Password', { exact: true }).fill(user.password);
  const [exchange] = await Promise.all([
    responseFor(page, 'POST', `${protocol}/token`),
    signIn.click(),
  ]);
  expect(exchange.status()).toBe(200);
  const { access_token: accessToken } = await exchange.json();
  const issuedToken = typeof accessToken === 'string' && accessToken.length > 0;
  expect(issuedToken, 'The server issued an access token').toBe(true);
  await expect(page).toHaveURL(url =>
    url.origin + url.pathname === client.redirectUri &&
    !url.searchParams.has('code') && !url.searchParams.has('state'),
  );
  await expect(email).toBeVisible();
  await expect(email).toHaveText(user.email);

  const [profile, asset] = await Promise.all([
    responseFor(page, 'GET', `${protocol}/userinfo`),
    responseFor(page, 'GET', `${appOrigin}/assets/x.json`),
    page.getByRole('link', { name: 'Dashboard' }).click(),
  ]);
  await expect(page).toHaveURL('/dashboard');
  // Compare booleans so a failing assertion never prints a live bearer token.
  const authorization = await profile.request().headerValue('authorization');
  expect(authorization === `Bearer ${accessToken}`, 'UserInfo received the SDK access token').toBe(true);
  const assetAuthorization = await asset.request().headerValue('authorization');
  expect(assetAuthorization === null, 'The app asset received no Authorization header').toBe(true);
  expect(profile.status()).toBe(200);
  expect((await profile.json()).sub).toBe(user.id);
  expect(asset.status()).toBe(200);
  await expect(subject).toHaveText(user.id);
  await expect(page.getByText('Public asset loaded')).toBeVisible();

  await page.reload();
  await expect(email).toHaveText(user.email);
  await expect(subject).toHaveText(user.id);
  await expect(page).toHaveURL('/dashboard');
  expect(await sessionTypes(user)).toEqual(expect.arrayContaining(['oauth', 'sso']));

  const [logout] = await Promise.all([
    responseFor(page, 'POST', `${protocol}/logout`),
    page.getByRole('button', { name: 'Sign Out', exact: true }).click(),
  ]);
  expect(logout.status()).toBe(204);
  await expect(page).toHaveURL(client.postLogoutRedirectUri);
  await expectSignedOut(page);
  expect(await sessionTypes(user)).toEqual([]);
});
