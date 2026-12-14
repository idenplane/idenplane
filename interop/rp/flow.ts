import { expect, type Page } from '@playwright/test';
import { enterPassword } from '../../walkthrough/sign-in';
import { expectPasswordPage } from '../flow';

type App = { origin: string; callback: string };

export async function beginRelyingParty(page: Page, app: App) {
  await page.goto(app.origin);
  await page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await expectPasswordPage(page);
}

export async function signInToRelyingParty(page: Page, app: App, username: string, password: string) {
  await beginRelyingParty(page, app);
  await enterPassword(page, username, password);
  await expect(page, 'The visitor lands on the relying party’s authorization callback').toHaveURL((url) =>
    url.origin + url.pathname === app.callback);
  await expect(page.getByRole('heading', { name: 'Signed in', exact: true }),
    'The relying party exchanges the code and accepts the ID token').toBeVisible();
  return JSON.parse(await page.locator('#id-token-claims').innerText());
}
