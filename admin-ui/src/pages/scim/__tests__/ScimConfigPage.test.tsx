import { afterEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import userEvent from '@testing-library/user-event';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import { setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
import ScimConfigPage from '../ScimConfigPage';

const realm = '/admin/realms/test-realm';
const scim = `${realm}/scim`;

function renderPage(statusCode = 200) {
  server.use(
    http.get(realm, () =>
      HttpResponse.json({
        scimEnabled: true,
        scimUserAutocreate: true,
        scimGroupSyncEnabled: false,
      }),
    ),
    http.get(`${scim}/status`, () =>
      HttpResponse.json({ activeTokens: 2 }, { status: statusCode }),
    ),
    http.get(`${scim}/tokens`, () =>
      HttpResponse.json([
        {
          id: 'old',
          name: 'Legacy',
          enabled: true,
          scopes: ['urn:scim:schemas:core:1.0:Users'],
        },
        {
          id: 'mixed',
          name: 'Mixed',
          enabled: true,
          scopes: ['users:read', 'other'],
        },
      ]),
    ),
    http.get(`${scim}/attribute-mappings`, () =>
      HttpResponse.json([
        {
          id: 'm1',
          resourceType: 'User',
          direction: 'outbound',
          enabled: true,
        },
        {
          id: 'm2',
          resourceType: 'User',
          direction: 'bidirectional',
          enabled: true,
        },
        {
          id: 'm3',
          resourceType: 'User',
          direction: 'inbound',
          enabled: false,
        },
      ]),
    ),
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
    server.use(
      http.put(realm, async ({ request }) => {
        settings = await request.json();
        return HttpResponse.json({});
      }),
    );
    const user = renderPage();
    const create = await screen.findByRole(
      'checkbox',
      { name: 'User Autocreate' },
      { timeout: 10000 },
    );
    const groups = screen.getByRole('checkbox', { name: 'Group Sync' });
    await waitFor(() => expect(groups).not.toBeChecked());
    expect(create).toBeChecked();
    expect(create).toHaveAccessibleDescription(
      /creating users returns 403.*existing users/,
    );
    expect(groups).toHaveAccessibleDescription(
      /all group requests return 403.*omit group memberships/,
    );
    expect(
      screen.getByText(/return 401.*Discovery stays public/),
    ).toBeVisible();
    await user.click(create);
    await user.click(groups);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(settings).toEqual({
        scimEnabled: true,
        scimUserAutocreate: false,
        scimGroupSyncEnabled: true,
      }),
    );
    expect(await screen.findByText('Saved.')).toBeVisible();
    await user.click(create);
    expect(create).toBeChecked();
  });

  it('offers retry instead of saving if the SCIM status could not be loaded', async () => {
    renderPage(500);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load the SCIM settings',
    );
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    server.use(
      http.get(`${scim}/status`, () => HttpResponse.json({ activeTokens: 2 })),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('confirms before disabling provisioning and keeps the switches on cancellation', async () => {
    const sent = vi.fn();
    server.use(
      http.put(realm, () => {
        sent();
        return HttpResponse.json({});
      }),
    );
    const user = renderPage();
    const toggle = await screen.findByRole('checkbox', {
      name: 'SCIM Provisioning',
    });
    await user.click(toggle);
    const save = screen.getByRole('button', { name: 'Save' });
    await user.click(save);
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Cancel',
      }),
    );
    expect(toggle).not.toBeChecked();
    expect(sent).not.toHaveBeenCalled();
    await user.click(save);
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm',
      }),
    );
    expect(await screen.findByText('Saved.')).toBeVisible();
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('requires a selection, sends only the selected permissions and resets to user reads', async () => {
    let sent: unknown;
    server.use(
      http.post(`${scim}/tokens`, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ token: 'shown-once' }, { status: 201 });
      }),
    );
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
    expect(
      screen
        .getByText('shown-once')
        .closest('[aria-live],[role="alert"],[role="status"]'),
    ).toBeNull();
    const copy = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockRejectedValueOnce(new Error());
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText(/copy it manually/)).toBeVisible();
    copy.mockRestore();
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('shown-once')).toBeNull();
    expect(sent).toEqual({ name: 'Groups', scopes: ['groups:write'] });
    await user.click(open);
    expect(screen.getByRole('checkbox', { name: 'users:read' })).toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'groups:write' }),
    ).not.toBeChecked();
  });

  it.each(['Disable', 'Revoke', 'Delete'])(
    'locks %s until the request settles and keeps a failure in the dialog',
    async (action) => {
      const pending = Promise.withResolvers<void>();
      let calls = 0;
      const handler = async () => {
        calls++;
        await pending.promise;
        return HttpResponse.json({}, { status: 500 });
      };
      server.use(
        action === 'Delete'
          ? http.delete(`${scim}/tokens/old`, handler)
          : http.put(`${scim}/tokens/old/${action.toLowerCase()}`, handler),
      );
      const user = renderPage();
      const row = (await screen.findByText('Legacy')).closest('tr')!;
      await user.click(within(row).getByRole('button', { name: action }));
      const dialog = screen.getByRole('alertdialog');
      expect(calls).toBe(0);
      const confirm = within(dialog).getByRole('button', { name: action });
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      expect(confirm).toHaveAttribute('aria-busy', 'true');
      await user.keyboard('{Escape}');
      expect(dialog).toBeVisible();
      pending.resolve();
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        /server returned an error/,
      );
      expect(calls).toBe(1);
      expect(confirm).toBeEnabled();
    },
  );

  it('refreshes the count after enabling a disabled token', async () => {
    const user = renderPage();
    await screen.findByText('Legacy');
    server.use(
      http.put(
        `${scim}/tokens/old/disable`,
        () => new HttpResponse(null, { status: 204 }),
      ),
      http.put(
        `${scim}/tokens/old/enable`,
        () => new HttpResponse(null, { status: 204 }),
      ),
      http.get(`${scim}/tokens`, () =>
        HttpResponse.json([
          { id: 'old', name: 'Legacy', enabled: false, scopes: ['users:read'] },
        ]),
      ),
      http.get(`${scim}/status`, () => HttpResponse.json({ activeTokens: 1 })),
    );
    await user.click(screen.getAllByRole('button', { name: 'Disable' })[0]);
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Disable',
      }),
    );
    expect(await screen.findByText('SCIM token disabled.')).toBeVisible();
    await screen.findByText('1');
    server.use(
      http.get(`${scim}/status`, () => HttpResponse.json({ activeTokens: 2 })),
    );
    await user.click(await screen.findByRole('button', { name: 'Enable' }));
    expect(await screen.findByText('SCIM token enabled.')).toBeVisible();
    expect(await screen.findByText('2')).toBeVisible();
  });

  it('preserves failed mapping input and focuses its validation error', async () => {
    server.use(
      http.post(`${scim}/attribute-mappings`, () =>
        HttpResponse.json(
          {
            message: 'Unsupported attribute',
            fieldErrors: { scimAttribute: ['is required'] },
          },
          { status: 400 },
        ),
      ),
    );
    const user = renderPage();
    const field = await screen.findByLabelText('SCIM Attribute');
    await user.type(field, 'title');
    await user.type(screen.getByLabelText('Idenplane Attribute'), 'firstName');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Unsupported attribute')).toBeVisible();
    expect(field).toHaveValue('title');
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription('This field is required');
  });

  it('shows legacy scope warnings alongside the values stored for each token', async () => {
    renderPage();
    expect(
      await screen.findByText('urn:scim:schemas:core:1.0:Users'),
    ).toBeVisible();
    expect(screen.getByText(/From 1.7.0.*replacement token/)).toBeVisible();
    expect(screen.getByText(/No recognised scopes/)).toBeVisible();
    expect(screen.getByText('users:read, other')).toBeVisible();
    expect(screen.getByText(/Only recognised scopes/)).toBeVisible();
  });

  it('creates inbound mappings only and explains existing directions and disabled records', async () => {
    let sent: unknown;
    server.use(
      http.post(`${scim}/attribute-mappings`, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({}, { status: 201 });
      }),
    );
    const user = renderPage();
    expect(await screen.findByText('outbound (stored only)')).toBeVisible();
    expect(screen.getByText('bidirectional (inbound only)')).toBeVisible();
    expect(screen.getByText('inbound').closest('tr')).toHaveTextContent(
      'Disabled',
    );
    expect(
      screen.queryByRole('combobox', { name: 'Direction' }),
    ).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('SCIM Attribute'), 'title');
    await user.type(screen.getByLabelText('Idenplane Attribute'), 'firstName');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(sent).toEqual({
        resourceType: 'User',
        direction: 'inbound',
        scimAttribute: 'title',
        idenplaneAttribute: 'firstName',
      }),
    );
  });

  it('describes permissions, settings and stored mappings in Arabic', async () => {
    await setLanguage('ar');
    const user = renderPage();
    expect(
      await screen.findByText(/يُرجع إنشاء المستخدمين الرمز 403/),
    ).toBeVisible();
    expect(screen.getByText(/كل طلبات المجموعات الرمز 403/)).toBeVisible();
    expect(await screen.findByText('صادر (محفوظ فقط)')).toBeVisible();
    expect(await screen.findByText(/لا توجد نطاقات معروفة/)).toBeVisible();
    expect(screen.getByText(/بدءًا من الإصدار 1.7.0/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'إنشاء رمز' }));
    expect(screen.getByText(/اختر نطاقًا واحدًا على الأقل/)).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'users:read' })).toBeChecked();
  });
});
