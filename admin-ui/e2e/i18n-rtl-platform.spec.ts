import { test, expect, type Page, type TestInfo } from '@playwright/test';

// Requires a live backend on :3000 with DEMO_MODE=true (see login.spec.ts).
// Opens the platform pages translated in 0.30.0 (SCIM, upgrade, system status,
// login and admin events) in Arabic, checks the right-to-left layout and a few
// translated strings, and attaches screenshots to the Playwright report.

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

/** Nothing sticks out sideways: a mirrored layout that broke shows as a horizontal scrollbar. */
async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

test('SCIM, upgrade, system status and events in Arabic, right-to-left', async ({ page }, testInfo) => {
  await page.goto('/console/login');
  await page.getByLabel('Language').selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByLabel('كلمة المرور', { exact: true })).not.toHaveValue('');
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'لوحة المعلومات', level: 1 })).toBeVisible();

  // SCIM, the largest of these pages that every realm has.
  await page.goto('/console/realms/master/scim');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'إعدادات SCIM', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'الرموز', level: 2 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'تعيينات الخصائص', level: 2 })).toBeVisible();
  await expect(page.getByLabel('التزويد عبر SCIM')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expectNoHorizontalOverflow(page);
  // The page title sits on the right in RTL.
  const title = (await page.getByRole('heading', { name: 'إعدادات SCIM', level: 1 }).boundingBox())!;
  const main = (await page.locator('#main-content').boundingBox())!;
  expect(title.x + title.width).toBeGreaterThan(main.x + main.width / 2);
  await shot(page, testInfo, 'scim-rtl');

  // Upgrade: status, start (wizard) and migration history.
  await page.goto('/console/upgrade');
  await expect(page.getByRole('heading', { name: 'حالة الترقية', level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expectNoHorizontalOverflow(page);
  await shot(page, testInfo, 'upgrade-status-rtl');

  await page.goto('/console/upgrade/new');
  await expect(page.getByRole('heading', { name: 'بدء ترقية', level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expectNoHorizontalOverflow(page);
  await shot(page, testInfo, 'upgrade-start-rtl');

  await page.goto('/console/upgrade/history');
  await expect(page.getByRole('heading', { name: 'سجل الترحيل', level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await shot(page, testInfo, 'upgrade-history-rtl');

  // System status.
  await page.goto('/console/system-status');
  await expect(page.getByRole('heading', { name: 'حالة النظام', level: 1 })).toBeVisible();
  await expect(page.getByText('كل الأنظمة تعمل')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await shot(page, testInfo, 'system-status-rtl');

  // Login and admin events.
  await page.goto('/console/realms/master/events');
  await expect(page.getByRole('heading', { name: 'أحداث تسجيل الدخول', level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expectNoHorizontalOverflow(page);
  await shot(page, testInfo, 'login-events-rtl');

  await page.goto('/console/realms/master/admin-events');
  await expect(page.getByRole('heading', { name: 'أحداث الإدارة', level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await shot(page, testInfo, 'admin-events-rtl');
});
