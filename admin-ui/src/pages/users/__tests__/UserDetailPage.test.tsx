import { afterEach, describe, it, expect } from 'vitest';
import { http, HttpResponse } from 'msw';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import { makeUser } from '../../../test/mocks/data';
import { mockMe, SignedIn } from '../../../test/signedIn';
import type { AdminMe } from '../../../api/adminAccess';
import { impersonateUser } from '../../../api/users';
import { setLanguage } from '../../../i18n';
import { resetI18nForTests } from '../../../i18n/core';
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
    http.get(`${BASE}/realms/:name/impersonation/users/:id`, () => HttpResponse.json([])),
    http.get(`${BASE}/realms/:name/users/:id/mfa/status`, () => HttpResponse.json({ enabled: false })),
  );
}

function renderPage(me: Partial<AdminMe> = { roles: ['super-admin'] }) {
  mockMe(me);
  return render(<SignedIn><UserDetailPage /></SignedIn>, {
    initialUrl: '/console/realms/test-realm/users/user-1',
    routePattern: '/console/realms/:name/users/:id',
  });
}

describe('UserDetailPage impersonation', () => {
  afterEach(resetI18nForTests);

  const realm = '/admin/realms/test-realm';
  const start = `${realm}/users/user-1/impersonate`;
  const list = `${realm}/impersonation/users/user-1`;
  const end = `${realm}/impersonation/end`;
  const tokens = {
    access_token: 'sample-access',
    refresh_token: 'sample-refresh',
    token_type: 'Bearer',
    expires_in: 1800,
    impersonation_session_id: 'imp-123',
  };
  const existing = {
    impersonationSessionId: 'imp-existing',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  };

  async function startSession(user: ReturnType<typeof userEvent.setup>) {
    const button = await screen.findByRole('button', { name: 'Impersonate' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
  }

  it('maps all the token response fields, including the separate impersonation ID', async () => {
    server.use(http.post(start, () => HttpResponse.json(tokens)));
    expect(await impersonateUser('test-realm', 'user-1')).toEqual({
      accessToken: 'sample-access',
      refreshToken: 'sample-refresh',
      tokenType: 'Bearer',
      expiresIn: 1800,
      impersonationSessionId: 'imp-123',
    });
  });

  it('confirms before ending, prevents repeat requests, then clears the matching tokens and refreshes sessions', async () => {
    mockUserSubResources();
    const requests: unknown[] = [];
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    let sessionReads = 0;
    server.use(
      http.post(start, () => HttpResponse.json(tokens)),
      http.get(`${realm}/users/user-1/sessions`, () => {
        sessionReads++;
        return HttpResponse.json([]);
      }),
      http.post(end, async ({ request }) => {
        requests.push(await request.json());
        await pending;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    const { queryClient } = renderPage();
    await startSession(user);
    expect(await screen.findByText('sample-access')).toBeInTheDocument();
    expect(screen.getByText('sample-refresh')).toBeInTheDocument();
    expect(screen.getByText(/They expire in/)).toHaveTextContent(/30 min/);
    expect(queryClient.getQueryData(['impersonations', 'test-realm', 'user-1', 'sample-admin'])).toEqual([
      { impersonationSessionId: 'imp-123', createdAt: expect.any(String), expiresAt: expect.any(String) },
    ]);
    await user.click(screen.getByRole('button', { name: 'End impersonation' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('testuser');
    expect(dialog).toHaveTextContent('imp-123');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(requests).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'End impersonation' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'End impersonation' }));
    expect(await screen.findByRole('button', { name: 'Ending impersonation...' })).toBeDisabled();
    await waitFor(() => expect(requests).toEqual([{ impersonationSessionId: 'imp-123' }]));
    finish();
    expect(await screen.findByText('Impersonation ended.')).toBeInTheDocument();
    expect(screen.queryByText('sample-access')).not.toBeInTheDocument();
    expect(screen.queryByText('sample-refresh')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End impersonation' })).not.toBeInTheDocument();
    await waitFor(() => expect(sessionReads).toBe(3));
  });

  it('keeps the session available when the admin dismisses the tokens', async () => {
    mockUserSubResources();
    server.use(http.post(start, () => HttpResponse.json(tokens)));
    const user = userEvent.setup();
    renderPage({ roles: ['realm-admin'], managedRealms: ['test-realm'] });
    await startSession(user);
    await screen.findByText('sample-access');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('sample-access')).not.toBeInTheDocument();
    expect(screen.getByText('imp-123')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End impersonation' })).toBeEnabled();
  });

  it('loads earlier sessions, keeps a failed end retryable and removes only the selected session', async () => {
    mockUserSubResources();
    const requests: unknown[] = [];
    server.use(
      http.get(list, () => HttpResponse.json([existing, { ...existing, impersonationSessionId: 'imp-second' }])),
      http.post(end, async ({ request }) => {
        requests.push(await request.json());
        return new HttpResponse(null, { status: requests.length === 1 ? 500 : 204 });
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('imp-second');
    const confirmEnd = async () => {
      await user.click(screen.getAllByRole('button', { name: 'End impersonation' })[1]);
      await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'End impersonation' }));
    };
    await confirmEnd();
    expect(await screen.findByText(/Failed to end impersonation/)).toBeInTheDocument();
    expect(screen.getByText('imp-second')).toBeInTheDocument();
    await confirmEnd();
    await screen.findByText('Impersonation ended.');
    expect(screen.getByText('imp-existing')).toBeInTheDocument();
    expect(screen.queryByText('imp-second')).not.toBeInTheDocument();
    expect(requests).toEqual([{ impersonationSessionId: 'imp-second' }, { impersonationSessionId: 'imp-second' }]);
  });

  it('reports a failed lookup separately from a failed start', async () => {
    mockUserSubResources();
    server.use(
      http.get(list, () => new HttpResponse(null, { status: 500 })),
      http.post(start, () => new HttpResponse(null, { status: 400 })),
    );
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('Failed to load active impersonations.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Impersonate' }));
    expect(await screen.findByText(/Failed to impersonate user/)).toBeInTheDocument();
  });

  it('confirms and ends an existing session in Arabic, keeping the ID left-to-right', async () => {
    await setLanguage('ar');
    mockUserSubResources();
    server.use(
      http.get(list, () => HttpResponse.json([existing])),
      http.post(end, () => new HttpResponse(null, { status: 204 })),
    );
    const user = userEvent.setup();
    renderPage();
    const button = { name: 'إنهاء انتحال الهوية' };
    await user.click(await screen.findByRole('button', button));
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByText('imp-existing')).toHaveAttribute('dir', 'ltr');
    await user.click(dialog.getByRole('button', button));
    expect(await screen.findByText('تم إنهاء انتحال الهوية.')).toBeInTheDocument();
  });

  it.each(['view-only', 'api-key'])('hides impersonation actions for %s', async (kind) => {
    mockUserSubResources();
    let requests = 0;
    server.use(http.get(list, () => {
      requests++;
      return HttpResponse.json([existing]);
    }));
    renderPage(kind === 'api-key' ? { kind, roles: ['super-admin'] } : { roles: ['view-only'] });
    await screen.findByRole('heading', { name: 'testuser' });
    expect(screen.queryByRole('button', { name: 'Impersonate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End impersonation' })).not.toBeInTheDocument();
    expect(requests).toBe(0);
  });
});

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
});
