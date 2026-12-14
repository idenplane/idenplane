import { expect, test, type Page } from '@playwright/test';
import { apps, user } from '../apps.mjs';
import { expectRefresh, expectSignedOut, initialLogin, loginTokensExpireBy, waitForExpiry, withSso } from '../flow';

const app = apps.nextcloud;
const displayName = `${user.firstName} ${user.lastName}`;
const userMenu = (page: Page) => page.getByRole('button', { name: 'Settings menu', exact: true });

async function start(page: Page) {
  await page.goto(app.signedOut);
  await page.getByRole('link', { name: 'Login with Idenplane', exact: true }).click();
}

async function signedIn(page: Page) {
  await page.goto(`${app.origin}/index.php/settings/user`);
  await expect(userMenu(page), 'The signed-in visitor can open their personal menu in Nextcloud').toBeVisible();
  await expect(page.locator('head'), 'Nextcloud renders the signed-in visitor’s Idenplane display name')
    .toHaveAttribute('data-user-displayname', displayName);
  // Read the personal data that Nextcloud provides to its signed-in UI.
  const response = await page.request.get(`${app.origin}/ocs/v2.php/cloud/user?format=json`, {
    maxRedirects: 0,
    headers: { 'OCS-APIRequest': 'true' },
  });
  expect(response.ok(), 'Nextcloud loads the signed-in visitor’s profile').toBe(true);
  expect((await response.json()).ocs.data.email, 'Nextcloud shows the visitor’s Idenplane email in their profile')
    .toBe(user.email);
}

test('Nextcloud provisions the profile, refreshes and sends an expired logout hint', async ({ page, browser }) => {
  const completedAt = await test.step('Sign in after using Back and reloading Idenplane', () => initialLogin(page, app, start));
  await signedIn(page);
  await page.goto('about:blank');
  await test.step('Sign in using only Idenplane cookies', () => withSso(browser, page, app, start, signedIn));

  await test.step('Keep Nextcloud profile access after the login token expires', async () => {
    // user_oidc compares whole Unix seconds and refreshes on the next request.
    await waitForExpiry(loginTokensExpireBy(completedAt) + 1_000);
    const after = Date.now();
    await signedIn(page);
    await expectRefresh(app, after);
  });

  await test.step('Send the original expired ID token when signing out', async () => {
    await expectSignedOut(page, app, async () => {
      await userMenu(page).click();
      // The entry is <a id="logout" aria-label="">, which leaves it without an accessible name.
      await page.locator('#logout').click();
    }, start, true);
  });
});
