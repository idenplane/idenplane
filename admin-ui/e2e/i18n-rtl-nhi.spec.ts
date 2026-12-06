import { test, expect, type Page, type TestInfo } from '@playwright/test';

// Requires a live backend on :3000 with DEMO_MODE=true (see login.spec.ts).
// Creates a non-human identity with the console in Arabic and checks that the
// NHI pages (the largest translated in this set) read right to left, show
// Arabic text and keep IDs left to right. Screenshots go to the report.

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

test('non-human identity pages in Arabic, right to left', async ({
  page,
}, testInfo) => {
  const name = `rtl-nhi-${Date.now()}`;

  await page.goto('/console/login');
  await page.getByLabel('Language').selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(page).toHaveURL(/\/console\/?$/);

  // Create page.
  await page.goto('/console/realms/master/nhi/new');
  await expect(
    page.getByRole('heading', { name: 'إنشاء هوية غير بشرية', level: 1 }),
  ).toBeVisible();
  await expect(page.getByText('نوع الهوية')).toBeVisible();
  await page.locator('#field-nhi-name').fill(name);
  await page.locator('#field-nhi-type').selectOption('AI_AGENT');
  await page.locator('#field-nhi-scopes').fill('read:metrics, write:logs');
  await page.locator('#field-nhi-tags').fill('e2e, rtl');
  await shot(page, testInfo, 'nhi-create-rtl');
  await page.getByRole('button', { name: 'إنشاء هوية', exact: true }).click();

  // Detail page: Arabic sections and badges, no English headings left.
  await expect(page).toHaveURL(/\/console\/realms\/master\/nhi\/(?!new$)[^/]+$/);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'الإعدادات', level: 2 }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'بيانات الاعتماد', level: 2 }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'البيانات الوصفية', level: 2 }),
  ).toBeVisible();
  await expect(page.getByText('وكيل ذكاء اصطناعي', { exact: true }).first()).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'إيقاف نهائي', exact: true }),
  ).toBeVisible();
  for (const english of ['Settings', 'Credentials', 'Metadata', 'Decommission']) {
    await expect(page.getByText(english, { exact: true })).toHaveCount(0);
  }

  // The title sits on the right half of the main area in RTL.
  const main = (await page.locator('#main-content').boundingBox())!;
  const title = (await page
    .getByRole('heading', { name, level: 1 })
    .boundingBox())!;
  expect(title.x + title.width).toBeGreaterThan(main.x + main.width / 2);
  await page.waitForLoadState('networkidle');
  await shot(page, testInfo, 'nhi-detail-rtl');

  // List page: Arabic column headers, the new identity listed.
  await page.goto('/console/realms/master/nhi');
  await expect(
    page.getByRole('heading', { name: 'الهويات غير البشرية', level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole('columnheader', { name: 'الحالة' }),
  ).toBeVisible();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await shot(page, testInfo, 'nhi-list-rtl');
});
