import { describe, it, expect } from 'vitest';
import { screen, within, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeRealm } from '../../../test/mocks/data';
import GeneralSettingsForm from '../GeneralSettingsForm';

describe('GeneralSettingsForm', () => {
  it('seeds fields from the realm prop', () => {
    render(
      <GeneralSettingsForm
        realm={makeRealm({
          displayName: 'My Realm',
          enabled: false,
          registrationAllowed: true,
        })}
      />,
    );
    expect(screen.getByDisplayValue('My Realm')).toBeInTheDocument();
    expect(screen.getByLabelText('Enabled')).not.toBeChecked();
    expect(screen.getByLabelText('User Registration')).toBeChecked();
  });

  it('submits only the general fields and shows a success banner', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );

    const user = userEvent.setup();
    render(
      <GeneralSettingsForm
        realm={makeRealm({
          name: 'my-realm',
          displayName: 'My Realm',
          enabled: true,
          registrationAllowed: false,
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: /save changes/i }));

    expect(
      await screen.findByText('Realm updated successfully.'),
    ).toBeInTheDocument();
    expect(capturedBody).toEqual({
      displayName: 'My Realm',
      enabled: true,
      registrationAllowed: false,
    });
  });

  it('preserves edits and focuses the rejected setting after a single in-flight request', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    server.use(
      http.put('/admin/realms/:name', async () => {
        calls++;
        await gate;
        return HttpResponse.json(
          {
            message: 'Display name rejected',
            fieldErrors: { displayName: ['required'] },
          },
          { status: 400 },
        );
      }),
    );
    render(<GeneralSettingsForm realm={makeRealm({ name: 'acme' })} />);
    const input = screen.getByLabelText('Display Name');
    const save = screen.getByRole('button', { name: 'Save Changes' });
    fireEvent.change(input, { target: { value: 'Draft' } });
    await waitFor(() => expect(save).toBeEnabled());
    try {
      fireEvent.submit(input.closest('form')!);
      fireEvent.submit(input.closest('form')!);
      await waitFor(() => expect(save).toHaveAttribute('aria-busy', 'true'));
    } finally {
      release();
    }
    expect(await screen.findByText('Display name rejected')).toBeVisible();
    expect(calls).toBe(1);
    expect(input).toHaveFocus();
    expect(input).toHaveValue('Draft');
    expect(input).toHaveAccessibleDescription('This field is required');
    expect(save).toBeEnabled();
  });

  it('retries an unavailable count without replacing the edited form', async () => {
    server.use(
      http.get(
        '/admin/realms/:name/clients',
        () => HttpResponse.json({}, { status: 500 }),
        { once: true },
      ),
      http.get('/admin/realms/:name/clients', () => HttpResponse.json([])),
    );
    render(<GeneralSettingsForm realm={makeRealm({ name: 'acme' })} />);
    const card = screen.getByRole('link', { name: 'Clients' }).parentElement!;
    const input = screen.getByLabelText('Display Name');
    fireEvent.change(input, { target: { value: 'Draft' } });
    expect(
      await within(card).findByText('Could not load the count.'),
    ).toBeVisible();
    await userEvent.click(
      within(card).getByRole('button', { name: 'Try again' }),
    );
    expect(await within(card).findByText('0')).toBeVisible();
    expect(input).toHaveValue('Draft');
  });
});
