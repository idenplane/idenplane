import { afterEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import { setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
import ScimConfigPage from '../ScimConfigPage';

const realm = '/admin/realms/test-realm';
const scim = `${realm}/scim`;

function renderPage(statusCode = 200) {
  server.use(
    http.get(realm, () => HttpResponse.json({
      scimEnabled: true, scimUserAutocreate: true, scimGroupSyncEnabled: false,
    })),
    http.get(`${scim}/status`, () => HttpResponse.json({ activeTokens: 2 }, { status: statusCode })),
    http.get(`${scim}/tokens`, () => HttpResponse.json([
      { id: 'old', name: 'Legacy', enabled: true, scopes: ['urn:scim:schemas:core:1.0:Users'] },
      { id: 'mixed', name: 'Mixed', enabled: true, scopes: ['users:read', 'other'] },
    ])),
    http.get(`${scim}/attribute-mappings`, () => HttpResponse.json([
      { id: 'm1', resourceType: 'User', direction: 'outbound', enabled: true },
      { id: 'm2', resourceType: 'User', direction: 'bidirectional', enabled: true },
      { id: 'm3', resourceType: 'User', direction: 'inbound', enabled: false },
    ])),
  );
  render(<ScimConfigPage />, {
    initialUrl: '/console/realms/test-realm/scim',
    routePattern: '/console/realms/:name/scim',
  });
  return userEvent.setup();
}

afterEach(() => resetI18nForTests());

describe('ScimConfigPage', () => {
  it('explains and saves both realm switches with the provisioning setting', async () => {
    let settings: unknown;
    server.use(http.put(realm, async ({ request }) => {
      settings = await request.json();
      return HttpResponse.json({});
    }));
    const user = renderPage();
    const create = await screen.findByRole('checkbox', { name: 'User Autocreate' }, { timeout: 10000 });
    const groups = screen.getByRole('checkbox', { name: 'Group Sync' });
    await waitFor(() => expect(groups).not.toBeChecked());
    expect(create).toBeChecked();
    expect(create).toHaveAccessibleDescription(/creating users returns 403.*existing users/);
    expect(groups).toHaveAccessibleDescription(/all group requests return 403.*omit group memberships/);
    expect(screen.getByText(/return 401.*Discovery stays public/)).toBeVisible();
    await user.click(create);
    await user.click(groups);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(settings).toEqual({
      scimEnabled: true, scimUserAutocreate: false, scimGroupSyncEnabled: true,
    }));
    expect(await screen.findByText('Saved.')).toBeVisible();
    await user.click(create);
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
  });

  it('disables saving if the SCIM status could not be loaded', async () => {
    renderPage(500);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the SCIM settings');
    expect(screen.getByRole('checkbox', { name: 'SCIM Provisioning' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('requires a selection, sends only the selected permissions and resets to user reads', async () => {
    let sent: unknown;
    server.use(http.post(`${scim}/tokens`, async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json({ token: 'shown-once' }, { status: 201 });
    }));
    const user = renderPage();
    const open = await screen.findByRole('button', { name: 'Create Token' });
    await user.click(open);
    await user.type(screen.getByLabelText('Name'), 'Groups');
    expect(screen.getByText(/Select at least one scope/)).toBeVisible();
    const submit = screen.getByRole('button', { name: 'Create' });
    const read = screen.getByRole('checkbox', { name: 'users:read' });
    expect(read).toBeChecked();
    await user.click(read);
    expect(submit).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'groups:write' }));
    await user.click(submit);
    expect(await screen.findByText('shown-once')).toBeVisible();
    expect(sent).toEqual({ name: 'Groups', scopes: ['groups:write'] });
    await user.click(open);
    expect(screen.getByRole('checkbox', { name: 'users:read' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'groups:write' })).not.toBeChecked();
  });

  it('shows legacy scope warnings alongside the values stored for each token', async () => {
    renderPage();
    expect(await screen.findByText('urn:scim:schemas:core:1.0:Users')).toBeVisible();
    expect(screen.getByText(/From 1.7.0.*replacement token/)).toBeVisible();
    expect(screen.getByText(/No recognised scopes/)).toBeVisible();
    expect(screen.getByText('users:read, other')).toBeVisible();
    expect(screen.getByText(/Only recognised scopes/)).toBeVisible();
  });

  it('creates inbound mappings only and explains existing directions and disabled records', async () => {
    let sent: unknown;
    server.use(http.post(`${scim}/attribute-mappings`, async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json({}, { status: 201 });
    }));
    const user = renderPage();
    expect(await screen.findByText('outbound (stored only)')).toBeVisible();
    expect(screen.getByText('bidirectional (inbound only)')).toBeVisible();
    expect(screen.getByText('inbound').closest('tr')).toHaveTextContent('Disabled');
    expect(screen.queryByRole('combobox', { name: 'Direction' })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('SCIM Attribute'), 'title');
    await user.type(screen.getByLabelText('Idenplane Attribute'), 'firstName');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(sent).toEqual({
      resourceType: 'User', direction: 'inbound', scimAttribute: 'title', idenplaneAttribute: 'firstName',
    }));
  });

  it('describes permissions, settings and stored mappings in Arabic', async () => {
    await setLanguage('ar');
    const user = renderPage();
    expect(await screen.findByText(/يُرجع إنشاء المستخدمين الرمز 403/)).toBeVisible();
    expect(screen.getByText(/كل طلبات المجموعات الرمز 403/)).toBeVisible();
    expect(await screen.findByText('صادر (محفوظ فقط)')).toBeVisible();
    expect(await screen.findByText(/لا توجد نطاقات معروفة/)).toBeVisible();
    expect(screen.getByText(/بدءًا من الإصدار 1.7.0/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'إنشاء رمز' }));
    expect(screen.getByText(/اختر نطاقًا واحدًا على الأقل/)).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'users:read' })).toBeChecked();
  });
});
