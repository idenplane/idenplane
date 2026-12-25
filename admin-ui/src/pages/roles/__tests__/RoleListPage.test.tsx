import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import { mockMe, SignedIn } from '../../../test/signedIn';
import RoleListPage from '../RoleListPage';

const base = '/admin/realms/acme/roles';
const role = {
  id: 'r1',
  name: 'ops#/reader',
  createdAt: '2026-05-02T00:00:00Z',
  requireMfa: true,
};
const options = {
  initialUrl: '/console/realms/acme/roles',
  routePattern: '/console/realms/:name/roles',
};
function mockRoles() {
  server.use(http.get(base, () => HttpResponse.json([role])));
}

describe('Realm roles', () => {
  it('loads only direct users on demand with an encoded role name, paging and user links', async () => {
    mockRoles();
    mockMe({ roles: ['view-only'] });
    const requests: URL[] = [];
    server.use(
      http.get(base + '/:role/users', ({ request }) => {
        const url = new URL(request.url);
        requests.push(url);
        return HttpResponse.json({
          users: [
            {
              id: 'user-1',
              username:
                url.searchParams.get('first') === '0' ? 'First' : 'Last',
            },
          ],
          total: 21,
        });
      }),
    );
    const user = userEvent.setup();
    render(
      <SignedIn>
        <RoleListPage />
      </SignedIn>,
      options,
    );
    const button = await screen.findByRole('button', { name: 'Direct users' });
    expect(requests).toHaveLength(0);
    await user.click(button);
    expect(await screen.findByRole('link', { name: 'First' })).toHaveAttribute(
      'href',
      '/console/realms/acme/users/user-1',
    );
    expect(requests[0].pathname).toBe(base + '/ops%23%2Freader/users');
    expect(Object.fromEntries(requests[0].searchParams)).toEqual({
      first: '0',
      max: '20',
      effective: 'false',
    });
    expect(
      screen.queryByRole('button', { name: 'Delete' }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(
      await screen.findByRole('link', { name: 'Last' }),
    ).toBeInTheDocument();
    expect(requests[1].searchParams.get('first')).toBe('20');
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  it('distinguishes missing data from a refusal and retries the role holders query', async () => {
    mockRoles();
    server.use(
      http.get(
        base + '/:role/users',
        () => new HttpResponse(null, { status: 403 }),
        { once: true },
      ),
      http.get(base + '/:role/users', () =>
        HttpResponse.json({ users: [], total: 0 }),
      ),
    );
    render(<RoleListPage />, options);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Direct users' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to load direct users.',
    );
    expect(
      screen.queryByText('No users hold this role directly.'),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByText('No users hold this role directly.'),
    ).toBeInTheDocument();
  });

  it('focuses an invalid name on create, keeps the draft and announces success on retry', async () => {
    mockRoles();
    server.use(
      http.post(
        base,
        () =>
          HttpResponse.json(
            { message: ['name must not contain HTML tags or angle brackets'] },
            { status: 400 },
          ),
        { once: true },
      ),
      http.post(base, () => HttpResponse.json(role)),
    );
    const user = userEvent.setup();
    render(<RoleListPage />, options);
    await user.click(
      await screen.findByRole('button', { name: 'Create Role' }),
    );
    const name = screen.getByLabelText('Role Name');
    await user.type(name, '<ops>');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(name).toHaveFocus());
    expect(name).toHaveAccessibleDescription(/angle brackets/);
    expect(name).toHaveValue('<ops>');
    await user.clear(name);
    await user.type(name, 'ops');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Role created.')).toBeInTheDocument();
    expect(name).not.toBeInTheDocument();
  });

  it('confirms a change to role MFA and keeps a delete failure inside the dialog', async () => {
    mockRoles();
    const update = vi.fn();
    server.use(
      http.patch(base + '/:role', async ({ request }) => {
        update(await request.json());
        return HttpResponse.json(role);
      }),
      http.delete(
        base + '/:role',
        () => new HttpResponse(null, { status: 403 }),
      ),
    );
    const user = userEvent.setup();
    render(<RoleListPage />, options);
    await user.click(
      await screen.findByRole('checkbox', { name: /Require MFA for/ }),
    );
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Stop requiring MFA',
    );
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(
      await screen.findByText('Role MFA requirement updated.'),
    ).toBeInTheDocument();
    expect(update).toHaveBeenCalledWith({ requireMfa: false });
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = within(screen.getByRole('alertdialog'));
    await user.click(dialog.getByRole('button', { name: 'Confirm' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(/admin role/i);
  });
});
