import { it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import SessionListPage from '../SessionListPage';

const path = '/admin/realms/acme/sessions';
it('retries a failed list, confirms revocation for a specific user and invalidates their sessions', async () => {
  const deleted = vi.fn();
  const session = {
    id: 'one',
    type: 'sso',
    username: 'alice',
    userId: 'a',
    createdAt: '2026-01-01T12:30:00Z',
    expiresAt: '2026-02-01T12:30:00Z',
  };
  server.use(
    http.get(path, () => new HttpResponse(null, { status: 500 }), {
      once: true,
    }),
    http.get(path, () =>
      HttpResponse.json(deleted.mock.calls.length ? [] : [session]),
    ),
    http.delete(path + '/one', ({ request }) => {
      deleted(new URL(request.url).searchParams.get('type'));
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { queryClient } = render(<SessionListPage />, {
    initialUrl: '/console/realms/acme/sessions',
    routePattern: '/console/realms/:name/sessions',
  });
  const user = userEvent.setup();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Failed to load sessions.',
  );
  expect(screen.queryByText('No active sessions.')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  const key = ['userSessions', 'acme', 'a'];
  queryClient.setQueryData(key, [session]);
  await user.click(
    await screen.findByRole('button', { name: 'Revoke session for alice' }),
  );
  expect(deleted).not.toHaveBeenCalled();
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent('SSO');
  expect(dialog).toHaveTextContent('alice');
  await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  await screen.findByText('Session revoked.');
  expect(await screen.findByText('No active sessions.')).toBeInTheDocument();
  expect(deleted).toHaveBeenCalledWith('sso');
  expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
});
