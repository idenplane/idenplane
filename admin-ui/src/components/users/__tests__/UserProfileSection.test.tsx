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

describe('UserProfileSection: language', () => {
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
