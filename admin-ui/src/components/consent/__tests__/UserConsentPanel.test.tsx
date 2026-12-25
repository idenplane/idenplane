import { describe, it, expect } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { mockMe, SignedIn } from '../../../test/signedIn';
import { render } from '../../../test/utils';
import UserConsentPanel from '../UserConsentPanel';

describe('UserConsentPanel', () => {
  const renderPanel = () =>
    render(
      <UserConsentPanel
        realmName="test-realm"
        userId="user-1"
        username="alice"
      />,
    );

  it('renders current consents with client name and scopes', async () => {
    renderPanel();
    await screen.findByText('Test Client');
    // scopes render as chips
    expect(screen.getByText('openid')).toBeInTheDocument();
    expect(screen.getByText('profile')).toBeInTheDocument();
    // no fictional "Invalid Date" / "undefined" leaks
    expect(screen.queryByText(/invalid date/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/undefined/i)).not.toBeInTheDocument();
  });

  it('renders consent history with action, client and scopes', async () => {
    renderPanel();
    // switch to the history tab
    const historyTab = await screen.findByRole('button', {
      name: /consent history/i,
    });
    await userEvent.click(historyTab);
    await screen.findByText('Granted');
    expect(screen.getByText('openid, profile')).toBeInTheDocument();
    // pagination summary uses the real total
    expect(screen.getByText(/of 1 entries/i)).toBeInTheDocument();
  });

  const path = '/admin/realms/test-realm/users/user-1/consents';
  it.each([true, false])(
    'confirms and revokes the selected scope of consent (all=%s), refreshing history',
    async (all) => {
      const requests: string[] = [];
      let reads = 0;
      const grant = {
        id: 'uc1',
        clientId: 'client-1',
        clientName: 'Test Client',
        scopes: ['openid'],
        createdAt: '2026-01-01T00:00:00Z',
      };
      server.use(
        http.get(path, () => HttpResponse.json(requests.length ? [] : [grant])),
        http.get(path + '/history', () => {
          reads++;
          return HttpResponse.json({
            history: [],
            total: 0,
            page: 1,
            pageSize: 20,
          });
        }),
        http.delete(path + '/:client?', ({ request }) => {
          requests.push(new URL(request.url).pathname);
          return HttpResponse.json({ revoked: 1 });
        }),
      );
      const user = userEvent.setup();
      renderPanel();
      await screen.findByText('Test Client');
      await user.click(screen.getByRole('button', { name: 'Consent History' }));
      await screen.findByText('No consent history');
      await user.click(
        screen.getByRole('button', { name: /Current Consents/ }),
      );
      await user.click(
        screen.getByRole('button', {
          name: all ? 'Revoke all consents' : 'Revoke consent for Test Client',
        }),
      );
      const dialog = screen.getByRole('alertdialog');
      expect(requests).toHaveLength(0);
      expect(dialog).toHaveTextContent('alice');
      if (!all) expect(dialog).toHaveTextContent('Test Client');
      await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
      await screen.findByText(all ? '1 consent revoked.' : 'Consent revoked.');
      expect(requests).toEqual([all ? path : path + '/client-1']);
      expect(await screen.findByText('No consents found')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Consent History' }));
      await waitFor(() => expect(reads).toBe(2));
    },
  );

  it('distinguishes an already absent consent from a successful revocation', async () => {
    server.use(
      http.delete(path + '/client-1', () => HttpResponse.json({ revoked: 0 })),
    );
    renderPanel();
    await userEvent.click(
      await screen.findByRole('button', {
        name: 'Revoke consent for Test Client',
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(
      await screen.findByText(/no matching consent left/i),
    ).toBeInTheDocument();
    expect(screen.queryByText('Consent revoked.')).not.toBeInTheDocument();
  });

  it('keeps the history tab usable when grants fail and hides revocation for readers', async () => {
    mockMe({ roles: ['view-only'] });
    server.use(
      http.get(path, () => new HttpResponse(null, { status: 500 }), {
        once: true,
      }),
    );
    render(
      <SignedIn>
        <UserConsentPanel
          realmName="test-realm"
          userId="user-1"
          username="alice"
        />
      </SignedIn>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to load current consents.',
    );
    expect(screen.queryByText('No consents found')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('Test Client');
    expect(
      screen.queryByRole('button', { name: /revoke/i }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'Consent History' }),
    );
    expect(await screen.findByText('Granted')).toBeInTheDocument();
  });
});
