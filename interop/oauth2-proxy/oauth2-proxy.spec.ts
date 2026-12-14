import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { enterPassword } from '../../walkthrough/sign-in';
import { adminApi, adminRealm, apps, groupName, user } from '../apps.mjs';
import { authorizationCallback, expectRefresh, expectSignedOut, initialLogin, loginTokensExpireBy, waitForExpiry, withSso, userId } from '../flow';

const app = apps['oauth2-proxy'];

async function start(page: Page) {
  await page.goto(app.origin);
  await page.getByRole('button', { name: 'Sign in with Idenplane', exact: true }).click();
}

async function signedIn(page: Page) {
  await expect(page.getByRole('heading', { name: 'Protected upstream' }),
    'The interop-admins member reaches the upstream protected by oauth2-proxy').toBeVisible();
  await expect(page.getByText(`X-Forwarded-Email: ${user.email}`, { exact: true }),
    'The upstream receives the visitor’s Idenplane email from oauth2-proxy').toBeVisible();
  await expect(page.getByText(`X-Forwarded-Preferred-Username: ${user.username}`, { exact: true }),
    'The upstream receives the visitor’s Idenplane username from oauth2-proxy').toBeVisible();

  const session = await page.request.get(`${app.origin}/oauth2/userinfo`, { maxRedirects: 0 });
  expect(session.ok(), 'The visitor can read the proxy session established by their sign-in').toBe(true);
  expect((await session.json()).groups, 'The proxy session contains the group required to reach the upstream')
    .toContain(groupName);
}

test('oauth2-proxy forwards identity, enforces group access, refreshes and signs out', async ({ page, browser }) => {
  await test.step('Sign in after using Back and reloading Idenplane', () => initialLogin(page, app, start));
  await signedIn(page);

  await test.step('Sign in with SSO and reach the protected upstream after expiry', () =>
    withSso(browser, page, app, start, signedIn, async (secondPage, completedAt) => {
      await waitForExpiry(loginTokensExpireBy(completedAt));
      const after = Date.now();
      await secondPage.reload();
      await signedIn(secondPage);
      await expectRefresh(app, after);
    }));

  await test.step('Follow the proxy sign-out redirect after the original session token expires', async () => {
    await expectSignedOut(page, app, async () => {
      await page.getByRole('link', { name: 'Sign out', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Signed out', exact: true }),
        'The visitor sees the upstream’s signed-out page').toBeVisible();
    }, start);
  });

  await test.step('Deny upstream access when the visitor no longer belongs to interop-admins', async () => {
    const admin = adminApi(resolve(__dirname, '../../.env'));
    const groupsPath = `${adminRealm}/users/${await userId()}/groups`;
    const groups = await admin.admin('GET', groupsPath, undefined) as { id: string; name: string }[];
    const group = groups.find(({ name }) => name === groupName);
    if (!group) throw new Error('The interop visitor is missing their original group membership');
    const membership = `${groupsPath}/${group.id}`;
    await admin.admin('DELETE', membership, undefined);
    try {
      // The previous step left a fresh password prompt for this same client.
      const [response] = await Promise.all([
        authorizationCallback(page, app),
        enterPassword(page, user.username, user.password),
      ]);
      expect(response.status(), 'The proxy rejects the visitor who lacks interop-admins').toBe(403);
      await expect(page.getByRole('heading', { name: 'Protected upstream' }),
        'The upstream is hidden from the visitor who lacks interop-admins').toHaveCount(0);
    } finally {
      await admin.admin('PUT', membership, undefined);
    }
  });
});
