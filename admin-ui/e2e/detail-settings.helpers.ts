import type { Locator, Page, expect as playwrightExpect } from '@playwright/test';

type Expect = typeof playwrightExpect;

export const detailFields = {
  scopeName: '#name',
  scopeDescription: '#description',
  userFirstName: '#field-user-firstName',
  userEmail: '#field-user-email',
  groupParent: '#field-group-parentId',
  clientLogoutUri: '#field-client-backchannelLogoutUri',
  orgDisplayName: '#field-org-displayName',
  orgDescription: '#field-org-description',
  orgLogo: '#field-org-logoUrl',
  orgColor: '#field-org-primaryColor',
};

export function saveChanges(page: Page) {
  return page.getByRole('button', { name: 'Save Changes', exact: true });
}

export async function saveDetail(page: Page, expect: Expect, path: string, button: Locator, method: 'PUT' | 'PATCH' = 'PUT') {
  const [response] = await Promise.all([
    page.waitForResponse((result) =>
      new URL(result.url()).pathname === path && result.request().method() === method),
    button.click(),
  ]);
  expect(response.status(), `The administrator sees the changes accepted at ${path}`).toBe(200);
  return response.request().postDataJSON();
}

export async function persistDetailValue(
  page: Page,
  expect: Expect,
  path: string,
  field: Locator,
  button: Locator,
  value: string,
  label: string,
  options: {
    edit?: (value: string) => Promise<unknown>;
    reopen?: () => Promise<void>;
    method?: 'PATCH';
  } = {},
) {
  const edit = options.edit ?? ((next: string) => field.fill(next));
  await edit(value);
  const body = await saveDetail(page, expect, path, button, options.method);
  await page.reload();
  await options.reopen?.();
  await expect(field, `The administrator sees ${label} ${value ? 'saved' : 'cleared'} after reload`).toHaveValue(value);
  return body;
}
