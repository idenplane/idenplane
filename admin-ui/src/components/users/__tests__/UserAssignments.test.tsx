import { expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import UserGroupsSection from '../UserGroupsSection';
import UserRolesSection from '../UserRolesSection';

const realm = '/admin/realms/acme';
const base = realm + '/users/u1';
const row = { id: 'reader-id', name: 'reader' };

it.each([false, true])(
  'assigns and confirms removing a role, including client roles (%s)',
  async (client) => {
    const path = base + '/role-mappings/' + (client ? 'clients/app' : 'realm');
    const added = vi.fn();
    const removed = vi.fn();
    server.use(
      http.get(realm + '/clients', () =>
        HttpResponse.json([{ id: 'db-app', clientId: 'app' }]),
      ),
      http.get(realm + '/roles', () => HttpResponse.json(client ? [] : [row])),
      http.get(realm + '/clients/app/roles', () => HttpResponse.json([row])),
      http.get(path, () =>
        HttpResponse.json(
          added.mock.calls.length && !removed.mock.calls.length ? [row] : [],
        ),
      ),
      http.get(base + '/role-mappings/realm', () => HttpResponse.json([])),
      http.post(path, async ({ request }) => {
        added(await request.json());
        return new HttpResponse(null, { status: 204 });
      }),
      http.delete(path, async ({ request }) => {
        removed(await request.json());
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    const { queryClient } = render(
      <UserRolesSection realmName="acme" userId="u1" />,
    );
    const key = ['roleUsers', 'acme', 'reader', 0];
    queryClient.setQueryData(key, { users: [], total: 0 });
    if (client)
      await user.selectOptions(await screen.findByLabelText('Client'), 'app');
    const picker = await screen.findByLabelText(
      client ? 'Add Client Role' : 'Add Role',
    );
    await user.selectOptions(picker, 'reader');
    await user.click(screen.getByRole('button', { name: 'Assign' }));
    await screen.findByText('Role assigned.');
    expect(added).toHaveBeenCalledWith({ roleNames: ['reader'] });
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(!client);
    await user.click(
      await screen.findByRole('button', { name: 'Remove reader' }),
    );
    expect(removed).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await screen.findByText('Role assignment removed.');
    expect(removed).toHaveBeenCalledWith({ roleNames: ['reader'] });
    expect(
      await screen.findByRole('option', { name: 'reader' }),
    ).toBeInTheDocument();
  },
);

it('distinguishes membership errors from an empty list, retains the selection on failure and refreshes effective roles', async () => {
  let assigned = false;
  server.use(
    http.get(base + '/groups', () => new HttpResponse(null, { status: 500 }), {
      once: true,
    }),
    http.get(base + '/groups', () => HttpResponse.json(assigned ? [row] : [])),
    http.get(realm + '/groups', () => HttpResponse.json([row])),
    http.put(
      base + '/groups/reader-id',
      () =>
        HttpResponse.json(
          { message: 'Group is managed externally' },
          { status: 400 },
        ),
      { once: true },
    ),
    http.put(base + '/groups/reader-id', () => {
      assigned = true;
      return new HttpResponse(null, { status: 204 });
    }),
    http.delete(base + '/groups/reader-id', () => {
      assigned = false;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const user = userEvent.setup();
  const { queryClient } = render(
    <UserGroupsSection realmName="acme" userId="u1" />,
  );
  const key = ['userEffectiveRoles', 'acme', 'u1'];
  queryClient.setQueryData(key, {});
  await screen.findByText('Failed to load group memberships.');
  expect(
    screen.queryByText('Not a member of any group.'),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  const group = await screen.findByLabelText('Add to Group');
  await user.selectOptions(group, 'reader-id');
  const add = screen.getByRole('button', { name: 'Add' });
  await user.click(add);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Group is managed externally',
  );
  expect(group).toHaveValue('reader-id');
  await user.click(add);
  await screen.findByText('User added to the group.');
  expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  await user.click(
    await screen.findByRole('button', { name: 'Remove from reader' }),
  );
  expect(assigned).toBe(true);
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Confirm',
    }),
  );
  await waitFor(() => expect(assigned).toBe(false));
  expect(
    await screen.findByText('User removed from the group.'),
  ).toBeInTheDocument();
});
