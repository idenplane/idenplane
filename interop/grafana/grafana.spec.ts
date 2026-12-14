import { expect, test, type Page } from '@playwright/test';
import { apps, user } from '../apps.mjs';
import { expectRefresh, expectSignedOut, initialLogin, loginTokensExpireBy, waitForExpiry, withSso } from '../flow';

const app = apps.grafana;

async function start(page: Page) {
  await page.goto(app.signedOut);
  await page.getByRole('link', { name: 'Sign in with Idenplane', exact: true }).click();
}

async function signedIn(page: Page) {
  await page.goto(`${app.origin}/profile/`);
  await expect(page.getByRole('textbox', { name: /^Email\b/ }), 'The signed-in visitor sees their Idenplane email in Grafana preferences')
    .toHaveValue(user.email);
}

async function orgAdmin(page: Page) {
  const response = await page.request.get(`${app.origin}/api/user/orgs`, { maxRedirects: 0 });
  expect(response.ok(), 'Grafana loads the visitor’s organization memberships').toBe(true);
  expect(await response.json(), 'Grafana gives the visitor the organization Admin role from interop-admins')
    .toContainEqual(expect.objectContaining({ role: 'Admin' }));
}

test('Grafana maps the organization role, refreshes and signs out through Idenplane', async ({ page, browser }) => {
  await test.step('Sign in after using Back and reloading Idenplane', () => initialLogin(page, app, start));
  await signedIn(page);
  await orgAdmin(page);
  await page.goto('about:blank');

  await test.step('Sign in with SSO and keep organization access after expiry', () =>
    withSso(browser, page, app, start, signedIn, async (secondPage, completedAt) => {
      // Keep this session idle so the post-expiry request triggers the grant.
      await secondPage.goto('about:blank');
      await waitForExpiry(loginTokensExpireBy(completedAt));
      const after = Date.now();
      await orgAdmin(secondPage);
      await expectRefresh(app, after);
    }));

  await test.step('Sign out through Grafana’s provider-specific redirect after expiry', async () => {
    // Grafana can omit the hint when its stored OAuth token is expired.
    await expectSignedOut(page, app, async () => { await page.goto(`${app.origin}/logout`); }, start);
  });
});
