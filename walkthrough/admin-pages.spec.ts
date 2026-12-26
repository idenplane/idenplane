import { expect, test as base, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { detailFields, persistDetailValue, saveChanges } from '../admin-ui/e2e/detail-settings.helpers';
import { admin, authRequest, consoleMutation, credential, install, password, suffix, type Client } from './fixtures';
import { begin, callback, discovery, enterPassword, exchange } from './hosted';

type Data = Record<string, unknown>;

async function remove(request: APIRequestContext, path: string) {
  const response = await request.delete(path, { headers: { 'x-admin-api-key': credential('ADMIN_API_KEY') } });
  expect(response.ok(), `DELETE ${path} (HTTP ${response.status()})`).toBe(true);
}

async function read<T>(request: APIRequestContext, path: string): Promise<T> {
  const response = await request.get(path, { headers: { 'x-admin-api-key': credential('ADMIN_API_KEY') } });
  expect(response.ok(), `GET ${path} (HTTP ${response.status()})`).toBe(true);
  return await response.json() as T;
}

function realmPaths(request: APIRequestContext, name: string) {
  const api = `/admin/realms/${name}`;
  return {
    name, api, ui: `/console/realms/${name}`,
    create: (path: string, data: Data) => admin<{ id: string }>(request, 'POST', api + path, data),
    configure: (data: Data) => admin(request, 'PUT', api, data),
  };
}

type Realm = ReturnType<typeof realmPaths>;

// A test can fail (and Playwright can replace its worker) without sharing any
// edited resource, pending dialog, query cache or authenticator code.
const test = base.extend<{ realm: Realm; realmSettings: Data }>({
  realmSettings: {},
  realm: async ({ request, realmSettings }, use) => {
    const realm = realmPaths(request, `walkthrough-page-${suffix()}`);
    await admin(request, 'POST', '/admin/realms', { name: realm.name, ...realmSettings });
    try {
      await use(realm);
    } finally {
      await remove(request, realm.api);
    }
  },
});

test.beforeEach(async ({ context, page }) => {
  page.setDefaultTimeout(10_000);
  await context.addCookies([install().adminCookie]);
});

const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true });
const editRow = (page: Page, text: string) => () =>
  button(page.getByRole('row').filter({ hasText: text }), 'Edit').click();

// An empty-state message alone could mean a query failed or is still loading.
async function loadWithQueries(page: Page, navigate: () => Promise<unknown>, ...paths: string[]) {
  const queries = paths.map(path => page.waitForResponse(response =>
    response.request().method() === 'GET' && new URL(response.url()).pathname === path));
  const [responses] = await Promise.all([Promise.all(queries), navigate()]);
  for (const response of responses) expect(response.ok(), response.url()).toBe(true);
  return responses;
}

interface Edit {
  field: Locator;
  initial: string;
  changed: string;
  reset?: string;
  save?: Locator;
  reopen?: () => Promise<void>;
  select?: boolean;
  method?: 'PATCH';
}

// Reopen non-routed tabs and inline editors on the *new* document after
// each save. Some settings have an explicit off/default value instead of null.
async function editAndClear(page: Page, url: string, api: string, entry: Edit) {
  const { field, initial, changed, reset = '', save = saveChanges(page), reopen, method } = entry;
  await page.goto(url);
  await reopen?.();
  await expect(field, `Seeded value on ${url}`).toHaveValue(initial);
  for (const value of [changed, reset]) {
    await persistDetailValue(page, expect, api, field, save, value, url, {
      reopen, method, edit: entry.select ? (next) => field.selectOption({ value: next }) : undefined,
    });
  }
}

async function toggleAndReload(
  page: Page, api: string, field: Locator, save: Locator, reopen?: () => Promise<void>,
) {
  await expect(field).toBeChecked({ checked: false });
  for (const checked of [true, false]) {
    await field.setChecked(checked);
    await consoleMutation(page, 'PUT', api, () => save.click());
    await page.reload();
    await reopen?.();
    await expect(field).toBeChecked({ checked });
  }
}

async function toggleButtons(
  page: Page, api: string, initial: Locator, changed: Locator, method: 'PUT' | 'PATCH' = 'PUT',
) {
  for (const [current, next] of [[initial, changed], [changed, initial]]) {
    await consoleMutation(page, method, api, () => current.click());
    await page.reload();
    await expect(next).toBeVisible();
  }
}

const realmTabs: Array<{
  tab: string;
  seed: Data;
  edit: (page: Page) => Edit;
}> = [
  {
    tab: 'General', seed: { displayName: 'Original' },
    edit: page => ({ field: page.locator('#realm-display-name'), initial: 'Original', changed: 'Updated' }),
  },
  {
    tab: 'Tokens', seed: { ssoSessionIdleTimeout: 600 },
    edit: page => ({ field: page.locator('#sso-session-idle-timeout'), initial: '600', changed: '900', reset: '0' }),
  },
  {
    tab: 'Email', seed: { smtpHost: 'mail', smtpPort: 1025, smtpFrom: 'before@example.test' },
    edit: page => ({ field: page.getByPlaceholder('noreply@example.com', { exact: true }),
      initial: 'before@example.test', changed: 'after@example.test' }),
  },
  {
    tab: 'SMS', seed: { smsProvider: 'twilio', smsFrom: '+15550001111', smsMfaEnabled: false },
    edit: page => ({ field: page.getByPlaceholder('+12345678900'), initial: '+15550001111', changed: '+15550002222' }),
  },
  {
    tab: 'Security', seed: { webAuthnEnabled: true, webAuthnRpName: 'Original' },
    edit: page => ({ field: page.getByPlaceholder('My App', { exact: true }), initial: 'Original', changed: 'Updated' }),
  },
  {
    tab: 'Theme', seed: { loginTheme: 'idenplane' },
    edit: page => ({ field: page.getByText('Login Theme', { exact: true }).locator('..').getByRole('combobox'),
      initial: 'idenplane', changed: 'midnight', reset: 'idenplane', select: true }),
  },
  {
    tab: 'Magic Link', seed: { magicLinkEmailSubject: 'Original subject' },
    edit: page => ({ field: page.locator('#emailSubject'), initial: 'Original subject', changed: 'Updated subject' }),
  },
  {
    tab: 'Signing keys', seed: { signingKeyRotationDays: 60 },
    edit: page => ({ field: page.locator('#signingKeyRotationDays'), initial: '60', changed: '120', reset: '0',
      save: button(page, 'Save rotation settings') }),
  },
  {
    tab: 'Client registration', seed: { clientRegistrationRedirectHosts: ['before.example.com'] },
    edit: page => ({ field: page.locator('#clientRegistrationRedirectHosts'),
      initial: 'before.example.com', changed: 'after.example.com' }),
  },
];

for (const { tab, seed, edit } of realmTabs) {
  test.describe(`Realm settings / ${tab}`, () => {
    test.use({ realmSettings: seed });
    test('save and clear', async ({ page, realm }) => {
      await editAndClear(page, realm.ui, realm.api, {
        ...edit(page), reopen: () => button(page, tab).click(),
      });
      if (tab === 'Signing keys') {
        const keys = await read<{ kid: string }[]>(page.request, realm.api + '/keys');
        expect(keys.length).toBeGreaterThan(0);
        await expect(page.getByRole('cell', { name: keys[0].kid, exact: true })).toBeVisible();
      }
    });
  });
}

test('Realm settings / Events', async ({ page, realm }) => {
  await realm.configure({ eventsEnabled: false });
  const reopen = () => button(page, 'Events').click();
  await page.goto(realm.ui);
  await reopen();
  await toggleAndReload(page, realm.api, page.locator('#eventsEnabled'), saveChanges(page), reopen);
});

test('Realm settings / Locale', async ({ page, realm }) => {
  await realm.configure({ supportedLocales: [] });
  const reopen = () => button(page, 'Locale').click();
  await page.goto(realm.ui);
  await reopen();
  await toggleAndReload(page, realm.api, page.getByRole('checkbox', { name: 'English' }), saveChanges(page), reopen);
});

test('Registration settings', async ({ page, realm }) => {
  await realm.configure({ allowedEmailDomains: ['before.example.com'] });
  await editAndClear(page, realm.ui + '/registration-settings', realm.api, {
    field: page.getByPlaceholder('example.com, company.org'), initial: 'before.example.com', changed: 'after.example.com',
  });
});

test('Registration fields / Edit', async ({ page, realm }) => {
  const api = `/realms/${realm.name}/registration/admin/fields`;
  const { id } = await admin<{ id: string }>(page.request, 'POST', api, {
    name: 'department', displayName: 'Department', type: 'text', placeholder: 'Original',
  });
  await editAndClear(page, realm.ui + '/registration-fields', api + '/' + id, {
    field: page.getByText('Placeholder', { exact: true }).locator('..').getByRole('textbox'),
    initial: 'Original', changed: 'Updated', save: button(page, 'Update'), reopen: editRow(page, 'department'),
  });
});

test('SCIM provisioning settings', async ({ page, realm }) => {
  await realm.configure({ scimEnabled: true, scimGroupSyncEnabled: false });
  // SCIM mounts its checkboxes before the realm query has finished.
  const ready = async () => {
    await expect(page.getByRole('checkbox', { name: 'SCIM Provisioning', exact: true })).toBeChecked();
  };
  await page.goto(realm.ui + '/scim');
  await ready();
  await toggleAndReload(page, realm.api, page.locator('#scimGroupSyncEnabled'), button(page, 'Save'), ready);
});

test('SCIM / New token is shown once', async ({ page, realm }) => {
  await realm.configure({ scimEnabled: true });
  await page.goto(realm.ui + '/scim');
  await button(page, 'Create Token').click();
  await page.locator('#token-name').fill('Directory import');
  const created = await consoleMutation(page, 'POST', realm.api + '/scim/tokens',
    () => button(page, 'Create').click());
  // Check the name at creation, before a bad value becomes a missing row.
  // Never include the one-time token in an assertion's failure output.
  const { name, token } = await created.json() as { name: string; token: string };
  expect(name).toBe('Directory import');
  const notice = page.getByText('Token created — copy it now. It will not be shown again.');
  await expect(notice).toBeVisible();
  const displayed = await notice.locator('..').locator('code').textContent();
  expect(Boolean(token) && displayed === token).toBe(true);
  await page.reload();
  await expect(page.getByRole('row').filter({ hasText: 'Directory import' })).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole('columnheader', { name: /^prefix$/i })).toHaveCount(0);
  expect((await page.locator('body').innerText()).includes(token)).toBe(false);
});

test('SCIM / Token status', async ({ page, realm }) => {
  await realm.configure({ scimEnabled: true });
  const { id } = await realm.create('/scim/tokens', { name: 'Directory sync' });
  const row = page.getByRole('row').filter({ hasText: 'Directory sync' });
  const tokens = realm.api + '/scim/tokens';
  const [list] = await loadWithQueries(page, () => page.goto(realm.ui + '/scim'), tokens);
  const entries = await list.json() as { id: string; name: string; enabled: boolean }[];
  expect(entries.find(entry => entry.id === id)).toMatchObject({ name: 'Directory sync', enabled: true });
  await expect(row.getByText('Enabled', { exact: true })).toBeVisible();
  for (const [action, enabled] of [['Disable', false], ['Enable', true]] as const) {
    await test.step(`${action} Directory sync`, async () => {
      const status = row.getByText(enabled ? 'Enabled' : 'Disabled', { exact: true });
      // The console refetches the list after the PUT. Wait for that row to
      // change before reloading, then verify the persisted token by id too.
      await consoleMutation(page, 'PUT', `${tokens}/${id}/${enabled ? 'enable' : 'disable'}`,
        async () => {
          await button(row, action).click();
          if (!enabled) await button(page.getByRole('alertdialog'), action).click();
        });
      await expect(status).toBeVisible();
      await page.reload();
      await expect(status).toBeVisible();
      expect(await read(page.request, tokens + '/' + id)).toMatchObject({ id, enabled });
    });
  }
});

test('SCIM / Attribute mappings', async ({ page, realm }) => {
  await realm.configure({ scimEnabled: true });
  await realm.create('/scim/attribute-mappings', {
    resourceType: 'User', scimAttribute: 'name.givenName', idenplaneAttribute: 'firstName', direction: 'inbound',
  });
  await page.goto(realm.ui + '/scim');
  await expect(page.getByRole('row').filter({ hasText: 'name.givenName' })).toContainText('firstName');
});

// The create DTO also accepts these overrides. Check them independently so
// losing one at creation doesn't mask the save/reload tests above.
for (const [area, settings] of [
  ['Events', { loginEventRetentionDays: 17, adminEventRetentionDays: 37, deletionGracePeriodDays: 8 }],
  ['SCIM', { scimUserAutocreate: false, scimGroupSyncEnabled: false }],
] as const) {
  test.describe(`Realm creation / ${area}`, () => {
    test.use({ realmSettings: settings });
    test('preserves explicit settings', async ({ request, realm }) => {
      expect(await read(request, realm.api)).toMatchObject(settings);
    });
  });
}

const passwordFlow = {
  name: 'Browser sign-in', steps: [{ id: 'password', type: 'password', required: true, order: 1 }],
};

const descriptions: Array<{
  title: string;
  path: string;
  route?: string;
  data: Data;
  selector: string;
  save?: string;
}> = [
  { title: 'Group / Settings', path: '/groups', data: { name: 'Engineering' }, selector: '#field-group-description' },
  { title: 'Client scope', path: '/client-scopes', data: { name: 'reports', protocol: 'openid-connect' },
    selector: detailFields.scopeDescription, save: 'Save' },
  { title: 'Consent category', path: '/consent-categories', data: { key: 'reports', displayName: 'Reports' },
    selector: '#description', save: 'Save' },
  { title: 'Service account', path: '/service-accounts', data: { name: 'reporting' }, selector: '#field-sa-description' },
  { title: 'Authorization policy', path: '/policies', route: '/authorization-policies',
    data: { name: 'Reporting', effect: 'ALLOW' }, selector: '#policy-description' },
  { title: 'Non-human identity', path: '/nhi', data: { name: 'reporting', identityType: 'SERVICE' },
    selector: '#field-nhi-description' },
  { title: 'Authentication flow editor', path: '/auth-flows', data: passwordFlow,
    selector: '[aria-label="Flow description"]', save: 'Save' },
  { title: 'Webhook', path: '/webhooks', selector: '#field-wh-description',
    data: { url: 'https://example.com/webhook', secret: 'dummy-secret', enabled: false, eventTypes: ['user.login'] } },
];

for (const { title, path, route = path, data, selector, save } of descriptions) {
  test(`${route.slice(1)} / List`, async ({ page, realm }) => {
    await realm.create(path, data);
    await page.goto(realm.ui + route);
    const label = String(data.name ?? data.displayName ?? data.url);
    await expect(page.locator('tbody tr').filter({ hasText: label })).toBeVisible();
  });

  test(title, async ({ page, realm }) => {
    const { id } = await realm.create(path, { ...data, description: 'Original description' });
    await editAndClear(page, `${realm.ui}${route}/${id}`, `${realm.api}${path}/${id}`, {
      field: page.locator(selector), initial: 'Original description', changed: 'Updated description',
      save: save ? button(page, save) : saveChanges(page),
    });
  });
}

test('Authentication flows / Bindings', async ({ page, realm }) => {
  const { id } = await realm.create('/auth-flows', passwordFlow);
  await editAndClear(page, realm.ui + '/auth-flows', realm.api + '/auth-flows/bindings', {
    field: page.locator('#realm-browser-flow'), initial: '', changed: id, select: true,
    save: button(page, 'Save bindings'),
  });
});

async function flowWithOtp(realm: Realm, settings: Data = {}) {
  const { id } = await realm.create('/auth-flows', {
    name: 'Two steps',
    steps: [
      ...passwordFlow.steps,
      { id: 'otp', type: 'totp', order: 2, required: true, ...settings },
      { id: 'backup', type: 'email_otp', order: 3, required: false },
    ],
  });
  return { url: realm.ui + '/auth-flows/' + id, api: realm.api + '/auth-flows/' + id };
}

test('Authentication flow step / General', async ({ page, realm }) => {
  const { url, api } = await flowWithOtp(realm);
  await editAndClear(page, url, api, {
    reopen: () => page.getByTestId('flow-step-node-otp').click(), save: button(page, 'Save'),
    field: page.locator('#step-fallback'), initial: '', changed: 'backup', select: true,
  });
});

test('Authentication flow step / Condition', async ({ page, realm }) => {
  const { url, api } = await flowWithOtp(realm, {
    condition: { field: 'user.username', operator: 'eq', value: 'reader' },
  });
  const reopen = async () => {
    await page.getByTestId('flow-step-node-otp').click();
    await page.getByRole('button', { name: /^condition$/i }).click();
  };
  const value = page.locator('#condition-value');
  const save = button(page, 'Save');
  await page.goto(url);
  await reopen();
  await expect(value).toHaveValue('reader');
  await persistDetailValue(page, expect, api, value, save, 'editor', 'the condition', { reopen });
  const enabled = page.getByRole('checkbox', { name: 'Enable condition' });
  await enabled.uncheck();
  await consoleMutation(page, 'PUT', api, () => save.click());
  await page.reload();
  await reopen();
  await expect(enabled).toBeChecked({ checked: false });
  await expect(value).toHaveCount(0);
});

test('Authentication flow step / Config', async ({ page, realm }) => {
  const { url, api } = await flowWithOtp(realm);
  await editAndClear(page, url, api, {
    reopen: async () => {
      await page.getByTestId('flow-step-node-backup').click();
      await page.getByRole('button', { name: /^config$/i }).click();
    },
    field: page.getByRole('spinbutton'), initial: '300', changed: '420', reset: '300',
    save: button(page, 'Save'),
  });
});

test('Authentication flow / Preview', async ({ page, realm }) => {
  const { url } = await flowWithOtp(realm);
  await page.goto(url);
  await button(page, 'Preview').click();
  await expect(button(page, 'Exit Preview')).toBeVisible();
  await expect(page.getByTestId('flow-step-node-otp')).toContainText('TOTP');
});

const directory = {
  name: 'directory', enabled: false, connectionUrl: 'ldaps://directory.example.com:636',
  bindDn: 'cn=reader,dc=example,dc=com', bindCredential: 'dummy-secret',
  usersDn: 'ou=people,dc=example,dc=com', searchFilter: '(sn=Before)',
};

test('User federation / LDAP', async ({ page, realm }) => {
  const { id } = await realm.create('/user-federation', directory);
  const path = '/user-federation/' + id;
  await editAndClear(page, realm.ui + path, realm.api + path, {
    field: page.locator('#field-federation-searchFilter'), initial: '(sn=Before)', changed: '(sn=After)',
  });
});

test('User federation / Mappers', async ({ page, realm }) => {
  await realm.create('/custom-attributes', { name: 'department', displayName: 'Department', type: 'text' });
  const { id } = await realm.create('/user-federation', directory);
  const path = '/user-federation/' + id;
  await realm.create(path + '/mappers', {
    name: 'Department sync', mapperType: 'user-attribute-ldap-mapper',
    ldapAttribute: 'departmentNumber', userAttribute: 'department',
  });
  await page.goto(realm.ui + path);
  await expect(page.getByRole('row').filter({ hasText: 'Department sync' })).toContainText('departmentNumber');
});

const oidcProvider = {
  alias: 'partner', displayName: 'Original', providerType: 'oidc', enabled: false,
  clientId: 'partner', clientSecret: 'dummy-secret',
  authorizationUrl: 'https://example.com/authorize', tokenUrl: 'https://example.com/token',
};

test('Identity provider / OIDC', async ({ page, realm }) => {
  await realm.create('/identity-providers', oidcProvider);
  const path = '/identity-providers/partner';
  await editAndClear(page, realm.ui + path, realm.api + path, {
    field: page.locator('#field-idp-displayName'), initial: 'Original', changed: 'Updated',
  });
});

test('Identity provider / Mappers', async ({ page, realm }) => {
  await realm.create('/custom-attributes', { name: 'department', displayName: 'Department', type: 'text' });
  await realm.create('/identity-providers', oidcProvider);
  const path = '/identity-providers/partner';
  await realm.create(path + '/mappers', {
    name: 'Department claim', mapperType: 'attribute', claim: 'departmentCode', target: 'department',
  });
  await page.goto(realm.ui + path);
  await expect(page.getByRole('row').filter({ hasText: 'Department claim' })).toContainText('departmentCode');
});

const samlProvider = {
  name: 'Partner', entityId: 'https://sp.example.com', acsUrl: 'https://sp.example.com/acs',
  sloUrl: 'https://sp.example.com/before',
};

test('SAML service provider', async ({ page, realm }) => {
  const { id } = await realm.create('/saml-service-providers', samlProvider);
  await editAndClear(page, realm.ui + '/saml-providers/' + id, realm.api + '/saml-service-providers/' + id, {
    field: page.locator('#field-saml-sloUrl'), initial: 'https://sp.example.com/before', changed: 'https://sp.example.com/after',
  });
});

test('Risk policies / Edit', async ({ page, realm }) => {
  const { id } = await realm.create('/risk-policies', {
    name: 'Travel policy', description: 'Original', conditions: { signal: 'impossible_travel' }, action: 'NO_ACTION',
  });
  await editAndClear(page, realm.ui + '/risk-policies', realm.api + '/risk-policies/' + id, {
    reopen: editRow(page, 'Travel policy'), field: page.locator('#policy-description'), initial: 'Original', changed: 'Updated',
  });
});

test('Risk policies / Status', async ({ page, realm }) => {
  const { id } = await realm.create('/risk-policies', {
    name: 'Travel policy', enabled: true, conditions: { signal: 'impossible_travel' }, action: 'NO_ACTION',
  });
  await page.goto(realm.ui + '/risk-policies');
  const row = page.getByRole('row').filter({ hasText: 'Travel policy' });
  await toggleButtons(page, realm.api + '/risk-policies/' + id + '/toggle',
    button(row, 'Enabled'), button(row, 'Disabled'), 'PATCH');
});

test('Custom attributes / Open a text field without options', async ({ page, realm }) => {
  await realm.create('/custom-attributes', { name: 'department', displayName: 'Department', type: 'text' });
  await page.goto(realm.ui + '/custom-attributes');
  await editRow(page, 'Department')();
  await expect(page.locator('#attr-display-name')).toHaveValue('Department');
});

test('Custom attributes / Edit text limits', async ({ page, realm }) => {
  const { id } = await realm.create('/custom-attributes', {
    name: 'department', displayName: 'Department', type: 'text', options: [], showOnRegistration: false,
  });
  const reopen = editRow(page, 'Department');
  await page.goto(realm.ui + '/custom-attributes');
  await reopen();
  const type = page.locator('#attr-type');
  // Neither type has stored limits. Verify the unsupported controls are
  // absent and that an ordinary edit and reset both pass DTO validation.
  await expect(type).toHaveValue('text');
  await expect(page.locator('#attr-min-length, #attr-max-length')).toHaveCount(0);
  await type.selectOption('number');
  await expect(type).toHaveValue('number');
  await expect(page.locator('#attr-min, #attr-max')).toHaveCount(0);
  await type.selectOption('text');
  await toggleAndReload(page, realm.api + '/custom-attributes/' + id,
    page.getByRole('checkbox', { name: 'Show on Registration' }), button(page, 'Save'), reopen);
});

test('Service account / API key', async ({ page, realm }) => {
  const { id } = await realm.create('/service-accounts', { name: 'reporting' });
  const path = '/service-accounts/' + id;
  const key = await realm.create(path + '/api-keys', { name: 'report-reader', rateLimitPerMinute: 30 });
  await editAndClear(page, realm.ui + path, realm.api + path + '/api-keys/' + key.id, {
    reopen: editRow(page, 'report-reader'), field: page.locator('#field-key-rpm'),
    initial: '30', changed: '60', save: button(page, 'Save'),
  });
});

test('Non-human identity / Credentials', async ({ page, realm }) => {
  const { id } = await realm.create('/nhi', {
    name: 'reporting', identityType: 'SERVICE', lifecycleStatus: 'ACTIVE',
  });
  const path = '/nhi/' + id;
  await realm.create(path + '/credentials', { name: 'Report access', credentialType: 'API_KEY' });
  await page.goto(realm.ui + path);
  await expect(page.getByRole('row').filter({ hasText: 'Report access' })).toContainText('Active');
});

test('Organizations / Portal access', async ({ page, realm }) => {
  await realm.configure({ orgAdminPortalEnabled: false });
  await page.goto(realm.ui + '/organizations');
  await toggleButtons(page, realm.api, button(page, 'Turn on portal'), button(page, 'Turn off portal'));
});

test('Organizations / Admin portal', async ({ page, realm }) => {
  await realm.configure({ orgAdminPortalEnabled: true, orgAdminReauthMinutes: 15 });
  await editAndClear(page, realm.ui + '/organizations', realm.api, {
    field: page.locator('#org-admin-reauth-minutes'), initial: '15', changed: '30', reset: '0', save: button(page, 'Save'),
  });
});

test('Organization / Settings', async ({ page, realm }) => {
  await realm.create('/organizations', { slug: 'partner', name: 'Partner', displayName: 'Original' });
  const path = '/organizations/partner';
  await editAndClear(page, realm.ui + path, realm.api + path, {
    field: page.locator(detailFields.orgDisplayName), initial: 'Original', changed: 'Updated',
  });
});

test('Organization / Single sign-on', async ({ page, realm }) => {
  await realm.create('/organizations', { slug: 'partner', name: 'Partner', autoAssignMembers: false });
  const path = '/organizations/partner';
  await page.goto(realm.ui + path);
  await toggleAndReload(page, realm.api + path, page.locator('#field-org-autoAssign'), button(page, 'Save single sign-on'));
});

function createClient(realm: Realm, data: Data = {}) {
  return realm.create('/clients', {
    clientId: 'reporting', clientType: 'CONFIDENTIAL',
    redirectUris: [install().origin + '/callback'], grantTypes: ['authorization_code'], ...data,
  });
}

async function createProxy(realm: Realm) {
  await createClient(realm);
  await realm.create('/proxy-applications', {
    slug: 'reports', name: 'Reports', clientId: 'reporting', cookieDomain: 'example.com',
    allowedRedirectUris: ['https://reports.example.com/'], allowedRoles: ['viewer'],
  });
}

test('Console dashboard', async ({ page, realm }) => {
  await page.goto('/console');
  await expect(page.getByRole('heading', { name: realm.name, exact: true })).toBeVisible();
});

test('Realms / List', async ({ page, realm }) => {
  await page.goto('/console/realms');
  await expect(page.locator('tbody tr').filter({ hasText: realm.name })).toBeVisible();
});

for (const { label, route, seed } of [
  { label: 'reader', route: '/users', seed: (r: Realm) => r.create('/users', { username: 'reader' }) },
  { label: 'reporting', route: '/clients', seed: createClient },
  { label: 'Reports', route: '/proxy-applications', seed: createProxy },
  { label: 'directory', route: '/user-federation', seed: (r: Realm) => r.create('/user-federation', directory) },
  { label: 'partner', route: '/identity-providers', seed: (r: Realm) => r.create('/identity-providers', oidcProvider) },
  { label: 'Partner', route: '/saml-providers', seed: (r: Realm) => r.create('/saml-service-providers', samlProvider) },
  { label: 'Partner', route: '/organizations',
    seed: (r: Realm) => r.create('/organizations', { slug: 'partner', name: 'Partner' }) },
]) {
  test(`${route.slice(1)} / List`, async ({ page, realm }) => {
    await seed(realm);
    await page.goto(realm.ui + route);
    await expect(page.locator('tbody tr').filter({ hasText: label })).toBeVisible();
  });
}

test('Proxy application / Access rules', async ({ page, realm }) => {
  await createProxy(realm);
  const path = '/proxy-applications/reports';
  await editAndClear(page, realm.ui + path, realm.api + path, {
    field: page.locator('#allowed-roles'), initial: 'viewer', changed: 'editor', save: button(page, 'Save access rules'),
  });
});

test('Proxy application / Status', async ({ page, realm }) => {
  await createProxy(realm);
  const path = '/proxy-applications/reports';
  await page.goto(realm.ui + path);
  await toggleButtons(page, realm.api + path, button(page, 'Disable'), button(page, 'Enable'));
});

test('Client / Settings', async ({ page, realm }) => {
  const { id } = await createClient(realm, { backchannelLogoutUri: 'https://example.com/before' });
  const path = '/clients/' + id;
  await editAndClear(page, realm.ui + path, realm.api + path, {
    field: page.locator(detailFields.clientLogoutUri), initial: 'https://example.com/before', changed: 'https://example.com/after',
  });
});

test('Client / Authentication', async ({ page, realm }) => {
  const { id } = await createClient(realm, { tokenEndpointAuthMethod: 'client_secret_basic' });
  const path = '/clients/' + id;
  await editAndClear(page, realm.ui + path, realm.api + path, {
    field: page.locator('#field-client-tokenEndpointAuthMethod'), initial: 'client_secret_basic',
    changed: 'client_secret_post', select: true, save: button(page, 'Save Authentication'),
  });
});

test('Client / Service account and credentials', async ({ page, realm }) => {
  const { id } = await createClient(realm, { grantTypes: ['client_credentials'] });
  const path = '/clients/' + id;
  const account = await read<{ id: string; username: string }>(page.request, realm.api + path + '/service-account-user');
  await page.goto(realm.ui + path);
  await expect(page.getByText(account.username, { exact: true })).toBeVisible();
  await expect(page.locator(`a[href="${realm.ui}/users/${account.id}"]`)).toBeVisible();
  await expect(button(page, 'Regenerate Secret')).toBeVisible();
});

test('Client / Token exchange', async ({ page, realm }) => {
  await createClient(realm, { clientId: 'audience' });
  const { id } = await createClient(realm, {
    grantTypes: ['authorization_code', 'urn:ietf:params:oauth:grant-type:token-exchange'],
  });
  const path = '/clients/' + id;
  await page.goto(realm.ui + path);
  await toggleAndReload(page, realm.api + path, page.locator('#token-exchange-audience-audience'),
    button(page, 'Save token exchange'));
});

test('Client role / Edit', async ({ page, realm }) => {
  const { id } = await createClient(realm);
  const path = `/clients/${id}/roles`;
  const role = 'reports#/viewer';
  await realm.create(path, { name: role, description: 'Original' });
  await editAndClear(page, realm.ui + path, realm.api + path + '/' + encodeURIComponent(role), {
    field: page.getByLabel('Description', { exact: true }), initial: 'Original', changed: 'Updated',
    method: 'PATCH', save: button(page, 'Save'), reopen: () => button(page, 'Edit ' + role).click(),
  });
});

test('Client scope / Protocol mapper', async ({ page, realm }) => {
  const { id } = await realm.create('/client-scopes', { name: 'reports', protocol: 'openid-connect' });
  const path = '/client-scopes/' + id;
  const mapper = await realm.create(path + '/protocol-mappers', {
    name: 'Name claim', mapperType: 'oidc-full-name-mapper', config: { 'id.token.claim': 'false' },
  });
  const reopen = () => button(page, 'Edit mapper Name claim').click();
  await page.goto(realm.ui + path);
  await reopen();
  await toggleAndReload(page, realm.api + path + '/protocol-mappers/' + mapper.id,
    page.getByRole('checkbox', { name: 'Add to ID token' }), button(page, 'Save Mapper'), reopen);
});

test('Initial access tokens', async ({ page, realm }) => {
  await realm.create('/clients-initial-access', { expiration: 3600, count: 17 });
  await page.goto(realm.ui + '/initial-access-tokens');
  await expect(page.getByRole('row').filter({ hasText: '17 of 17' })).toContainText('Active');
});

test('Identity provider / SAML', async ({ page, realm }) => {
  const pem = await page.request.get(`/realms/${realm.name}/protocol/saml/certificate`);
  expect(pem.ok()).toBe(true);
  await realm.create('/identity-providers', {
    alias: 'partner', providerType: 'saml', enabled: false,
    samlConfig: {
      entityId: 'https://idp.example.com', ssoUrl: 'https://idp.example.com/sso',
      signingCertificates: [await pem.text()], sloUrl: 'https://idp.example.com/before',
    },
  });
  const path = '/identity-providers/partner';
  await editAndClear(page, realm.ui + path, realm.api + path, {
    field: page.locator('#saml-sloUrl'), initial: 'https://idp.example.com/before', changed: 'https://idp.example.com/after',
  });
});

test('Organization / Member role', async ({ page, realm }) => {
  await realm.create('/organizations', { slug: 'partner', name: 'Partner' });
  const { id } = await realm.create('/users', { username: 'member-one' });
  const path = '/organizations/partner';
  await realm.create(path + '/members', { userId: id, role: 'member' });
  const row = page.getByRole('row').filter({ hasText: 'member-one' });
  await editAndClear(page, realm.ui + path, realm.api + path + '/members/' + id, {
    field: row.getByRole('combobox'), initial: 'member', changed: 'admin', reset: 'member',
    select: true, save: button(row, 'Update'),
  });
});

test('Organization / SSO connection', async ({ page, realm }) => {
  await realm.create('/organizations', { slug: 'partner', name: 'Partner' });
  await realm.create('/identity-providers', {
    alias: 'partner-idp', providerType: 'oidc', clientId: 'partner', clientSecret: 'dummy-secret',
    authorizationUrl: 'https://example.com/authorize', tokenUrl: 'https://example.com/token',
  });
  const path = '/organizations/partner/sso-connections';
  const { id } = await realm.create(path, {
    type: 'oidc', name: 'Partner SSO', enabled: false, config: {}, identityProviderAlias: 'partner-idp',
  });
  await page.goto(realm.ui + '/organizations/partner');
  const enabled = page.getByRole('checkbox', { name: 'Enable Partner SSO' });
  await expect(enabled).toBeChecked({ checked: false });
  for (const checked of [true, false]) {
    // The checkbox is controlled by the refetched connection, so it can
    // still have its previous value when the click handler returns.
    await consoleMutation(page, 'PUT', realm.api + path + '/' + id, () => enabled.click());
    await expect(enabled).toBeChecked({ checked });
    await page.reload();
    await expect(enabled).toBeChecked({ checked });
  }
});

test('User / Profile', async ({ page, realm }) => {
  const { id } = await realm.create('/users', { username: 'reader', firstName: 'Original' });
  const path = '/users/' + id;
  await editAndClear(page, realm.ui + path, realm.api + path, {
    field: page.locator(detailFields.userFirstName), initial: 'Original', changed: 'Updated',
  });
});

// A mutation can refetch assignments on the outgoing document. Read the
// persisted assignments separately so navigation cannot discard the body.
async function reloadAssignments(page: Page, path: string, reopen?: () => Promise<void>) {
  await page.reload();
  await reopen?.();
  return read<{ id: string; clientScopeId?: string }[]>(page.request, path);
}

for (const type of ['Default', 'Optional']) {
  test(`Client / ${type} scopes`, async ({ page, realm }) => {
    const client = await createClient(realm);
    const scope = await realm.create('/client-scopes', { name: 'reports', protocol: 'openid-connect' });
    const path = '/clients/' + client.id;
    const api = realm.api + path + '/' + type.toLowerCase() + '-client-scopes';
    const picker = page.locator(`#field-client-add${type}Scope`);
    await page.goto(realm.ui + path);
    await picker.selectOption(scope.id);
    await consoleMutation(page, 'POST', api, () => button(picker.locator('../..'), 'Assign').click());
    const assigned = page.locator('span').filter({ hasText: /^reports$/ }).getByRole('button');
    // These rows identify the assignment itself by id and the scope by clientScopeId.
    const mapping = expect.objectContaining({ clientScopeId: scope.id });
    expect(await reloadAssignments(page, api)).toContainEqual(mapping);
    await expect(assigned).toBeVisible();
    await assigned.click();
    await consoleMutation(page, 'DELETE', api + '/' + scope.id, () => button(page.getByRole('alertdialog'), 'Confirm').click());
    expect(await reloadAssignments(page, api)).not.toContainEqual(mapping);
    await expect(picker.locator(`option[value="${scope.id}"]`)).toHaveText('reports');
    await expect(assigned).toHaveCount(0);
  });
}

for (const owner of ['user', 'group'] as const) {
  for (const clientRole of [false, true]) {
    test(`${owner} / ${clientRole ? 'Client roles' : 'Role mappings'}`, async ({ page, realm }) => {
      const { id } = owner === 'user'
        ? await realm.create('/users', { username: 'reader' })
        : await realm.create('/groups', { name: 'Readers' });
      const path = `/${owner}s/${id}`;
      const target = clientRole ? '/clients/reporting' : owner === 'user' ? '/realm' : '';
      const api = realm.api + path + '/role-mappings' + target;
      if (clientRole) await createClient(realm);
      const role = await realm.create(clientRole ? '/clients/reporting/roles' : '/roles', { name: 'report-reader' });
      const reopen = async () => {
        if (owner === 'group') await button(page, clientRole ? 'Client Roles' : 'Role Mappings').click();
        if (clientRole) await page.locator(`#field-${owner}-client`).selectOption('reporting');
      };
      await page.goto(realm.ui + path);
      await reopen();
      const picker = page.locator(`#field-${owner}-add${clientRole ? 'Client' : ''}Role`);
      await picker.selectOption('report-reader');
      await consoleMutation(page, 'POST', api, () => button(picker.locator('../..'), 'Assign').click());
      expect(await reloadAssignments(page, api, reopen)).toContainEqual(expect.objectContaining({ id: role.id }));
      const removeRole = page.locator('span').filter({ hasText: /^report-reader$/ }).getByRole('button');
      await expect(removeRole).toBeVisible();
      await consoleMutation(page, 'DELETE', api, async () => {
        await removeRole.click();
        await button(page.getByRole('alertdialog'), owner === 'group' ? 'Remove' : 'Confirm').click();
      });
      expect(await reloadAssignments(page, api, reopen)).not.toContainEqual(expect.objectContaining({ id: role.id }));
      await expect(picker.locator('option[value="report-reader"]')).toHaveText('report-reader');
      await expect(removeRole).toHaveCount(0);
    });
  }
}

for (const owner of ['Realm', 'Client']) {
  test(`${owner} role / Associated roles`, async ({ page, realm }) => {
    const path = owner === 'Realm' ? '/roles' : `/clients/${(await createClient(realm)).id}/roles`;
    await realm.create(path, { name: 'supervisor' });
    await realm.create('/roles', { name: 'reader' });
    const api = realm.api + path + '/supervisor/composites';
    const reopen = () => button(page.getByRole('row').filter({ hasText: 'supervisor' }), 'Associated roles').click();
    await page.goto(realm.ui + path);
    await reopen();
    const composite = page.getByRole('switch', { name: /Composite role/ });
    await expect(composite).toHaveAttribute('aria-checked', 'false');
    await composite.click();
    await page.locator('#composite-role-supervisor').selectOption('reader');
    await consoleMutation(page, 'POST', api, () => button(page, 'Add').click());
    await reloadAssignments(page, api, reopen);
    await expect(composite).toHaveAttribute('aria-checked', 'true');
    await button(page, 'Remove reader').click();
    await consoleMutation(page, 'DELETE', api, () =>
      button(page.getByRole('alertdialog'), 'Confirm').click(),
    );
    expect(await reloadAssignments(page, api, reopen)).toEqual([]);
    await expect(composite).toHaveAttribute('aria-checked', 'false');
  });
}

test('User / Groups', async ({ page, realm }) => {
  const user = await realm.create('/users', { username: 'reader' });
  const group = await realm.create('/groups', { name: 'Readers' });
  const path = '/users/' + user.id;
  const api = realm.api + path + '/groups';
  await page.goto(realm.ui + path);
  const picker = page.locator('#field-user-addToGroup');
  await picker.selectOption(group.id);
  await consoleMutation(page, 'PUT', api + '/' + group.id, () => button(picker.locator('../..'), 'Add').click());
  await reloadAssignments(page, api);
  const leave = button(page, 'Remove from Readers');
  await expect(leave).toBeVisible();
  await leave.click();
  await consoleMutation(page, 'DELETE', api + '/' + group.id, () =>
    button(page.getByRole('alertdialog'), 'Confirm').click(),
  );
  expect(await reloadAssignments(page, api)).toEqual([]);
  await expect(picker.locator(`option[value="${group.id}"]`)).toHaveText('Readers');
});

test('Group / Members', async ({ page, realm }) => {
  const user = await realm.create('/users', { username: 'reader' });
  const group = await realm.create('/groups', { name: 'Readers' });
  const path = '/groups/' + group.id;
  const membership = realm.api + '/users/' + user.id + path;
  const response = await page.request.put(membership, { headers: { 'x-admin-api-key': credential('ADMIN_API_KEY') } });
  expect(response.ok()).toBe(true);
  const reopen = () => button(page, 'Members').click();
  await page.goto(realm.ui + path);
  await reopen();
  const member = page.getByRole('link', { name: 'reader', exact: true });
  await expect(member).toHaveAttribute('href', realm.ui + '/users/' + user.id);
  await button(page, 'Remove').click();
  await consoleMutation(page, 'DELETE', membership, () => button(page.getByRole('alertdialog'), 'Remove').click());
  expect(await reloadAssignments(page, realm.api + path + '/members', reopen)).toEqual([]);
  await expect(page.getByText('No members in this group.')).toBeVisible();
});

// Sessions have no admin create endpoint. Exercise a real code exchange in a
// second tab so that no OAuth cookies or responses substitute for the admin UI.
async function signInVisitor(page: Page, realm: Realm, username: string, value = password) {
  const redirect = install().origin + '/callback';
  const client = await admin<Client>(page.request, 'POST', realm.api + '/clients', {
    clientId: 'session-client', clientType: 'CONFIDENTIAL',
    redirectUris: [redirect], grantTypes: ['authorization_code', 'refresh_token'],
  });
  const visitor = await page.context().newPage();
  try {
    const flow = authRequest(realm.name, client, redirect);
    await begin(visitor, flow);
    await enterPassword(visitor, username, value);
    const code = await callback(visitor, flow);
    const metadata = await discovery(visitor, realm.name);
    await exchange(visitor, metadata.token_endpoint, client, flow, code);
  } finally {
    await visitor.close();
  }
}

async function activeSession(page: Page, realm: Realm) {
  const username = 'reader-' + suffix();
  const user = await realm.create('/users', {
    username, password, email: username + '@example.test', emailVerified: true,
  });
  await signInVisitor(page, realm, username);
  const sessions = await read<{ id: string; type: string }[]>(page.request,
    `${realm.api}/users/${user.id}/sessions`);
  const session = sessions.find(item => item.type === 'oauth');
  if (!session) throw new Error('The code exchange did not create an OAuth session');
  return { username, userId: user.id, sessionId: session.id };
}

test('User / Password and security', async ({ page, realm }) => {
  const username = 'reader-' + suffix();
  const user = await realm.create('/users', {
    username, password, email: username + '@example.test', emailVerified: true,
  });
  const path = '/users/' + user.id;
  await page.goto(realm.ui + path);
  const next = 'Changed-' + suffix() + '-42!';
  await page.locator('#field-user-newPassword').fill(next);
  await button(page, 'Reset Password').click();
  await consoleMutation(page, 'PUT', realm.api + path + '/reset-password', () =>
    button(page.getByRole('alertdialog'), 'Confirm').click(),
  );
  await loadWithQueries(page, () => page.reload(), realm.api + path + '/mfa/status');
  await expect(page.getByRole('heading', { name: username })).toBeVisible();
  await expect(page.locator('#field-user-newPassword')).toHaveValue('');
  await expect(page.getByText('No passkeys registered.', { exact: true })).toBeVisible();
  // The new password is write-only. Verify it with a fresh sign-in.
  await signInVisitor(page, realm, username, next);
});

test('User / Sessions', async ({ page, realm }) => {
  const { userId, username } = await activeSession(page, realm);
  const path = '/users/' + userId;
  await loadWithQueries(page, () => page.goto(realm.ui + path), realm.api + path + '/offline-sessions');
  await expect(page.getByRole('heading', { name: username })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'OAuth', exact: true })).toBeVisible();
  await expect(page.getByText('No offline sessions.', { exact: true })).toBeVisible();
});

test('Realm sessions', async ({ page, realm }) => {
  const { username, userId } = await activeSession(page, realm);
  await page.goto(realm.ui + '/sessions');
  const oauth = page.getByRole('row').filter({ hasText: 'OAuth' });
  await expect(oauth.getByRole('link', { name: username })).toHaveAttribute('href', realm.ui + '/users/' + userId);
});

test('Login events', async ({ page, realm }) => {
  const { userId } = await activeSession(page, realm);
  const events = realm.api + '/events';
  await expect.poll(() => read(page.request, events)).toContainEqual(expect.objectContaining({ type: 'LOGIN', userId }));
  await page.goto(realm.ui + '/events');
  await expect(page.getByRole('row').filter({ hasText: userId }).filter({
    has: page.getByRole('cell', { name: 'LOGIN', exact: true }),
  })).toContainText('session-client');
});

test('Admin events / Event representation', async ({ page, realm }) => {
  const username = 'reader-' + suffix();
  await realm.create('/users', { username });
  const resourcePath = realm.api + '/users';
  await expect.poll(() => read(page.request, realm.api + '/admin-events')).toContainEqual(
    expect.objectContaining({ resourcePath, operationType: 'CREATE' }));
  await page.goto(realm.ui + '/admin-events');
  await page.getByRole('row').filter({ hasText: resourcePath }).click();
  await expect(page.getByText('Event Representation', { exact: true })).toBeVisible();
  await expect(page.locator('pre')).toContainText(username);
});

test('Session risk profile', async ({ page, realm }) => {
  const { sessionId, userId } = await activeSession(page, realm);
  await realm.create('/session-risk/' + sessionId + '/evaluate', {});
  await page.goto(realm.ui + '/risk-sessions/' + sessionId);
  await expect(page.getByRole('heading', { name: 'Risk Profile', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: userId })).toHaveAttribute('href', realm.ui + '/users/' + userId);
  await expect(page.getByText(sessionId, { exact: true }).last()).toBeVisible();
});

test('Continuous risk dashboard', async ({ page, realm }) => {
  const { sessionId } = await activeSession(page, realm);
  await realm.create('/session-risk/' + sessionId + '/evaluate', {});
  await page.goto(realm.ui + '/risk-dashboard');
  await expect(page.getByText('Active Sessions', { exact: true }).locator('..').getByText('1', { exact: true })).toBeVisible();
});

test('Consent statistics', async ({ page, realm }) => {
  await realm.create('/consent-categories', { key: 'reports', displayName: 'Report delivery' });
  await page.goto(realm.ui + '/consent-statistics');
  await expect(page.getByRole('row').filter({ hasText: 'Report delivery' }).getByRole('cell', { name: '0' })).toBeVisible();
});

test('Non-human identity analytics', async ({ page, realm }) => {
  await realm.create('/nhi', { name: 'reporting', identityType: 'SERVICE' });
  await page.goto(realm.ui + '/nhi-analytics');
  await expect(page.getByText('Total Identities', { exact: true }).locator('..').getByText('1', { exact: true })).toBeVisible();
});

async function pendingApplicant(page: Page, realm: Realm) {
  await realm.configure({ registrationAllowed: true, registrationApprovalRequired: true, requireEmailVerification: false });
  const username = 'applicant-' + suffix();
  const email = username + '@example.test';
  const response = await page.request.post(`/realms/${realm.name}/registration/register`, {
    data: { username, password, email },
  });
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({ requiresApproval: true });
  return { username, email };
}

test('Registration approvals', async ({ page, realm }) => {
  const { username, email } = await pendingApplicant(page, realm);
  await page.goto(realm.ui + '/registration-approvals');
  await expect(page.getByRole('row').filter({ hasText: username })).toContainText(email);
});

test('Registration approvals / Excludes disabled existing accounts', async ({ page, realm }) => {
  const existing = await activeSession(page, realm);
  // Sign-in writes its audit event asynchronously. Disabling the account
  // removes all of its live sessions.
  await expect.poll(() => read(page.request, realm.api + '/events')).toContainEqual(
    expect.objectContaining({ type: 'LOGIN', userId: existing.userId }));
  await admin(page.request, 'PUT', `${realm.api}/users/${existing.userId}`, { enabled: false });
  const applicant = await pendingApplicant(page, realm);
  const [pending] = await loadWithQueries(page, () => page.goto(realm.ui + '/registration-approvals'),
    `/realms/${realm.name}/registration/pending`);
  await expect(page.getByRole('row').filter({ hasText: applicant.username })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: existing.username })).toHaveCount(0);
  expect(await pending.json()).toMatchObject({ users: [{ username: applicant.username }], total: 1 });
});

test('Admin accounts / Assigned realms', async ({ page, realm }) => {
  const username = 'admin-' + suffix();
  const master = '/admin/realms/master/users';
  const { id } = await admin<{ id: string }>(page.request, 'POST', master, { username });
  try {
    await admin(page.request, 'POST', `${master}/${id}/role-mappings/realm`, { roleNames: ['realm-admin'] });
    const account = page.getByTestId('admin-account-' + username);
    const reopen = () => button(account, 'Edit realms').click();
    await page.goto('/console/admin-accounts');
    await reopen();
    await toggleAndReload(page, `/admin/admin-accounts/${id}/realms`,
      account.getByRole('checkbox', { name: realm.name, exact: true }), button(account, 'Save realms'), reopen);
  } finally {
    await remove(page.request, master + '/' + id);
  }
});

test('Admin accounts / MFA requirement', async ({ page }) => {
  const api = '/admin/admin-mfa/policy';
  const policy = await read<{ required: boolean; source: string }>(page.request, api);
  await loadWithQueries(page, () => page.goto('/console/admin-accounts'), api);
  const setting = page.getByTestId('admin-mfa-requirement').getByRole('switch');
  await expect(setting).toHaveAttribute('aria-checked', String(policy.required));
  if (policy.source === 'environment') {
    await expect(page.getByText(/Set by ADMIN_MFA_REQUIRED/)).toBeVisible();
    await expect(setting).toBeDisabled();
    return;
  }
  try {
    for (const required of [!policy.required, policy.required]) {
      await consoleMutation(page, 'PUT', api, async () => {
        await setting.click();
        if (!required) await button(page.getByRole('alertdialog'), 'Confirm').click();
      });
      await page.reload();
      await expect(setting).toBeEnabled();
      await expect(setting).toHaveAttribute('aria-checked', String(required));
    }
  } finally {
    const current = await read<{ required: boolean }>(page.request, api);
    if (current.required !== policy.required) await admin(page.request, 'PUT', api, { required: policy.required });
  }
});

test('Admin API keys / Edit', async ({ page, realm }) => {
  const name = 'walkthrough-' + suffix();
  const { id } = await admin<{ id: string }>(page.request, 'POST', '/admin/api-keys', {
    name, description: 'Original', permissions: ['users:read'], realms: [realm.name],
  });
  const api = '/admin/api-keys/' + id;
  try {
    const card = page.getByTestId('admin-api-key-' + name);
    await editAndClear(page, '/console/admin-api-keys', api, {
      reopen: () => button(card, 'Edit').click(), field: card.getByLabel('Description', { exact: true }),
      initial: 'Original', changed: 'Updated', save: button(card, 'Save'), method: 'PATCH',
    });
  } finally {
    // Revocation is the only removal operation for a scoped key.
    await admin(page.request, 'POST', api + '/revoke', {});
  }
});

test('My second factors', async ({ page }) => {
  await page.goto('/console/mfa');
  await expect(button(page, 'Remove the authenticator app')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recovery codes', exact: true })).toBeVisible();
});

test('Installed plugins', async ({ page }) => {
  // Plugins come from the image. There is no install endpoint in the console.
  const plugins = await read<{ name: string; enabled: boolean }[]>(page.request, '/admin/plugins');
  await loadWithQueries(page, () => page.goto('/console/plugins'), '/admin/plugins');
  if (!plugins.length) {
    await expect(page.getByText('No plugins installed.', { exact: true })).toBeVisible();
    return;
  }
  const { name, enabled } = plugins[0];
  const toggle = page.getByRole('switch', { name: 'Enable ' + name, exact: true });
  const api = (on: boolean) => `/admin/plugins/${encodeURIComponent(name)}/${on ? 'enable' : 'disable'}`;
  await expect(toggle).toHaveAttribute('aria-checked', String(enabled));
  try {
    for (const on of [!enabled, enabled]) {
      await toggle.click();
      await consoleMutation(page, 'POST', api(on), () => button(page.getByRole('alertdialog'), 'Confirm').click());
      await page.reload();
      await expect(toggle).toHaveAttribute('aria-checked', String(on));
    }
  } finally {
    const current = await read<{ enabled: boolean }>(page.request, '/admin/plugins/' + encodeURIComponent(name));
    if (current.enabled !== enabled) await admin(page.request, 'POST', api(enabled), {});
  }
});

test('System status', async ({ page }) => {
  await page.goto('/console/system-status');
  await expect(page.getByRole('heading', { name: 'All Systems Operational' })).toBeVisible();
});

test('Upgrade status', async ({ page }) => {
  await loadWithQueries(page, () => page.goto('/console/upgrade'), '/admin/upgrade/status', '/admin/upgrade/history');
  await expect(page.getByText('No active or recent upgrades.', { exact: true })).toBeVisible();
  await expect(page.getByText('No upgrade history available.', { exact: true })).toBeVisible();
});

test('Upgrade history', async ({ page }) => {
  await loadWithQueries(page, () => page.goto('/console/upgrade/history'), '/admin/upgrade/audit');
  await expect(page.getByRole('heading', { name: 'No migration history' })).toBeVisible();
});

test('Upgrade wizard / Installed version', async ({ page }) => {
  const { version } = await read<{ version: string }>(page.request, '/admin/system/version');
  await page.goto('/console/upgrade/new');
  await expect(page.getByText(version, { exact: true })).toBeVisible();
});

test('Migration wizard / Source', async ({ page, realm }) => {
  await page.goto(realm.ui + '/migration');
  await expect(page.getByRole('heading', { name: 'Migration Wizard' })).toBeVisible();
  await expect(page.getByText('Import users, clients, roles, and identity providers into ' + realm.name)).toBeVisible();
});

test('Setup wizard / Current state', async ({ page }) => {
  const state = await read<{ wizardCompleted: boolean; wizardSkipped: boolean }>(page.request, '/setup-wizard/status');
  await page.goto('/console/setup');
  const title = state.wizardCompleted || state.wizardSkipped ? 'Setup is already complete' : 'Idenplane Setup Wizard';
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
});
