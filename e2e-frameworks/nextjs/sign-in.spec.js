import { expect, test } from '@playwright/test';
import { clientId, email, issuer, password, redirectUri, username, userSessions } from './setup.js';

const protocol = `${issuer}/protocol/openid-connect`;

async function expectSignedOut(page) {
  await expect(page).toHaveURL('/');
  await expect(page.getByText("You're signed out. Sign in to view the protected dashboard.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
}

async function expectHostedLogin(page) {
  await expect(page).toHaveURL(url => url.origin + url.pathname === `${issuer}/login`);
  await expect(page.getByLabel('Username or email', { exact: true })).toBeVisible();
}

async function expectDashboard(page, subject) {
  await expect(page).toHaveURL('/dashboard');
  await expect(page.getByRole('heading', { name: 'Protected Dashboard' })).toBeVisible();
  for (const name of [username, email, subject]) {
    await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
  }
}

test('the quickstart signs in, loads its protected profile, restores the tab and ends SSO', async ({
  page, baseURL,
}) => {
  const subject = process.env.NEXTJS_TEST_USER_ID;
  const profileUrl = `${baseURL}/api/users/${subject}/profile`;
  const signIn = page.getByRole('button', { name: 'Sign In', exact: true });

  await page.goto('/');
  await expectSignedOut(page);
  expect((await page.request.get(profileUrl)).status()).toBe(401);

  await signIn.click();
  await expectHostedLogin(page);
  const field = name => page.locator(`#login-form input[name="${name}"]`);
  await expect(field('client_id')).toHaveValue(clientId);
  await expect(field('redirect_uri')).toHaveValue(redirectUri);
  await expect(field('response_type')).toHaveValue('code');
  await expect(field('code_challenge_method')).toHaveValue('S256');
  await expect(field('code_challenge')).toHaveValue(/^[\w-]{43}$/);
  await expect(field('nonce')).toHaveValue(/\S/);
  const state = await field('state').inputValue();
  expect(state).toBeTruthy();

  await page.getByLabel('Username or email', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  // The provider removes the code from the URL and immediately leaves /callback.
  const [callback, exchange] = await Promise.all([
    page.waitForRequest(request => {
      const url = new URL(request.url());
      return request.isNavigationRequest() && url.origin + url.pathname === redirectUri;
    }),
    page.waitForResponse(response =>
      response.url() === `${protocol}/token` && response.request().method() === 'POST'),
    signIn.click(),
  ]);
  const returned = new URL(callback.url()).searchParams;
  expect(returned.get('code')).toBeTruthy();
  expect(returned.get('state')).toBe(state);
  expect(exchange.status()).toBe(200);
  await expectDashboard(page, subject);

  // Exercise useAuth().getToken() and the quickstart's own JWKS-verifying route.
  const [profile] = await Promise.all([
    page.waitForResponse(profileUrl),
    page.getByRole('button', { name: 'Load my profile', exact: true }).click(),
  ]);
  expect(profile.status()).toBe(200);
  expect((await profile.request().headerValue('authorization'))?.startsWith('Bearer ')).toBe(true);
  expect(await profile.json()).toMatchObject({ profile: { id: subject, username, email } });
  await expect(page.getByRole('complementary', { name: 'Server authorization example' })
    .getByText(username, { exact: true })).toBeVisible();

  await page.reload();
  await expectDashboard(page, subject);
  expect(await userSessions(subject)).toEqual(expect.arrayContaining([
    expect.objectContaining({ userId: subject, type: 'oauth' }),
    expect.objectContaining({ userId: subject, type: 'sso' }),
  ]));

  const [revocation, logout] = await Promise.all([
    page.waitForResponse(response =>
      response.url() === `${protocol}/logout` && response.request().method() === 'POST'),
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().isNavigationRequest() && url.origin + url.pathname === `${protocol}/logout`;
    }),
    page.getByRole('button', { name: 'Sign Out', exact: true }).click(),
  ]);
  expect(revocation.status()).toBe(204);
  expect(logout.status()).toBe(302);
  expect(new URL(logout.url()).searchParams.get('post_logout_redirect_uri')).toBe(baseURL);
  await expectSignedOut(page);
  expect(await userSessions(subject)).toEqual([]);

  // ProtectedRoute renders an inline prompt here. Its button must reach the
  // hosted form again instead of silently signing in with a surviving session.
  await page.goto('/dashboard');
  await expect(page.getByText('You need to sign in to view this page.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Protected Dashboard' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Load my profile' })).toHaveCount(0);
  await signIn.click();
  await expectHostedLogin(page);
});
