import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import userEvent from '@testing-library/user-event';
import { fireEvent, render, screen, within } from '../../../test/utils';
import { server } from '../../../test/mocks/server';
import AdminApiKeysPage from '../AdminApiKeysPage';

/** A fake key value of the right shape, built at run time. */
const fakeKey = () => `iak_${'0'.repeat(12)}_${'f'.repeat(64)}`;

describe('AdminApiKeysPage', () => {
  it('does not confuse a failed list of realm choices with an empty list', async () => {
    server.use(
      http.get('/admin/realms', () => HttpResponse.json({}, { status: 503 }), {
        once: true,
      }),
    );
    render(<AdminApiKeysPage />);
    const form = screen.getByTestId('create-admin-api-key');
    expect(
      await within(form).findByText('Could not load available realms.'),
    ).toBeVisible();
    await userEvent.click(
      within(form).getByRole('button', { name: 'Try again' }),
    );
    expect(await within(form).findByLabelText('test-realm')).toBeVisible();
  });

  it('lists keys with their scope, never the key, and offers revoke only on live ones', async () => {
    render(<AdminApiKeysPage />);
    const live = await screen.findByTestId('admin-api-key-mcp-reader');
    expect(within(live).getByText('active')).toBeInTheDocument();
    expect(
      within(live).getByText('users:read, groups:read'),
    ).toBeInTheDocument();
    expect(within(live).getByText('test-realm')).toBeInTheDocument();
    expect(within(live).getByText('203.0.113.0/24')).toBeInTheDocument();
    expect(
      within(live).getByRole('button', { name: 'Revoke' }),
    ).toBeInTheDocument();

    const revoked = screen.getByTestId('admin-api-key-old-ci');
    expect(within(revoked).getByText('revoked')).toBeInTheDocument();
    expect(within(revoked).getByText('all realms')).toBeInTheDocument();
    expect(
      within(revoked).queryByRole('button', { name: 'Revoke' }),
    ).not.toBeInTheDocument();
  });

  it('creates a key with the read-only preset in one realm and shows it once', async () => {
    let body: unknown = null;
    server.use(
      http.post('/admin/api-keys', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(
          {
            id: 'key-9',
            name: 'agent',
            keyPrefix: 'iak_000000000000_',
            permissions: [],
            allRealms: false,
            realms: ['test-realm'],
            allowedIps: [],
            expiresAt: null,
            lastUsedAt: null,
            createdAt: '2026-12-01T10:00:00.000Z',
            createdBy: 'admin-1',
            revokedAt: null,
            status: 'active',
            key: fakeKey(),
          },
          { status: 201 },
        );
      }),
    );
    render(<AdminApiKeysPage />);
    const form = await screen.findByTestId('create-admin-api-key');
    const submit = within(form).getByRole('button', { name: 'Create key' });
    expect(submit).toBeDisabled();

    await userEvent.type(within(form).getByLabelText('Name'), 'agent');
    await userEvent.click(
      within(form).getByRole('button', { name: 'Read-only preset' }),
    );
    expect(within(form).getByLabelText('Users permission')).toHaveValue('read');
    expect(within(form).getByLabelText('System permission')).toHaveValue(
      'none',
    );
    // master is never offered: only a key for all realms reaches it.
    expect(within(form).queryByLabelText('master')).not.toBeInTheDocument();
    await userEvent.click(await within(form).findByLabelText('test-realm'));
    await userEvent.type(
      within(form).getByLabelText('Allowed addresses (optional)'),
      '203.0.113.0/24, 2001:db8::/32',
    );
    await userEvent.click(submit);

    await vi.waitFor(() =>
      expect(body).toEqual({
        name: 'agent',
        permissions: [
          'realms:read',
          'users:read',
          'groups:read',
          'roles:read',
          'clients:read',
          'sessions:read',
          'events:read',
          'identity-providers:read',
          'authentication:read',
          'authorization:read',
          'organizations:read',
        ],
        realms: ['test-realm'],
        allowedIps: ['203.0.113.0/24', '2001:db8::/32'],
      }),
    );
    expect(
      await screen.findByTestId('created-admin-api-key'),
    ).toHaveTextContent(fakeKey());
    expect(
      screen.getByText('Copy it now: it is not shown again.'),
    ).toBeInTheDocument();
    const user = userEvent.setup();
    const write = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockRejectedValueOnce(new Error());
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Could not copy the key/,
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent(fakeKey());
    write.mockRestore();
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText(fakeKey())).toBeNull();
  });

  it('asks for all realms explicitly, and sends a write permission', async () => {
    let body: { allRealms?: boolean; permissions?: string[] } | null = null;
    server.use(
      http.post('/admin/api-keys', async ({ request }) => {
        body = (await request.json()) as typeof body;
        return HttpResponse.json(
          { name: 'ops', key: fakeKey() },
          { status: 201 },
        );
      }),
    );
    render(<AdminApiKeysPage />);
    const form = await screen.findByTestId('create-admin-api-key');
    await userEvent.type(within(form).getByLabelText('Name'), 'ops');
    await userEvent.selectOptions(
      within(form).getByLabelText('Users permission'),
      'write',
    );
    await userEvent.click(within(form).getByLabelText(/All realms/));
    await userEvent.click(
      within(form).getByRole('button', { name: 'Create key' }),
    );
    await vi.waitFor(() =>
      expect(body).toEqual({
        name: 'ops',
        permissions: ['users:write'],
        allRealms: true,
      }),
    );
  });

  it('shows the server refusal', async () => {
    server.use(
      http.post('/admin/api-keys', () =>
        HttpResponse.json(
          {
            statusCode: 400,
            message: 'Choose at least one realm, or all realms',
          },
          { status: 400 },
        ),
      ),
    );
    render(<AdminApiKeysPage />);
    const form = await screen.findByTestId('create-admin-api-key');
    await userEvent.type(within(form).getByLabelText('Name'), 'x');
    await userEvent.selectOptions(
      within(form).getByLabelText('Users permission'),
      'read',
    );
    await userEvent.click(within(form).getByLabelText(/All realms/));
    await userEvent.click(
      within(form).getByRole('button', { name: 'Create key' }),
    );
    expect(
      await within(form).findByText('Choose at least one realm, or all realms'),
    ).toBeInTheDocument();
  });

  it('keeps a rejected revocation open and retries it', async () => {
    server.use(
      http.post(
        '/admin/api-keys/:id/revoke',
        () => HttpResponse.json({}, { status: 503 }),
        { once: true },
      ),
      http.post('/admin/api-keys/:id/revoke', () =>
        HttpResponse.json({ status: 'revoked' }),
      ),
    );
    render(<AdminApiKeysPage />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Revoke' }),
    );
    const dialog = screen.getByRole('alertdialog');
    const revoke = within(dialog).getByRole('button', { name: 'Revoke' });
    await userEvent.click(revoke);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /server returned an error/,
    );
    await userEvent.click(revoke);
    expect(await screen.findByText('API key revoked.')).toBeVisible();
    expect(dialog).not.toBeInTheDocument();
  });

  it('revokes a key after confirming', async () => {
    let revoked: string | null = null;
    server.use(
      http.post('/admin/api-keys/:id/revoke', ({ params }) => {
        revoked = params.id as string;
        return HttpResponse.json({ id: params.id, status: 'revoked' });
      }),
    );
    render(<AdminApiKeysPage />);
    const live = await screen.findByTestId('admin-api-key-mcp-reader');
    await userEvent.click(within(live).getByRole('button', { name: 'Revoke' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent(/recorded as an admin event/);
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Revoke' }),
    );
    await vi.waitFor(() => expect(revoked).toBe('key-1'));
  });

  it('edits the name, description and addresses, never the permissions', async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.patch('/admin/api-keys/:id', async ({ request, params }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: params.id, name: 'mcp-reader-2' });
      }),
    );
    render(<AdminApiKeysPage />);
    const live = await screen.findByTestId('admin-api-key-mcp-reader');
    expect(within(live).getByText('Support assistant')).toBeInTheDocument();
    await userEvent.click(within(live).getByRole('button', { name: 'Edit' }));
    const form = screen.getByTestId('edit-admin-api-key-mcp-reader');
    expect(within(form).queryByLabelText('Users permission')).toBeNull();
    const name = within(form).getByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.type(name, 'mcp-reader-2');
    const ips = within(form).getByLabelText('Allowed addresses');
    await userEvent.clear(ips);
    await userEvent.type(ips, '198.51.100.7');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await vi.waitFor(() =>
      expect(body).toEqual({
        name: 'mcp-reader-2',
        allowedIps: ['198.51.100.7'],
      }),
    );
  });

  it('asks before setting an expiry that cannot be removed', async () => {
    let calls = 0;
    server.use(
      http.patch('/admin/api-keys/:id', () => {
        calls++;
        return HttpResponse.json({});
      }),
    );
    render(<AdminApiKeysPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Expires'), {
      target: { value: '2035-01-02' },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('2035-01-02');
    expect(calls).toBe(0);
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Confirm' }),
    );
    expect(await screen.findByText('API key updated.')).toBeVisible();
    expect(calls).toBe(1);
  });

  it('rotates a key with a grace period and shows the new key once', async () => {
    let body: unknown = null;
    server.use(
      http.post('/admin/api-keys/:id/rotate', async ({ request, params }) => {
        body = await request.json();
        return HttpResponse.json({
          id: params.id,
          name: 'mcp-reader',
          key: fakeKey(),
        });
      }),
    );
    render(<AdminApiKeysPage />);
    const live = await screen.findByTestId('admin-api-key-mcp-reader');
    await userEvent.click(within(live).getByRole('button', { name: 'Rotate' }));
    const panel = screen.getByTestId('rotate-admin-api-key-mcp-reader');
    await userEvent.selectOptions(
      within(panel).getByLabelText('Old secret works'),
      '3600',
    );
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Rotate secret' }),
    );
    expect(body).toBeNull();
    const dialog = screen.getByRole('alertdialog');
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Rotate secret' }),
    );
    await vi.waitFor(() => expect(body).toEqual({ gracePeriodSeconds: 3600 }));
    expect(
      await screen.findByTestId('created-admin-api-key'),
    ).toHaveTextContent(fakeKey());
    expect(screen.getByText('Key "mcp-reader" rotated')).toBeInTheDocument();
    expect(
      screen
        .getByTestId('created-admin-api-key')
        .closest('[role="alert"],[role="status"],[aria-live]'),
    ).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByTestId('created-admin-api-key')).toBeNull();
    // A revoked key offers neither.
    const revoked = screen.getByTestId('admin-api-key-old-ci');
    expect(within(revoked).queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(
      within(revoked).queryByRole('button', { name: 'Rotate' }),
    ).toBeNull();
  });
});
