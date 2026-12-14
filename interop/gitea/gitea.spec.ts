import { expect, test, type Page } from '@playwright/test';
import { apps, user } from '../apps.mjs';
import { expectSignedOut, initialLogin, loginTokensExpireBy, waitForExpiry, withSso } from '../flow';

const app = apps.gitea;

async function start(page: Page) {
  await page.goto(`${app.origin}/user/login`);
  await page.getByRole('link', { name: /^sign in with idenplane$/i }).click();
}

async function signedIn(page: Page) {
  await page.goto(`${app.origin}/user/settings`);
  await expect(page.getByText(user.email, { exact: true }), 'The signed-in visitor sees their Idenplane email in Gitea settings')
    .toBeVisible();
}

test('Gitea signs in through Idenplane, reuses SSO and signs out through Idenplane', async ({ page, browser }) => {
  const completedAt = await test.step('Sign in after using Back and reloading Idenplane', () => initialLogin(page, app, start));
  await signedIn(page);
  await test.step('Sign in using only Idenplane cookies', () => withSso(browser, page, app, start, signedIn));

  // Gitea 28 signs out at Idenplane too (client_id and its root URL, no ID token hint).
  await test.step('Sign out of Gitea after expiry and of Idenplane with it', async () => {
    await waitForExpiry(loginTokensExpireBy(completedAt));
    await expectSignedOut(page, app, async () => {
      await page.locator('[data-signed-in-username]').click();
      await page.getByRole('menuitem', { name: /^sign out$/i }).click();
    }, start);
  });
});
