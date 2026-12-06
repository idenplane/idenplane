import { test, expect, type Page, type TestInfo } from '@playwright/test';

// Requires a live backend on :3000 with DEMO_MODE=true (see login.spec.ts).
// Switches the console to Arabic, checks the right-to-left layout and a few
// translated shell strings, and attaches screenshots of the dashboard and a
// list page in both directions to the Playwright report.

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

test('switches the console to Arabic, right-to-left, and back', async ({ page }, testInfo) => {
  await page.goto('/console/login');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');

  // Login page: the switch is there before signing in.
  await page.getByLabel('Language').selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.getByRole('heading', { name: 'إدارة Idenplane' })).toBeVisible();
  await expect(page.getByText('بيئة تجريبية')).toBeVisible();
  await shot(page, testInfo, 'login-rtl');

  // The choice survives a reload (localStorage).
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByLabel('كلمة المرور', { exact: true })).not.toHaveValue('');

  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(page).toHaveURL(/\/console\/?$/);

  // Dashboard and shell in Arabic.
  await expect(page.getByRole('heading', { name: 'لوحة المعلومات', level: 1 })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'التنقل الرئيسي' });
  await expect(nav.getByRole('link', { name: 'المجالات' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'تسجيل الخروج' })).toBeVisible();

  // The sidebar sits on the right in RTL.
  const sidebar = page.getByRole('complementary', { name: 'الشريط الجانبي' });
  const main = page.locator('#main-content');
  const sidebarBox = (await sidebar.boundingBox())!;
  const mainBox = (await main.boundingBox())!;
  expect(sidebarBox.x).toBeGreaterThan(mainBox.x);
  await shot(page, testInfo, 'dashboard-rtl');

  // A list page (its own text is translated separately; the layout mirrors).
  await nav.getByRole('link', { name: 'المجالات' }).click();
  await expect(page).toHaveURL(/\/console\/realms$/);
  await expect(page.getByRole('navigation', { name: 'مسار التنقل' })).toContainText('الرئيسية');
  await page.waitForLoadState('networkidle');
  await shot(page, testInfo, 'realms-rtl');

  // Back to English, without a reload.
  await page.getByLabel('اللغة').selectOption('en');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Realms' })).toBeVisible();
  await shot(page, testInfo, 'realms-ltr');

  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Dashboard' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  const sidebarLtr = (await page.getByRole('complementary', { name: 'Sidebar' }).boundingBox())!;
  expect(sidebarLtr.x).toBeLessThan((await main.boundingBox())!.x);
  await shot(page, testInfo, 'dashboard-ltr');
});
