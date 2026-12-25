import { describe, it, expect } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeInitialAccessToken } from '../../../test/mocks/data';
import InitialAccessTokensPage from '../InitialAccessTokensPage';

function renderPage(realm = 'test-realm') {
  return render(<InitialAccessTokensPage />, {
    initialUrl: `/console/realms/${realm}/initial-access-tokens`,
    routePattern: '/console/realms/:name/initial-access-tokens',
  });
}

describe('InitialAccessTokensPage', () => {
  it('lists the tokens with their remaining registrations', async () => {
    renderPage();
    expect(await screen.findByText('3 of 5')).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
  });

  it('marks expired and used-up tokens', async () => {
    server.use(
      http.get('*/admin/realms/:name/clients-initial-access', () =>
        HttpResponse.json([
          makeInitialAccessToken({ id: 'a', expired: true }),
          makeInitialAccessToken({ id: 'b', remainingCount: 0 }),
        ]),
      ),
    );
    renderPage();
    expect(await screen.findByText('Expired')).toBeInTheDocument();
    expect(screen.getByText('Used up')).toBeInTheDocument();
  });

  it('creates a token and shows it once', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.post(
        '*/admin/realms/:name/clients-initial-access',
        async ({ request }) => {
          capturedBody = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json(
            {
              ...makeInitialAccessToken({ id: 'iat-new' }),
              token: 'iat-token-value',
            },
            { status: 201 },
          );
        },
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('3 of 5');

    await user.selectOptions(screen.getByLabelText('Expires after'), '7 days');
    const count = screen.getByLabelText('Registrations');
    await user.clear(count);
    await user.type(count, '10');
    await user.click(screen.getByRole('button', { name: 'Create token' }));

    expect(
      await screen.findByLabelText('New initial access token'),
    ).toHaveValue('iat-token-value');
    expect(screen.getByText(/it will not be shown again/i)).toBeInTheDocument();
    expect(capturedBody).toEqual({ expiration: 7 * 86400, count: 10 });

    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText('Copied')).toBeVisible();
    for (const live of screen.getAllByRole('status'))
      expect(live).not.toHaveTextContent('iat-token-value');
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Copied')).toBeNull();
    expect(
      screen.queryByLabelText('New initial access token'),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('iat-token-value')).not.toBeInTheDocument();
  });

  it('revokes a token after confirmation', async () => {
    let deletedId: string | null = null;
    server.use(
      http.delete(
        '*/admin/realms/:name/clients-initial-access/:id',
        ({ params }) => {
          deletedId = params.id as string;
          return new HttpResponse(null, { status: 204 });
        },
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('3 of 5');

    await user.click(screen.getByRole('button', { name: 'Revoke' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByText('Revoke initial access token'),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(deletedId).toBe('iat-1'));
    expect(
      await screen.findByText('Initial access token revoked.'),
    ).toBeVisible();
  });
});
