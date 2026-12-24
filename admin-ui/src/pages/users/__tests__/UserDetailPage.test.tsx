import { describe, it, expect, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { render } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import { makeUser } from '../../../test/mocks/data';
import UserDetailPage from '../UserDetailPage';

const BASE = '/admin';

function mockUserSubResources() {
  server.use(
    http.get(`${BASE}/realms/:name/roles`, () => HttpResponse.json([])),
    http.get(`${BASE}/realms/:name/users/:id/role-mappings/realm`, () => HttpResponse.json([])),
    http.get(`${BASE}/realms/:name/clients`, () => HttpResponse.json([])),
    http.get(`${BASE}/realms/:name/users/:id/groups`, () => HttpResponse.json([])),
    http.get(`${BASE}/realms/:name/groups`, () => HttpResponse.json([])),
    http.get(`${BASE}/realms/:name/users/:id/sessions`, () => HttpResponse.json([])),
    http.get(`${BASE}/realms/:name/users/:id/offline-sessions`, () => HttpResponse.json([])),
    http.get(`${BASE}/realms/:name/users/:id/mfa/status`, () => HttpResponse.json({ enabled: false })),
  );
}

function renderPage(realm = 'test-realm', userId = 'user-1') {
  return render(
    <Routes>
      <Route path="/console/realms/:name/users/:id" element={<UserDetailPage />} />
      <Route path="/console/realms/:name/users" element={<h1>Users</h1>} />
    </Routes>,
    { initialUrl: `/console/realms/${realm}/users/${userId}` },
  );
}

describe('UserDetailPage', () => {
  it('renders the username heading and every section', async () => {
    mockUserSubResources();
    renderPage();

    expect(await screen.findByRole('heading', { name: 'testuser' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Profile' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Set Password' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Security' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Role Mappings' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Client Role Mappings' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Groups' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Active Sessions' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Offline Sessions' })).toBeInTheDocument();
  });

  it('seeds the profile form from the fetched user', async () => {
    mockUserSubResources();
    server.use(
      http.get(`${BASE}/realms/:name/users/:id`, () =>
        HttpResponse.json(makeUser({ id: 'user-1', username: 'testuser', email: 'seeded@example.com' })),
      ),
    );
    renderPage();

    await screen.findByRole('heading', { name: 'testuser' });
    expect(screen.getByLabelText('Email')).toHaveValue('seeded@example.com');
  });

  it('shows "No roles assigned." when the user has no realm roles', async () => {
    mockUserSubResources();
    renderPage();

    expect(await screen.findByText('No roles assigned.')).toBeInTheDocument();
  });

  it('shows "Not a member of any group." when the user has no groups', async () => {
    mockUserSubResources();
    renderPage();

    expect(await screen.findByText('Not a member of any group.')).toBeInTheDocument();
  });

  it('shows "No active sessions." and "No offline sessions." when there are none', async () => {
    mockUserSubResources();
    renderPage();

    expect(await screen.findByText('No active sessions.')).toBeInTheDocument();
    expect(await screen.findByText('No offline sessions.')).toBeInTheDocument();
  });

  it('opens the delete confirmation dialog', async () => {
    mockUserSubResources();
    const user = userEvent.setup();
    renderPage();

    await screen.findByRole('heading', { name: 'testuser' });
    await user.click(screen.getByRole('button', { name: 'Delete User' }));
    expect(await screen.findByText(/are you sure you want to delete user "testuser"/i)).toBeInTheDocument();
  });

  it('shows "Not configured" MFA status by default', async () => {
    mockUserSubResources();
    renderPage();

    expect(await screen.findByText('Not configured')).toBeInTheDocument();
  });

  it('shows "User not found." for a 404 response', async () => {
    mockUserSubResources();
    server.use(
      http.get(`${BASE}/realms/:name/users/:id`, () =>
        HttpResponse.json({ message: 'Not found' }, { status: 404 }),
      ),
    );
    renderPage();

    expect(await screen.findByText('User not found.')).toBeInTheDocument();
  });

  it('explains a failed load without claiming the user is missing and allows retry', async () => {
    mockUserSubResources();
    server.use(http.get('/admin/realms/:name/users/:id', () =>
      HttpResponse.json({ message: 'internal diagnostic' }, { status: 503 }), { once: true }));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load user.');
    expect(screen.queryByText(/not found|internal diagnostic/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'testuser' })).toBeInTheDocument();
  });

  it('shows just one deletion error inside the dialog and confirms a successful retry after navigation', async () => {
    mockUserSubResources();
    const request = Promise.withResolvers<void>();
    const remove = vi.fn(async () => {
      await request.promise;
      return HttpResponse.json({}, { status: 403 });
    });
    server.use(http.delete('/admin/realms/:name/users/:id', remove, { once: true }));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete User' }));
    const dialog = within(screen.getByRole('alertdialog'));
    const confirm = dialog.getByRole('button', { name: 'Confirm' });
    try {
      await userEvent.dblClick(confirm);
      await waitFor(() => expect(remove).toHaveBeenCalledOnce());
      expect(confirm).toHaveAttribute('aria-busy', 'true');
      expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
      await userEvent.keyboard('{Escape}');
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    } finally {
      request.resolve();
    }
    expect(await dialog.findByRole('alert')).toHaveTextContent(/admin role/i);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await userEvent.click(dialog.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByRole('heading', { name: 'Users' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('User deleted.');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('locks impersonation until the request settles and explains a refusal locally', async () => {
    mockUserSubResources();
    const request = Promise.withResolvers<void>();
    const impersonate = vi.fn(async () => {
      await request.promise;
      return HttpResponse.json({ message: 'Bearer sample-token' }, { status: 403 });
    });
    server.use(http.post('/admin/realms/:name/users/:id/impersonate', impersonate));
    renderPage();
    const button = await screen.findByRole('button', { name: 'Impersonate' });
    try {
      await userEvent.dblClick(button);
      await waitFor(() => expect(impersonate).toHaveBeenCalledOnce());
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('aria-busy', 'true');
    } finally {
      request.resolve();
    }
    expect(await screen.findByRole('alert')).toHaveTextContent(/admin role/i);
    expect(screen.queryByText(/sample-token/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
    expect(button).toBeEnabled();
    expect(impersonate).toHaveBeenCalledOnce();
  });

  it('keeps impersonation tokens out of notices and removes the result on close', async () => {
    mockUserSubResources();
    server.use(http.post('/admin/realms/:name/users/:id/impersonate', () =>
      HttpResponse.json({ accessToken: 'sample-access', refreshToken: 'sample-refresh', expiresIn: 120 })));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Impersonate' }));
    expect(await screen.findByText('sample-access')).toBeInTheDocument();
    expect(screen.getByText('sample-refresh')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
    for (const region of screen.getAllByRole('status')) expect(region).not.toHaveTextContent(/sample-/);
    await user.click(screen.getAllByRole('button', { name: 'Copy' })[0]);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    const clipboard = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('sample-refresh'));
    try {
      await user.click(screen.getAllByRole('button', { name: 'Copy' })[1]);
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(/could not copy/i);
      expect(alert).not.toHaveTextContent('sample-refresh');
    } finally {
      clipboard.mockRestore();
    }
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/sample-/)).not.toBeInTheDocument();
  });
});
