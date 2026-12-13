import { expect, test, type Locator } from '@playwright/test';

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

  async function save(path: string, button: Locator) {
    const put = page.waitForResponse((response) =>
      new URL(response.url()).pathname === path && response.request().method() === 'PUT',
    );
    await button.click();
    const response = await put;
    expect(response.status(), `PUT ${path}`).toBe(200);
    return response.request().postDataJSON();
  }

  const saveChanges = () => page.getByRole('button', { name: 'Save Changes', exact: true });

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
      const description = page.locator('#description');
      await expect(page.getByLabel('Name', { exact: true })).not.toBeEditable();
      await expect(description).toHaveValue('Old scope description');
      await description.fill('New scope description');
      expect(await save(apiBase + path, page.getByRole('button', { name: 'Save', exact: true })))
        .toEqual({ description: 'New scope description' });
      await page.reload();
      await expect(description).toHaveValue('New scope description');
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
      const firstName = page.locator('#field-user-firstName');
      await expect(firstName).toHaveValue('Old name');
      await firstName.fill('New name');
      expect(await save(apiBase + path, saveChanges())).toMatchObject({ email: null });
      await page.reload();
      await expect(firstName).toHaveValue('New name');
      await expect(page.locator('#field-user-email')).toHaveValue('');
    });

    await test.step('move a subgroup to the top level', async () => {
      const { id: parentId } = await create(`${apiBase}/groups`, { name: 'Console parent' });
      const { id } = await create(`${apiBase}/groups`, { name: 'Console child', parentId });
      const path = `/groups/${id}`;
      await page.goto(consoleBase + path);
      const parent = page.locator('#field-group-parentId');
      await expect(parent).toHaveValue(parentId);
      await parent.selectOption({ value: '' });
      expect(await save(apiBase + path, saveChanges())).toMatchObject({ parentId: null });
      await page.reload();
      await expect(parent).toHaveValue('');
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
      const logoutUri = page.locator('#field-client-backchannelLogoutUri');
      await expect(logoutUri).toHaveValue(uri);
      await logoutUri.fill('');
      expect(await save(apiBase + path, saveChanges())).toMatchObject({ backchannelLogoutUri: null });
      await page.reload();
      await expect(logoutUri).toHaveValue('');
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
      const displayName = page.locator('#field-org-displayName');
      const description = page.locator('#field-org-description');
      const logoUrl = page.locator('#field-org-logoUrl');
      const color = page.locator('#field-org-primaryColor');
      await expect(displayName).toHaveValue('Old display name');
      await displayName.fill('');
      await description.fill('');
      await logoUrl.fill('');
      const body = await save(apiBase + path, saveChanges());
      expect(body).toMatchObject({ displayName: null, description: null, logoUrl: null });
      expect(body).not.toHaveProperty('primaryColor');
      await page.reload();
      await expect(displayName).toHaveValue('');
      await expect(description).toHaveValue('');
      await expect(logoUrl).toHaveValue('');
      await expect(color).toHaveValue('');

      await color.fill('#008877');
      await save(apiBase + path, saveChanges());
      await page.reload();
      await expect(color).toHaveValue('#008877');
      await color.fill('');
      expect(await save(apiBase + path, saveChanges())).toMatchObject({ primaryColor: null });
      await page.reload();
      await expect(color).toHaveValue('');
    });
  } finally {
    await page.request.delete(apiBase, { headers });
  }
});
