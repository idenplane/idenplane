import { expect, test, type Page } from '@playwright/test';
import { apps, user } from '../apps.mjs';
import { initialLogin, loginTokensExpireBy, ssoLogin, waitForExpiry, withSso } from '../flow';

const app = apps.gitea;

async function start(page: Page) {
  await page.goto(app.signedOut);
  await page.getByRole('link', { name: /^sign in with idenplane$/i }).click();
}

async function signedIn(page: Page) {
  await page.goto(`${app.origin}/user/settings`);
  await expect(page.getByText(user.email, { exact: true }), 'The signed-in visitor sees their Idenplane email in Gitea settings')
    .toBeVisible();
}

test('Gitea signs in through Idenplane, reuses SSO and signs out locally', async ({ page, browser }) => {
  const completedAt = await test.step('Sign in after using Back and reloading Idenplane', () => initialLogin(page, app, start));
  await signedIn(page);
  await test.step('Sign in using only Idenplane cookies', () => withSso(browser, page, app, start, signedIn));

  // Gitea does not initiate OP logout or use the access token after sign-in.
  await test.step('Sign out of Gitea after expiry and sign back in with SSO', async () => {
    await waitForExpiry(loginTokensExpireBy(completedAt));
    await page.locator('[data-signed-in-username]').click();
    await page.getByRole('menuitem', { name: /^sign out$/i }).click();
    await expect(page.getByRole('link', { name: /^sign in$/i }), 'Gitea offers local sign-in after signing the visitor out')
      .toBeVisible();
    await ssoLogin(page, app, start, signedIn);
  });
});
