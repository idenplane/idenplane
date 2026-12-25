import { describe, it, expect } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeRealm, makeUser } from '../../../test/mocks/data';
import UserProfileSection from '../UserProfileSection';

function mockRealm(supportedLocales: string[], defaultLocale = 'en') {
  server.use(
    http.get('/admin/realms/:name', () =>
      HttpResponse.json(
        makeRealm({ name: 'acme', supportedLocales, defaultLocale }),
      ),
    ),
  );
}

describe('UserProfileSection', () => {
  it('requests verification of the saved email, without treating acceptance as proof of delivery', async () => {
    mockRealm(['en']);
    let requests = 0;
    server.use(
      http.post(
        '/admin/realms/acme/users/user-1/send-verification-email',
        () => {
          requests++;
          return HttpResponse.json({
            message:
              'If the account exists, a verification email has been sent.',
          });
        },
      ),
    );
    render(
      <UserProfileSection
        realmName="acme"
        userId="user-1"
        user={makeUser({ email: 'alice@example.org', emailVerified: false })}
      />,
    );
    const user = userEvent.setup();
    const send = screen.getByRole('button', {
      name: 'Send verification email',
    });
    const input = screen.getByLabelText('Email');
    await user.type(input, 'x');
    expect(send).toBeDisabled();
    await user.type(input, '{Backspace}');
    await user.click(send);
    expect(requests).toBe(0);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('alice@example.org');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Delivery is not confirmed.',
    );
    expect(requests).toBe(1);
    expect(screen.getByLabelText('Email Verified')).not.toBeChecked();
  });

  it('does not carry email verification over to a replacement address and focuses invalid fields', async () => {
    mockRealm(['en']);
    let body: unknown;
    server.use(
      http.put('/admin/realms/acme/users/user-1', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(
          {
            message: ['firstName must not contain HTML tags or angle brackets'],
          },
          { status: 400 },
        );
      }),
    );
    render(
      <UserProfileSection
        realmName="acme"
        userId="user-1"
        user={makeUser({ email: 'alice@example.org', emailVerified: true })}
      />,
    );
    const user = userEvent.setup();
    expect(
      screen.queryByRole('button', { name: 'Send verification email' }),
    ).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Email'), 'x');
    expect(screen.getByLabelText('Email Verified')).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    const firstName = screen.getByLabelText('First Name');
    await waitFor(() => expect(firstName).toHaveFocus());
    expect(firstName).toHaveAccessibleDescription(/angle brackets/);
    expect(body).toMatchObject({
      email: 'alice@example.orgx',
      emailVerified: false,
    });
  });

  it('confirms disabling an account and keeps profile edits on failure', async () => {
    mockRealm(['en']);
    server.use(
      http.put('/admin/realms/acme/users/user-1', () =>
        HttpResponse.json(
          { message: 'Account is managed externally' },
          { status: 400 },
        ),
      ),
    );
    render(
      <UserProfileSection
        realmName="acme"
        userId="user-1"
        user={makeUser({ enabled: true, email: null })}
      />,
    );
    const user = userEvent.setup();
    expect(
      screen.queryByRole('button', { name: 'Send verification email' }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('Enabled'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    const dialog = within(screen.getByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Confirm' }));
    await dialog.findByRole('alert');
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Account is managed externally',
    );
    expect(screen.getByLabelText('Enabled')).not.toBeChecked();
  });

  it("offers only the realm's supported locales", async () => {
    mockRealm(['en', 'ar', 'fr'], 'fr');
    render(
      <UserProfileSection realmName="acme" userId="user-1" user={makeUser()} />,
    );

    const select = await screen.findByLabelText('Language');
    await waitFor(() =>
      expect(
        within(select)
          .getAllByRole('option')
          .map((o) => o.getAttribute('value')),
      ).toEqual(['', 'en', 'fr', 'ar']),
    );
    expect(
      within(select).getByRole('option', { name: 'Realm default (fr)' }),
    ).toBeInTheDocument();
    expect(select).toHaveValue('');
  });

  it('offers every bundled language when the realm names none', async () => {
    mockRealm([]);
    render(
      <UserProfileSection realmName="acme" userId="user-1" user={makeUser()} />,
    );
    const select = await screen.findByLabelText('Language');
    await waitFor(() =>
      expect(within(select).getAllByRole('option')).toHaveLength(11),
    );
  });

  it('saves the chosen language, and an empty one to clear it', async () => {
    mockRealm(['en', 'ar']);
    const saved: Array<Record<string, unknown>> = [];
    server.use(
      http.put('/admin/realms/:name/users/:id', async ({ request }) => {
        saved.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(makeUser());
      }),
    );
    const user = userEvent.setup();
    render(
      <UserProfileSection
        realmName="acme"
        userId="user-1"
        user={makeUser({ locale: 'ar' })}
      />,
    );
    const select = await screen.findByLabelText('Language');
    expect(select).toHaveValue('ar');

    await user.selectOptions(select, 'en');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]['locale']).toBe('en');

    await user.selectOptions(select, '');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1]['locale']).toBe('');
  });

  it('sends explicit clears for an emptied email and names', async () => {
    mockRealm(['en']);
    let saved: unknown;
    server.use(
      http.put('/admin/realms/:name/users/:id', async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json(makeUser());
      }),
    );

    const user = userEvent.setup();
    render(
      <UserProfileSection
        realmName="acme"
        userId="user-1"
        user={makeUser({
          email: 'clear-me@example.com',
          emailVerified: true,
          firstName: 'First',
          lastName: 'Last',
        })}
      />,
    );
    await user.clear(await screen.findByLabelText('Email', { exact: true }));
    await user.clear(screen.getByLabelText('First Name', { exact: true }));
    await user.clear(screen.getByLabelText('Last Name', { exact: true }));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(saved).toMatchObject({
        email: null,
        emailVerified: false,
        firstName: null,
        lastName: null,
      }),
    );
  });

  it('keeps a saved language the realm no longer offers', async () => {
    mockRealm(['en']);
    render(
      <UserProfileSection
        realmName="acme"
        userId="user-1"
        user={makeUser({ locale: 'ja' })}
      />,
    );
    const select = await screen.findByLabelText('Language');
    await waitFor(() => expect(select).toHaveValue('ja'));
    expect(
      await within(select).findByRole('option', {
        name: /not offered by the realm/,
      }),
    ).toBeInTheDocument();
  });
});
