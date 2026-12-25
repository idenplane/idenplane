import { it, expect } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import RegistrationFieldsPage from '../RegistrationFieldsPage';
import RegistrationSettingsPage from '../RegistrationSettingsPage';
import PendingRegistrationsPage from '../PendingRegistrationsPage';
import { makeRealm } from '../../../test/mocks/data';

const options = {
  initialUrl: '/console/realms/test-realm/registration-fields',
  routePattern: '/console/realms/:name/registration-fields',
};

it('displays the server reason and focuses the rejected field without losing values or double posting', async () => {
  const url = '/realms/:name/registration/admin/fields';
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get(url, () => HttpResponse.json([])),
    http.post(url, async () => {
      calls++;
      await gate;
      return HttpResponse.json(
        { message: ['displayName must not be empty'] },
        { status: 400 },
      );
    }),
  );
  render(<RegistrationFieldsPage />, options);
  fireEvent.click(await screen.findByRole('button', { name: 'Add Field' }));
  const field = screen.getByLabelText('Display Name');
  fireEvent.change(field, { target: { value: 'Team' } });
  fireEvent.change(screen.getByLabelText('Field Name'), {
    target: { value: 'team' },
  });
  const form = field.closest('form')!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled(),
  );
  release();
  await within(form).findByText('displayName must not be empty');
  expect(calls).toBe(1);
  expect(field).toHaveFocus();
  expect(field).toHaveValue('Team');
  expect(field).toHaveAttribute('aria-invalid', 'true');
  expect(field).toHaveAccessibleDescription();
  fireEvent.change(screen.getByLabelText('Type'), {
    target: { value: 'password' },
  });
  expect(screen.getByLabelText('Default Value')).toBeDisabled();
});

it('shows a retry instead of editable registration defaults and restores the privacy URL', async () => {
  let failed = true;
  server.use(
    http.get('/admin/realms/:name', () =>
      failed
        ? HttpResponse.json({}, { status: 503 })
        : HttpResponse.json(
            makeRealm({ privacyPolicyUrl: 'https://example.org/privacy' }),
          ),
    ),
  );
  render(<RegistrationSettingsPage />, options);
  const retry = await screen.findByRole('button', { name: 'Try again' });
  expect(screen.queryByLabelText('Privacy Policy URL')).toBeNull();
  failed = false;
  fireEvent.click(retry);
  expect(await screen.findByLabelText('Privacy Policy URL')).toHaveValue(
    'https://example.org/privacy',
  );
});

it('requires confirmation for approval and keeps a failed rejection in its dialog', async () => {
  const url = '/realms/:name/registration';
  const users = [{ id: 'one', username: 'alice', createdAt: '2026-01-01' }];
  let approvals = 0;
  server.use(
    http.get(url + '/pending', () => HttpResponse.json({ users, total: 1 })),
    http.post(url + '/reject/one', () =>
      HttpResponse.json({}, { status: 409 }),
    ),
    http.post(url + '/approve/one', () => {
      approvals++;
      return HttpResponse.json({ success: true });
    }),
  );
  render(<PendingRegistrationsPage />, options);
  fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
  const dialog = within(screen.getByRole('alertdialog'));
  fireEvent.click(dialog.getByRole('button', { name: 'Reject' }));
  await dialog.findByText(/conflicts with existing data/);
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  expect(approvals).toBe(0);
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Approve',
    }),
  );
  await screen.findByText('Registration approved.');
  expect(approvals).toBe(1);
});
it('never echoes CAPTCHA credentials into a failure and clears them on success', async () => {
  const url = '/admin/realms/:name';
  const value = 'private.value.for.test';
  const realm = makeRealm({
    captchaEnabled: true,
    captchaProvider: 'recaptcha',
  });
  let fail = true;
  server.use(
    http.get(url, () => HttpResponse.json(realm)),
    http.put(url, () =>
      fail
        ? HttpResponse.json({ message: 'Rejected ' + value }, { status: 400 })
        : HttpResponse.json(realm),
    ),
  );
  render(<RegistrationSettingsPage />, options);
  const field = await screen.findByLabelText('Secret Key');
  fireEvent.change(field, { target: { value } });
  const form = field.closest('form')!;
  fireEvent.submit(form);
  await within(form).findByRole('alert');
  expect(document.body.textContent).not.toContain(value);
  expect(field).toHaveValue(value);
  fail = false;
  fireEvent.submit(form);
  await screen.findByText('Registration settings saved.');
  expect(field).toHaveValue('');
});
