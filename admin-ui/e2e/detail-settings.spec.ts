import { expect, test, type Locator } from '@playwright/test';
import { detailFields, persistDetailValue, saveChanges, saveDetail } from './detail-settings.helpers';

test('saves and reloads admin detail settings against the server', async ({ page }) => {
  test.setTimeout(90_000);
  const realm = `e2e-details-${test.info().workerIndex}-${Date.now()}`;
  const consoleBase = `/console/realms/${realm}`;
  const apiBase = `/admin/realms/${realm}`;

  await page.goto('/console/login');
  const login = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/admin/auth/login' &&
    response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  const signedIn = await login;
  expect(signedIn.ok()).toBe(true);
  const { access_token: token } = await signedIn.json();
  const headers = { Authorization: `Bearer ${token}` };
  await expect(page).toHaveURL(/\/console\/?$/);

  async function create(path: string, data: Record<string, unknown>) {
    const response = await page.request.post(path, { headers, data });
    expect(response.status(), `POST ${path}`).toBe(201);
    return response.json();
  }

  const save = (path: string, button: Locator) => saveDetail(page, expect, path, button);
  const saveButton = () => saveChanges(page);

  await create('/admin/realms', { name: realm, displayName: 'Detail settings E2E' });
  try {
    await test.step('change a custom client scope description', async () => {
      const { id } = await create(`${apiBase}/client-scopes`, {
        name: 'console-scope',
        description: 'Old scope description',
        protocol: 'openid-connect',
      });
      const path = `/client-scopes/${id}`;
      await page.goto(consoleBase + path);
      const description = page.locator(detailFields.scopeDescription);
      await expect(page.locator(detailFields.scopeName)).not.toBeEditable();
      await expect(description).toHaveValue('Old scope description');
      const button = page.getByRole('button', { name: 'Save', exact: true });
      expect(await persistDetailValue(page, expect, apiBase + path, description, button,
        'New scope description', 'the scope description')).toEqual({ description: 'New scope description' });
    });

    await test.step('change a custom registration field label', async () => {
      const path = `/realms/${realm}/registration/admin/fields`;
      const { id } = await create(path, { name: 'company', displayName: 'Company' });
      await page.goto(`${consoleBase}/registration-fields`);
      const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'company', exact: true }) });
      await row.getByRole('button', { name: 'Edit' }).click();
      await expect(page.getByPlaceholder('e.g., company_name')).not.toBeEditable();
      await page.locator('#registration-field-display-name').fill('Company name');
      expect(await save(`${path}/${id}`, page.getByRole('button', { name: 'Update', exact: true })))
        .not.toHaveProperty('name');
      await page.reload();
      await expect(row.getByRole('cell', { name: 'Company name', exact: true })).toBeVisible();
    });

    await test.step('change a profile with no email address', async () => {
      const { id } = await create(`${apiBase}/users`, { username: 'console-user', firstName: 'Old name' });
      const path = `/users/${id}`;
      await page.goto(consoleBase + path);
      const firstName = page.locator(detailFields.userFirstName);
      await expect(firstName).toHaveValue('Old name');
      expect(await persistDetailValue(page, expect, apiBase + path, firstName, saveButton(),
        'New name', 'the first name')).toMatchObject({ email: null });
      await expect(page.locator(detailFields.userEmail)).toHaveValue('');
    });

    await test.step('move a subgroup to the top level', async () => {
      const { id: parentId } = await create(`${apiBase}/groups`, { name: 'Console parent' });
      const { id } = await create(`${apiBase}/groups`, { name: 'Console child', parentId });
      const path = `/groups/${id}`;
      await page.goto(consoleBase + path);
      const parent = page.locator(detailFields.groupParent);
      await expect(parent).toHaveValue(parentId);
      expect(await persistDetailValue(page, expect, apiBase + path, parent, saveButton(), '',
        'the parent group', { edit: (value) => parent.selectOption({ value }) })).toMatchObject({ parentId: null });
    });

    await test.step('clear the back-channel logout URI', async () => {
      const uri = 'https://example.com/backchannel-logout';
      const { id } = await create(`${apiBase}/clients`, {
        clientId: 'console-client',
        name: 'Console client',
        clientType: 'CONFIDENTIAL',
        redirectUris: ['https://example.com/callback'],
        grantTypes: ['authorization_code'],
        backchannelLogoutUri: uri,
      });
      const path = `/clients/${id}`;
      await page.goto(consoleBase + path);
      const logoutUri = page.locator(detailFields.clientLogoutUri);
      await expect(logoutUri).toHaveValue(uri);
      expect(await persistDetailValue(page, expect, apiBase + path, logoutUri, saveButton(), '',
        'the back-channel logout URI')).toMatchObject({ backchannelLogoutUri: null });
    });

    await test.step('clear organization display fields without choosing a brand colour', async () => {
      const slug = 'console-org';
      await create(`${apiBase}/organizations`, {
        slug,
        name: 'Console organization',
        displayName: 'Old display name',
        description: 'Old description',
        logoUrl: 'https://example.com/logo.png',
      });
      const path = `/organizations/${slug}`;
      await page.goto(consoleBase + path);
      const displayName = page.locator(detailFields.orgDisplayName);
      const description = page.locator(detailFields.orgDescription);
      const logoUrl = page.locator(detailFields.orgLogo);
      const color = page.locator(detailFields.orgColor);
      await expect(displayName).toHaveValue('Old display name');
      await displayName.fill('');
      await description.fill('');
      await logoUrl.fill('');
      const body = await save(apiBase + path, saveButton());
      expect(body).toMatchObject({ displayName: null, description: null, logoUrl: null });
      expect(body).not.toHaveProperty('primaryColor');
      await page.reload();
      await expect(displayName).toHaveValue('');
      await expect(description).toHaveValue('');
      await expect(logoUrl).toHaveValue('');
      await expect(color).toHaveValue('');

      await color.fill('#008877');
      await save(apiBase + path, saveButton());
      await page.reload();
      await expect(color).toHaveValue('#008877');
      await color.fill('');
      expect(await save(apiBase + path, saveButton())).toMatchObject({ primaryColor: null });
      await page.reload();
      await expect(color).toHaveValue('');
    });
  } finally {
    await page.request.delete(apiBase, { headers });
  }
});
