import { test, expect, type Page, type TestInfo } from '@playwright/test';

// Requires a live backend on :3000 with DEMO_MODE=true (see login.spec.ts).
// Opens the client detail page (the largest page of the identity areas) in
// Arabic: checks its translated text, that left-to-right values stay
// left-to-right, and that the header mirrors; attaches screenshots of the
// client list and detail pages in right-to-left to the Playwright report.

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

test('shows the client list and client detail pages in Arabic, right-to-left', async ({
  page,
}, testInfo) => {
  const clientId = `rtl-e2e-${test.info().workerIndex}-${Date.now()}`;

  await page.goto('/console/login');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page).toHaveURL(/\/console\/?$/);

  // A client of our own, created in English.
  await page.goto('/console/realms/master/clients/new');
  await page.locator('#clientId').fill(clientId);
  await page.getByRole('button', { name: 'Create Client' }).click();
  await expect(
    page.getByRole('heading', { name: 'Client Created Successfully' }),
  ).toBeVisible();

  // Switch to Arabic.
  await page.getByLabel('Language').selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  // Client list.
  await page.goto('/console/realms/master/clients');
  await expect(
    page.getByRole('heading', { name: 'العملاء', level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'إنشاء عميل' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await shot(page, testInfo, 'clients-rtl');

  // Client detail.
  await page.locator('td', { hasText: new RegExp(`^${clientId}$`) }).click();
  const main = page.locator('#main-content');
  const title = page.getByRole('heading', { name: clientId, level: 1 });
  await expect(title).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'الإعدادات', level: 2 }),
  ).toBeVisible();
  await expect(page.getByLabel('معرّف العميل')).toHaveValue(clientId);
  // Code-like values stay left-to-right inside the right-to-left page.
  await expect(page.getByLabel('معرّف العميل')).toHaveAttribute('dir', 'ltr');
  await expect(title.locator('bdi')).toHaveAttribute('dir', 'ltr');
  const rolesLink = page.getByRole('link', { name: 'أدوار العميل' });
  await expect(rolesLink).toBeVisible();
  await expect(page.getByRole('button', { name: 'حذف العميل' })).toBeVisible();

  // No English left in the page's own text.
  for (const english of [
    'Settings',
    'Client ID',
    'Client roles',
    'Delete Client',
    'Save Changes',
  ]) {
    await expect(main.getByText(english, { exact: true })).toHaveCount(0);
  }

  // The header mirrors: the title sits on the right, the actions on the left.
  const titleBox = (await title.boundingBox())!;
  const rolesBox = (await rolesLink.boundingBox())!;
  expect(titleBox.x).toBeGreaterThan(rolesBox.x);

  await page.waitForLoadState('networkidle');
  await shot(page, testInfo, 'client-detail-rtl');
});
