import type { Page } from '@playwright/test';

export const password = 'Walkthrough-dummy-42!';

export async function enterPassword(page: Page, username: string, value = password) {
  await page.getByLabel('Username or email', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(value);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
}
