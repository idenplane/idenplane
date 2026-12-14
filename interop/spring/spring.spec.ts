import { expect, test, type Page } from '@playwright/test';
import { apps, groupName, user } from '../apps.mjs';
import { expectRefresh, expectSignedOut, initialLogin, waitForExpiry, withSso, userId } from '../flow';

const app = apps.spring;

async function start(page: Page) {
  await page.goto(`${app.origin}/login`);
  await page.getByRole('link', { name: 'Idenplane', exact: true }).click();
}

async function token(page: Page, subject: string) {
  const response = await page.request.get(`${app.origin}/token`, { maxRedirects: 0 });
  expect(response.ok(), 'The visitor can open Spring’s page backed by Idenplane UserInfo').toBe(true);
  const result = await response.json() as { expiresAt: number; userinfo: unknown };
  expect(result.userinfo, 'Idenplane UserInfo returns the same signed-in visitor and group').toMatchObject({
    sub: subject, email: user.email, groups: [groupName],
  });
  return result.expiresAt * 1_000;
}

test('Spring Security reads OIDC claims and UserInfo, refreshes and sends an expired logout hint', async ({ page, browser }) => {
  const subject = await userId();
  const signedIn = async (current: Page) => {
    await expect(current.getByRole('heading', { name: 'Spring OIDC session' }),
      'Spring shows its signed-in page to the visitor').toBeVisible();
    await expect(current.getByText(subject, { exact: true }), 'Spring shows the visitor’s Idenplane subject').toBeVisible();
    await expect(current.getByText(user.email, { exact: true }), 'Spring shows the visitor’s Idenplane email').toBeVisible();
    await expect(current.getByText(groupName, { exact: true }), 'Spring shows the visitor’s interop-admins group').toBeVisible();
  };

  await test.step('Sign in after using Back and reloading Idenplane', () => initialLogin(page, app, start));
  await signedIn(page);
  const initialExpiry = await token(page, subject);
  await test.step('Sign in using only Idenplane cookies', () => withSso(browser, page, app, start, signedIn));

  await test.step('Call Idenplane UserInfo through Spring after the access token expires', async () => {
    await waitForExpiry(initialExpiry);
    const after = Date.now();
    expect(await token(page, subject), 'Spring keeps UserInfo working with an access token that expires later')
      .toBeGreaterThan(initialExpiry);
    await expectRefresh(app, after);
  });

  await test.step('Send the original expired ID token when signing out', async () => {
    await expectSignedOut(page, app, async () => {
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Signed out', exact: true }),
        'The visitor sees Spring’s signed-out page').toBeVisible();
    }, start, true);
  });
});
