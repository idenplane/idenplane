import { expect, test, type Locator } from '@playwright/test';
import { detailFields, persistDetailValue, saveChanges } from '../admin-ui/e2e/detail-settings.helpers';
import { admin, consoleMutation, install, signInAdmin, suffix } from './fixtures';

test('13. Edit and clear settings in the bundled admin console', async ({ page }) => {
  test.setTimeout(120_000);
  const setup = install();
  await signInAdmin(page, setup.adminTotp, setup.adminCode);

  const realm = `walkthrough-admin-${suffix()}`;
  const consolePath = `/console/realms/${realm}`;
  const apiPath = `/admin/realms/${realm}`;
  await page.goto('/console/realms/create');
  await page.getByLabel('Name', { exact: true }).fill(realm);
  await page.getByLabel('Display Name', { exact: true }).fill('Original realm name');
  await consoleMutation(page, 'POST', '/admin/realms', () =>
    page.getByRole('button', { name: 'Create Realm', exact: true }).click());

  const create = (path: string, data: Record<string, unknown>) =>
    admin<{ id: string }>(page.request, 'POST', apiPath + path, data);

  async function editAndClear(
    label: string,
    path: string,
    field: Locator,
    initial: string,
    changed: string,
    button = saveChanges(page),
  ) {
    await page.goto(consolePath + path);
    await expect(field, `The administrator sees the original ${label}`).toHaveValue(initial);
    await persistDetailValue(page, expect, apiPath + path, field, button, changed, label);
    await persistDetailValue(page, expect, apiPath + path, field, button, '', label);
  }

  await test.step('Realm', async () => {
    await editAndClear('realm display name', '', page.getByLabel('Display Name', { exact: true }),
      'Original realm name', 'Updated realm name');
  });

  const { id: clientId } = await create('/clients', {
    clientId: 'detail-client',
    clientType: 'CONFIDENTIAL',
    redirectUris: [`${setup.origin}/callback`],
    grantTypes: ['authorization_code'],
    backchannelLogoutUri: 'https://example.com/original-logout',
  });
  await test.step('Client', async () => {
    await editAndClear('back-channel logout URL', `/clients/${clientId}`,
      page.locator(detailFields.clientLogoutUri),
      'https://example.com/original-logout', 'https://example.com/updated-logout');
  });

  await test.step('User', async () => {
    const { id } = await create('/users', { username: 'detail-user', firstName: 'Original' });
    await editAndClear('user first name', `/users/${id}`, page.locator(detailFields.userFirstName),
      'Original', 'Updated');
  });

  await test.step('Group', async () => {
    const { id: parentId } = await create('/groups', { name: 'Original parent' });
    const { id: newParent } = await create('/groups', { name: 'Updated parent' });
    const { id } = await create('/groups', { name: 'Child group', parentId });
    const path = `/groups/${id}`;
    const field = page.locator(detailFields.groupParent);
    await page.goto(consolePath + path);
    await expect(field, 'The administrator sees the original parent group').toHaveValue(parentId);
    const select = (value: string) => field.selectOption({ value });
    await persistDetailValue(page, expect, apiPath + path, field, saveChanges(page), newParent, 'the parent group', { edit: select });
    await persistDetailValue(page, expect, apiPath + path, field, saveChanges(page), '', 'the parent group', { edit: select });
  });

  await test.step('Client role with # and / in its name', async () => {
    const role = 'reports#/viewer';
    const path = `/clients/${clientId}/roles`;
    await create(path, { name: role, description: 'Original role description' });
    await page.goto(consolePath + path);
    const edit = () => page.getByRole('button', { name: `Edit ${role}`, exact: true }).click();
    const description = page.getByLabel('Description', { exact: true });
    const save = page.getByRole('button', { name: 'Save', exact: true });
    const rolePath = apiPath + path + '/' + encodeURIComponent(role);
    await edit();
    await expect(description, 'The administrator sees the description for the role with # and /').toHaveValue('Original role description');
    await persistDetailValue(page, expect, rolePath, description, save, 'Updated role description',
      'the role description', { reopen: edit, method: 'PATCH' });
    await persistDetailValue(page, expect, rolePath, description, save, '',
      'the role description', { reopen: edit, method: 'PATCH' });
  });

  await test.step('Client scope', async () => {
    const { id } = await create('/client-scopes', {
      name: 'detail-scope', description: 'Original scope description', protocol: 'openid-connect',
    });
    await editAndClear('scope description', `/client-scopes/${id}`, page.locator(detailFields.scopeDescription),
      'Original scope description', 'Updated scope description', page.getByRole('button', { name: 'Save', exact: true }));
  });

  await test.step('Identity provider', async () => {
    const alias = 'detail-provider';
    await create('/identity-providers', {
      alias, displayName: 'Original provider', providerType: 'oidc', enabled: false,
      clientId: 'dummy-client', clientSecret: 'dummy-secret',
      authorizationUrl: 'https://example.com/authorize', tokenUrl: 'https://example.com/token',
    });
    await editAndClear('provider display name', `/identity-providers/${alias}`, page.locator('#field-idp-displayName'),
      'Original provider', 'Updated provider');
  });

  await test.step('Organization', async () => {
    const slug = 'detail-organization';
    await create('/organizations', { slug, name: 'Detail organization', displayName: 'Original organization' });
    await editAndClear('organization display name', `/organizations/${slug}`, page.locator(detailFields.orgDisplayName),
      'Original organization', 'Updated organization');
  });

  await test.step('Webhook', async () => {
    const { id } = await create('/webhooks', {
      url: 'https://example.com/webhook', secret: 'dummy-secret', enabled: false,
      eventTypes: ['user.login'], description: 'Original webhook description',
    });
    await editAndClear('webhook description', `/webhooks/${id}`, page.locator('#field-wh-description'),
      'Original webhook description', 'Updated webhook description');
  });
});
