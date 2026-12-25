import { it, expect, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import UserSessionsSection from '../UserSessionsSection';

const base = '/admin/realms/acme/users/u1';
const session = {
  id: 's1',
  type: 'oauth',
  username: 'alice',
  userId: 'u1',
  createdAt: '2026-01-01T00:00:00Z',
  expiresAt: '2026-12-01T00:00:00Z',
};
const section = <UserSessionsSection realmName="acme" userId="u1" />;
function sessions(removed: () => boolean) {
  server.use(
    http.get(base + '/sessions', () =>
      HttpResponse.json(removed() ? [] : [session]),
    ),
    http.get(base + '/offline-sessions', () =>
      HttpResponse.json(
        removed()
          ? []
          : [
              {
                id: 'offline-id',
                sessionId: session.id,
                createdAt: session.createdAt,
                expiresAt: session.expiresAt,
              },
            ],
      ),
    ),
  );
}

it('confirms revoking all, keeps failures in the dialog and refreshes both session lists', async () => {
  let removed = false;
  sessions(() => removed);
  const pending = Promise.withResolvers<void>();
  const revoke = vi.fn(async () => {
    await pending.promise;
    return new HttpResponse(null, { status: 403 });
  });
  server.use(
    http.delete(base + '/sessions', revoke, { once: true }),
    http.delete(base + '/sessions', () => {
      removed = true;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  render(section);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Revoke All' }));
  const dialog = within(screen.getByRole('alertdialog'));
  expect(revoke).not.toHaveBeenCalled();
  const confirm = dialog.getByRole('button', { name: 'Confirm' });
  try {
    await user.dblClick(confirm);
    await waitFor(() => expect(revoke).toHaveBeenCalledOnce());
    expect(confirm).toBeDisabled();
  } finally {
    pending.resolve();
  }
  expect(await dialog.findByRole('alert')).toHaveTextContent(/admin role/i);
  await user.click(confirm);
  await screen.findByText('All sessions revoked.');
  expect(await screen.findByText('No active sessions.')).toBeInTheDocument();
  expect(await screen.findByText('No offline sessions.')).toBeInTheDocument();
});

it.each([
  ['OAuth', '/admin/realms/acme/sessions/s1', '?type=oauth'],
  ['s1…', base + '/offline-sessions/offline-id', ''],
])('revokes only the selected %s session', async (cell, path, search) => {
  sessions(() => false);
  const remove = vi.fn();
  server.use(
    http.delete(path, ({ request }) => {
      remove(new URL(request.url).search);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  render(section);
  const row = (await screen.findByText(cell)).closest('tr')!;
  await userEvent.click(within(row).getByRole('button', { name: 'Revoke' }));
  expect(remove).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  await screen.findByText('Session revoked.');
  expect(remove).toHaveBeenCalledWith(search);
});
