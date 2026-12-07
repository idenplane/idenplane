import { test, expect, type Page, type TestInfo } from '@playwright/test';

// Requires a live backend on :3000 with DEMO_MODE=true (see login.spec.ts).
// Opens the webhook form in Arabic: the event types stay as the server names
// them, and their descriptions (from the server's list, translated by the
// console) are in Arabic. Attaches a screenshot to the Playwright report.

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

test('webhook event types in Arabic, right-to-left', async ({ page }, testInfo) => {
  await page.goto('/console/login');
  await page.getByLabel('Language').selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByLabel('كلمة المرور', { exact: true })).not.toHaveValue('');
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'لوحة المعلومات', level: 1 })).toBeVisible();

  await page.goto('/console/realms/master/webhooks/new');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'إضافة Webhook', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'تغييرات الإدارة', level: 3 })).toBeVisible();

  // Every type the server lists is described in Arabic, none in English.
  const labels = page.locator('label[title]');
  await expect(labels.first()).toBeVisible();
  const titles = await labels.evaluateAll((els) => els.map((el) => el.getAttribute('title') ?? ''));
  expect(titles.length).toBeGreaterThan(40);
  for (const title of titles) expect(title).toMatch(/[؀-ۿ]/);

  const userCreated = page.getByRole('checkbox', { name: 'user.created', exact: true });
  await expect(userCreated).toBeVisible();
  await expect(page.locator('label', { has: userCreated })).toHaveAttribute('title', 'أنشأ مسؤول (أو SCIM) مستخدمًا');
  await expect(page.locator('label', { has: userCreated })).toContainText('user.created');

  await page.waitForLoadState('networkidle');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await shot(page, testInfo, 'webhook-create-rtl');
});
