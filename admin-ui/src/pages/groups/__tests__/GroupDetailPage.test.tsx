import { it, expect } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { Routes, Route } from 'react-router';
import GroupCreatePage from '../GroupCreatePage';
import GroupListPage from '../GroupListPage';
import GroupDetailPage from '../GroupDetailPage';

it('derives the path and confirms membership removal before updating the list', async () => {
  const url = '/admin/realms/:name/groups';
  const group = { id: 'g1', name: 'Team', parentId: 'parent' };
  let removed = false;
  server.use(
    http.get(url, () =>
      HttpResponse.json([group, { id: 'parent', name: 'HQ' }]),
    ),
    http.get(url + '/g1', () => HttpResponse.json(group)),
    http.get(url + '/g1/members', () =>
      HttpResponse.json(removed ? [] : [{ id: 'u1', username: 'Alice' }]),
    ),
    http.delete('/admin/realms/:name/users/u1/groups/g1', () => {
      removed = true;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  render(<GroupDetailPage />, {
    initialUrl: '/console/realms/test-realm/groups/g1',
    routePattern: '/console/realms/:name/groups/:groupId',
  });
  await screen.findByText('/HQ/Team');
  fireEvent.click(screen.getByRole('button', { name: 'Members' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  expect(removed).toBe(false);
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Remove',
    }),
  );
  await waitFor(() => expect(removed).toBe(true));
  await screen.findByText('Member removed.');
  await screen.findByText('No members in this group.');
});
it('keeps a failed role assignment beside the picker, then refreshes after a confirmed removal', async () => {
  const url = '/admin/realms/:name/groups';
  const group = { id: 'g1', name: 'Team' };
  const role = { id: 'one', name: 'Reader' };
  const roles = url + '/g1/role-mappings';
  let assigned = false;
  let fail = true;
  server.use(
    http.get(url, () => HttpResponse.json([group])),
    http.get(url + '/g1', () => HttpResponse.json(group)),
    http.get('/admin/realms/:name/roles', () => HttpResponse.json([role])),
    http.get(roles, () => HttpResponse.json(assigned ? [role] : [])),
    http.post(roles, () => {
      if (fail)
        return HttpResponse.json(
          { message: ['roleNames[0] must not be empty'] },
          { status: 400 },
        );
      assigned = true;
      return new HttpResponse(null, { status: 204 });
    }),
    http.delete(roles, () => {
      assigned = false;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  render(<GroupDetailPage />, {
    initialUrl: '/console/realms/test-realm/groups/g1',
    routePattern: '/console/realms/:name/groups/:groupId',
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Role Mappings' }));
  await screen.findByRole('option', { name: 'Reader' });
  const picker = screen.getByLabelText('Add Role');
  fireEvent.change(picker, { target: { value: 'Reader' } });
  fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
  await screen.findByText('roleNames[0] must not be empty');
  expect(picker).toHaveValue('Reader');
  expect(picker).toHaveFocus();
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
  await screen.findByText('Role assigned.');
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Reader' }));
  expect(assigned).toBe(true);
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Remove',
    }),
  );
  await screen.findByText('Role removed.');
  await screen.findByRole('option', { name: 'Reader' });
});

it('keeps the creation notice after navigating to the refreshed list', async () => {
  const url = '/admin/realms/:name/groups';
  const group = { id: 'g1', name: 'Products' };
  let saved = false;
  server.use(
    http.get(url, () => HttpResponse.json(saved ? [group] : [])),
    http.post(url, () => {
      saved = true;
      return HttpResponse.json(group, { status: 201 });
    }),
  );
  render(
    <Routes>
      <Route path="create" element={<GroupCreatePage />} />
      <Route index element={<GroupListPage />} />
    </Routes>,
    {
      initialUrl: '/console/realms/test-realm/groups/create',
      routePattern: '/console/realms/:name/groups/*',
    },
  );
  fireEvent.change(await screen.findByLabelText(/Group Name/), {
    target: { value: group.name },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  await screen.findByRole('link', { name: group.name });
  expect(screen.getByText('Group created.')).toBeInTheDocument();
});
