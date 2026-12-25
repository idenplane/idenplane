import { afterEach, describe, it, expect, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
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
    http.get(`${BASE}/realms/:name/custom-attributes`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${BASE}/realms/:name/roles`, () => HttpResponse.json([])),
    http.get(`${BASE}/realms/:name/users/:id/role-mappings/realm`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${BASE}/realms/:name/clients`, () => HttpResponse.json([])),
    http.get(`${BASE}/realms/:name/users/:id/groups`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${BASE}/realms/:name/groups`, () => HttpResponse.json([])),
    http.get(`${BASE}/realms/:name/users/:id/sessions`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${BASE}/realms/:name/users/:id/offline-sessions`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${BASE}/realms/:name/impersonation/users/:id`, () =>
      HttpResponse.json([]),
    ),
    http.get(`${BASE}/realms/:name/users/:id/mfa/status`, () =>
      HttpResponse.json({ enabled: false }),
    ),
  );
}

function renderPage(realm = 'test-realm', userId = 'user-1') {
  return render(
    <Routes>
      <Route
        path="/console/realms/:name/users/:id"
        element={<UserDetailPage />}
      />
      <Route path="/console/realms/:name/users" element={<h1>Users</h1>} />
    </Routes>,
    { initialUrl: `/console/realms/${realm}/users/${userId}` },
  );
}

function renderSignedIn(me: Partial<AdminMe> = { roles: ['super-admin'] }) {
  mockMe(me);
  return render(
    <SignedIn>
      <UserDetailPage />
    </SignedIn>,
    {
      initialUrl: '/console/realms/test-realm/users/user-1',
      routePattern: '/console/realms/:name/users/:id',
    },
  );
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
    const button = await screen.findByRole(
      'button',
      { name: 'Impersonate' },
      { timeout: 5000 },
    );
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
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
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
    const { queryClient } = renderSignedIn();
    await startSession(user);
    expect(await screen.findByText('sample-access')).toBeInTheDocument();
    expect(screen.getByText('sample-refresh')).toBeInTheDocument();
    expect(screen.getByText(/They expire in/)).toHaveTextContent(/30 min/);
    expect(
      queryClient.getQueryData([
        'impersonations',
        'test-realm',
        'user-1',
        'sample-admin',
      ]),
    ).toEqual([
      {
        impersonationSessionId: 'imp-123',
        createdAt: expect.any(String),
        expiresAt: expect.any(String),
      },
    ]);
    await user.click(screen.getByRole('button', { name: 'End impersonation' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('testuser');
    expect(dialog).toHaveTextContent('imp-123');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(requests).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'End impersonation' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'End impersonation',
      }),
    );
    expect(
      await screen.findByRole('button', { name: 'Ending impersonation...' }),
    ).toBeDisabled();
    await waitFor(() =>
      expect(requests).toEqual([{ impersonationSessionId: 'imp-123' }]),
    );
    finish();
    expect(await screen.findByText('Impersonation ended.')).toBeInTheDocument();
    expect(screen.queryByText('sample-access')).not.toBeInTheDocument();
    expect(screen.queryByText('sample-refresh')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'End impersonation' }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(sessionReads).toBe(3));
  });

  it('keeps the session available when the admin dismisses the tokens', async () => {
    mockUserSubResources();
    server.use(http.post(start, () => HttpResponse.json(tokens)));
    const user = userEvent.setup();
    renderSignedIn({ roles: ['realm-admin'], managedRealms: ['test-realm'] });
    await startSession(user);
    await screen.findByText('sample-access');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('sample-access')).not.toBeInTheDocument();
    expect(screen.getByText('imp-123')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'End impersonation' }),
    ).toBeEnabled();
  });

  it('loads earlier sessions, keeps a failed end retryable and removes only the selected session', async () => {
    mockUserSubResources();
    const requests: unknown[] = [];
    server.use(
      http.get(list, () =>
        HttpResponse.json([
          existing,
          { ...existing, impersonationSessionId: 'imp-second' },
        ]),
      ),
      http.post(end, async ({ request }) => {
        requests.push(await request.json());
        return new HttpResponse(null, {
          status: requests.length === 1 ? 500 : 204,
        });
      }),
    );
    const user = userEvent.setup();
    renderSignedIn();
    await screen.findByText('imp-second');
    const confirmEnd = async () => {
      await user.click(
        screen.getAllByRole('button', { name: 'End impersonation' })[1],
      );
      await user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'End impersonation',
        }),
      );
    };
    await confirmEnd();
    const dialog = within(screen.getByRole('alertdialog'));
    expect(await dialog.findByRole('alert')).toHaveTextContent(
      /server returned an error/i,
    );
    expect(dialog.getByText('imp-second')).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'End impersonation' }));
    await screen.findByText('Impersonation ended.');
    expect(screen.getByText('imp-existing')).toBeInTheDocument();
    expect(screen.queryByText('imp-second')).not.toBeInTheDocument();
    expect(requests).toEqual([
      { impersonationSessionId: 'imp-second' },
      { impersonationSessionId: 'imp-second' },
    ]);
  });

  it('reports a failed lookup separately from a failed start', async () => {
    mockUserSubResources();
    server.use(
      http.get(list, () => new HttpResponse(null, { status: 500 })),
      http.post(start, () => new HttpResponse(null, { status: 400 })),
    );
    const user = userEvent.setup();
    renderSignedIn();
    expect(
      await screen.findByText('Failed to load active impersonations.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Impersonate' }));
    expect(
      await screen.findByText(/Failed to impersonate user/),
    ).toBeInTheDocument();
  });

  it('confirms and ends an existing session in Arabic, keeping the ID left-to-right', async () => {
    await setLanguage('ar');
    mockUserSubResources();
    server.use(
      http.get(list, () => HttpResponse.json([existing])),
      http.post(end, () => new HttpResponse(null, { status: 204 })),
    );
    const user = userEvent.setup();
    renderSignedIn();
    const button = { name: 'إنهاء انتحال الهوية' };
    await user.click(await screen.findByRole('button', button));
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByText('imp-existing')).toHaveAttribute('dir', 'ltr');
    await user.click(dialog.getByRole('button', button));
    expect(
      await screen.findByText('تم إنهاء انتحال الهوية.'),
    ).toBeInTheDocument();
  });

  it.each(['view-only', 'api-key'])(
    'hides impersonation actions for %s',
    async (kind) => {
      mockUserSubResources();
      let requests = 0;
      server.use(
        http.get(list, () => {
          requests++;
          return HttpResponse.json([existing]);
        }),
      );
      renderSignedIn(
        kind === 'api-key'
          ? { kind, roles: ['super-admin'] }
          : { roles: ['view-only'] },
      );
      await screen.findByRole('heading', { name: 'testuser' });
      expect(
        screen.queryByRole('button', { name: 'Impersonate' }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'End impersonation' }),
      ).not.toBeInTheDocument();
      expect(requests).toBe(0);
    },
  );
});

describe('UserDetailPage', () => {
  it('renders the username heading and every section', async () => {
    mockUserSubResources();
    renderPage();

    expect(
      await screen.findByRole('heading', { name: 'testuser' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Profile' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Custom Attributes' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'User Consents' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Set Password' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Security' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Role Mappings' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Client Role Mappings' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Groups' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Active Sessions' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Offline Sessions' }),
    ).toBeInTheDocument();
  });

  it('seeds the profile form from the fetched user', async () => {
    mockUserSubResources();
    server.use(
      http.get(`${BASE}/realms/:name/users/:id`, () =>
        HttpResponse.json(
          makeUser({
            id: 'user-1',
            username: 'testuser',
            email: 'seeded@example.com',
          }),
        ),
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

    expect(
      await screen.findByText('Not a member of any group.'),
    ).toBeInTheDocument();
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
    expect(
      await screen.findByText(
        /are you sure you want to delete user "testuser"/i,
      ),
    ).toBeInTheDocument();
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
    server.use(
      http.get(
        '/admin/realms/:name/users/:id',
        () =>
          HttpResponse.json(
            { message: 'internal diagnostic' },
            { status: 503 },
          ),
        { once: true },
      ),
    );
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to load user.',
    );
    expect(
      screen.queryByText(/not found|internal diagnostic/i),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { name: 'testuser' }),
    ).toBeInTheDocument();
  });

  it('shows just one deletion error inside the dialog and confirms a successful retry after navigation', async () => {
    mockUserSubResources();
    const request = Promise.withResolvers<void>();
    const remove = vi.fn(async () => {
      await request.promise;
      return HttpResponse.json({}, { status: 403 });
    });
    server.use(
      http.delete('/admin/realms/:name/users/:id', remove, { once: true }),
    );
    renderPage();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Delete User' }),
    );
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
    expect(
      await screen.findByRole('heading', { name: 'Users' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('User deleted.');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('locks impersonation until the request settles and explains a refusal locally', async () => {
    mockUserSubResources();
    const request = Promise.withResolvers<void>();
    const impersonate = vi.fn(async () => {
      await request.promise;
      return HttpResponse.json(
        { message: 'Bearer sample-token' },
        { status: 403 },
      );
    });
    server.use(
      http.post('/admin/realms/:name/users/:id/impersonate', impersonate),
    );
    renderSignedIn();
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
    expect(
      screen.queryByRole('button', { name: 'Dismiss' }),
    ).not.toBeInTheDocument();
    expect(button).toBeEnabled();
    expect(impersonate).toHaveBeenCalledOnce();
  });

  it('keeps impersonation tokens out of notices and removes the result on close', async () => {
    mockUserSubResources();
    server.use(
      http.post('/admin/realms/:name/users/:id/impersonate', () =>
        HttpResponse.json({
          access_token: 'sample-access',
          refresh_token: 'sample-refresh',
          token_type: 'Bearer',
          expires_in: 120,
          impersonation_session_id: 'imp-1',
        }),
      ),
    );
    const user = userEvent.setup();
    renderSignedIn();
    await user.click(
      await screen.findByRole('button', { name: 'Impersonate' }),
    );
    expect(await screen.findByText('sample-access')).toBeInTheDocument();
    expect(screen.getByText('sample-refresh')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Dismiss' }),
    ).not.toBeInTheDocument();
    for (const region of screen.getAllByRole('status'))
      expect(region).not.toHaveTextContent(/sample-/);
    await user.click(screen.getAllByRole('button', { name: 'Copy' })[0]);
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    const clipboard = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockRejectedValueOnce(new Error('sample-refresh'));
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
