import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { renderWithProviders } from '../../../test/utils';
import OrganizationDetailPage from '../OrganizationDetailPage';

const ORG = '/admin/realms/test-realm/organizations/acme';

function mockOrganization(overrides: Record<string, unknown> = {}) {
  server.use(
    http.get(ORG, () =>
      HttpResponse.json({
        id: 'org-1',
        realmId: 'realm-1',
        slug: 'acme',
        name: 'Acme',
        displayName: null,
        description: null,
        enabled: true,
        logoUrl: null,
        primaryColor: null,
        requireMfa: false,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
        ...overrides,
      }),
    ),
    http.get(`${ORG}/members`, () => HttpResponse.json([])),
    http.get(`${ORG}/invitations`, () => HttpResponse.json([])),
    http.get(`${ORG}/sso-connections`, () => HttpResponse.json([])),
    http.get('/admin/realms/test-realm/identity-providers', () =>
      HttpResponse.json([]),
    ),
  );
}

describe('OrganizationDetailPage settings and members', () => {
  const route = {
    initialUrl: '/console/realms/test-realm/organizations/acme',
    routePattern: '/console/realms/:name/organizations/:slug',
  };

  it('clears optional branding fields and omits an unset colour', async () => {
    mockOrganization({
      displayName: 'Old display',
      description: 'Old description',
      logoUrl: 'https://example.com/logo.png',
    });
    let saved: unknown;
    server.use(
      http.put(ORG, async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json(saved);
      }),
    );

    const user = userEvent.setup();
    renderWithProviders(<OrganizationDetailPage />, route);
    await user.clear(await screen.findByLabelText('Display Name'));
    await user.clear(screen.getByLabelText('Description', { exact: true }));
    await user.clear(screen.getByLabelText('Logo URL'));
    expect(screen.getByLabelText('Primary Color')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(saved).toEqual({
        name: 'Acme',
        enabled: true,
        requireMfa: false,
        displayName: null,
        description: null,
        logoUrl: null,
      }),
    );
  });

  it('refreshes verified domains after an idempotent check without losing a branding draft', async () => {
    mockOrganization();
    let verified = false;
    server.use(
      http.get(ORG, () =>
        HttpResponse.json({
          id: 'org-1',
          slug: 'acme',
          name: 'Acme',
          enabled: true,
          requireMfa: false,
          verifiedDomains: verified ? ['tenant.example'] : [],
        }),
      ),
      http.post(`${ORG}/verify-domain/initiate`, () =>
        HttpResponse.json({
          domain: 'tenant.example',
          txtRecord: '_idenplane-challenge.tenant.example',
          txtValue: 'challenge',
        }),
      ),
      http.post(`${ORG}/verify-domain`, () => {
        verified = true;
        return HttpResponse.json({
          domain: 'tenant.example',
          verified: true,
          alreadyVerified: true,
        });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<OrganizationDetailPage />, route);
    const display = await screen.findByLabelText('Display Name');
    await user.type(display, 'Pending');
    fireEvent.change(screen.getByLabelText('Email domain'), {
      target: { value: 'tenant.example' },
    });
    await user.click(
      screen.getByRole('button', { name: 'Start verification' }),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Verify domain' }),
    );
    expect(
      await screen.findByText('This domain is already verified.'),
    ).toBeVisible();
    expect(
      screen.getByRole('list', { name: 'Verified domains' }),
    ).toHaveTextContent('tenant.example');
    expect(display).toHaveValue('Pending');
  });

  it('validates short and full hex colours while allowing the input to be empty', async () => {
    mockOrganization();
    renderWithProviders(<OrganizationDetailPage />, route);
    const color =
      await screen.findByLabelText<HTMLInputElement>('Primary Color');

    for (const value of ['red', '#12345678', '#12']) {
      fireEvent.change(color, { target: { value } });
      expect(color.validity.patternMismatch).toBe(true);
    }
    for (const value of ['#Ab3', '#123456', '']) {
      fireEvent.change(color, { target: { value } });
      expect(color.validity.valid).toBe(true);
    }
  });

  it('sends null when a chosen colour is removed', async () => {
    mockOrganization({ primaryColor: '#008877' });
    let saved: unknown;
    server.use(
      http.put(ORG, async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json(saved);
      }),
    );

    const user = userEvent.setup();
    renderWithProviders(<OrganizationDetailPage />, route);
    await user.clear(await screen.findByLabelText('Primary Color'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saved).toMatchObject({ primaryColor: null }));
  });

  it('saves roles independently and keeps each refusal in its own row', async () => {
    mockOrganization();
    const members = ['alice', 'bob'].map((userId) => ({
      id: userId,
      userId,
      role: 'member',
      user: null,
      joinedAt: '2026-01-01T00:00:00Z',
    }));
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    server.use(
      http.get(`${ORG}/members`, () => HttpResponse.json(members)),
      http.put(`${ORG}/members/alice`, async () => {
        await pending;
        return HttpResponse.json(
          { message: 'Cannot change this role.' },
          { status: 400 },
        );
      }),
      http.put(`${ORG}/members/bob`, () => {
        members[1].role = 'admin';
        return HttpResponse.json(members[1]);
      }),
    );
    renderWithProviders(<OrganizationDetailPage />, route);
    const alice = within(await screen.findByRole('row', { name: /alice/ }));
    const bob = within(screen.getByRole('row', { name: /bob/ }));
    fireEvent.change(alice.getByRole('combobox'), {
      target: { value: 'owner' },
    });
    fireEvent.click(alice.getByRole('button', { name: 'Update' }));
    await waitFor(() =>
      expect(alice.getByRole('button', { name: 'Update' })).toHaveAttribute(
        'aria-busy',
        'true',
      ),
    );
    fireEvent.change(bob.getByRole('combobox'), { target: { value: 'admin' } });
    fireEvent.click(bob.getByRole('button', { name: 'Update' }));
    expect(await screen.findByText('Member role updated.')).toBeVisible();
    finish();
    expect(await alice.findByRole('alert')).toHaveTextContent(
      'Cannot change this role.',
    );
    expect(alice.getByRole('combobox')).toHaveValue('owner');
    expect(bob.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows member profiles and searches for realm users to add', async () => {
    mockOrganization();
    let added: unknown;
    let search: string | null = null;
    server.use(
      http.get(`${ORG}/members`, () =>
        HttpResponse.json([
          {
            id: 'membership-1',
            organizationId: 'org-1',
            userId: 'alice-id',
            role: 'member',
            joinedAt: '2026-01-12T12:00:00.000Z',
            user: {
              id: 'alice-id',
              username: 'alice',
              email: 'alice@example.com',
              firstName: null,
              lastName: null,
            },
          },
        ]),
      ),
      http.get('/admin/realms/test-realm/users', ({ request }) => {
        search = new URL(request.url).searchParams.get('search');
        return HttpResponse.json({
          users: [{ id: 'bob-id', username: 'bob', email: 'bob@example.com' }],
          total: 1,
        });
      }),
      http.post(`${ORG}/members`, async ({ request }) => {
        added = await request.json();
        return HttpResponse.json({}, { status: 201 });
      }),
    );

    const user = userEvent.setup();
    renderWithProviders(<OrganizationDetailPage />, route);
    const row = await screen.findByRole('row', { name: /alice@example.com/ });
    expect(within(row).getByText('alice', { exact: true })).toBeVisible();
    expect(
      within(row).getByText(
        new Date('2026-01-12T12:00:00.000Z').toLocaleDateString('en'),
      ),
    ).toBeVisible();
    await user.type(screen.getByRole('textbox', { name: 'Search' }), 'bob');
    await user.click(
      screen.getByRole('button', { name: 'Search', exact: true }),
    );
    const option = await screen.findByRole('option', {
      name: 'bob (bob@example.com)',
    });
    expect(search).toBe('bob');
    await user.selectOptions(screen.getByLabelText('Username'), option);
    await user.click(screen.getByRole('button', { name: 'Add', exact: true }));
    await waitFor(() =>
      expect(added).toEqual({ userId: 'bob-id', role: 'member' }),
    );
  });
});

describe('OrganizationDetailPage invitations', () => {
  it('shows the accept link once, and whether it was emailed', async () => {
    mockOrganization();
    let sent: unknown;
    server.use(
      http.post(`${ORG}/invitations`, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json(
          {
            id: 'inv-1',
            token: 'tok-123',
            acceptUrl:
              'https://id.example.test/realms/test-realm/account/organization-invitation?token=tok-123',
            expiresAt: '2026-11-17T10:00:00.000Z',
            emailSent: true,
          },
          { status: 201 },
        );
      }),
    );

    renderWithProviders(<OrganizationDetailPage />, {
      initialUrl: '/console/realms/test-realm/organizations/acme',
      routePattern: '/console/realms/:name/organizations/:slug',
    });

    fireEvent.change(
      await screen.findByLabelText('Email', {
        selector: '#field-invite-email',
      }),
      {
        target: { value: 'new@example.com' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: /create invitation/i }));

    const panel = await screen.findByTestId('created-invitation');
    expect(sent).toEqual({ email: 'new@example.com', role: 'member' });
    expect(panel).toHaveTextContent('Invitation created for new@example.com');
    expect(panel).toHaveTextContent(
      'An email with the link to accept was sent to new@example.com',
    );
    expect(panel).toHaveTextContent(/shown only once/i);
    expect(screen.getByLabelText('Invitation link')).toHaveValue(
      'https://id.example.test/realms/test-realm/account/organization-invitation?token=tok-123',
    );

    expect(
      screen
        .getByLabelText('Invitation link')
        .closest('[role="status"],[role="alert"],[aria-live]'),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() =>
      expect(
        screen.queryByTestId('created-invitation'),
      ).not.toBeInTheDocument(),
    );
  });

  it('says when no email was sent', async () => {
    mockOrganization();
    server.use(
      http.post(`${ORG}/invitations`, () =>
        HttpResponse.json(
          {
            id: 'inv-2',
            token: 'tok-456',
            acceptUrl: 'https://id.example.test/accept',
            expiresAt: '2026-11-17T10:00:00.000Z',
            emailSent: false,
          },
          { status: 201 },
        ),
      ),
    );

    renderWithProviders(<OrganizationDetailPage />, {
      initialUrl: '/console/realms/test-realm/organizations/acme',
      routePattern: '/console/realms/:name/organizations/:slug',
    });

    fireEvent.change(
      await screen.findByLabelText('Email', {
        selector: '#field-invite-email',
      }),
      {
        target: { value: 'new@example.com' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: /create invitation/i }));

    const panel = await screen.findByTestId('created-invitation');
    expect(panel).toHaveTextContent(/No email was sent/);
  });

  it('revokes a pending invitation, and offers no revoke for an accepted one', async () => {
    mockOrganization();
    let revoked: string | undefined;
    server.use(
      http.get(`${ORG}/invitations`, () =>
        HttpResponse.json([
          {
            id: 'inv-pending',
            organizationId: 'org-1',
            email: 'pending@example.com',
            role: 'member',
            expiresAt: '2026-11-17T10:00:00.000Z',
            acceptedAt: null,
            createdAt: '2026-11-14T10:00:00.000Z',
          },
          {
            id: 'inv-accepted',
            organizationId: 'org-1',
            email: 'accepted@example.com',
            role: 'member',
            expiresAt: '2026-11-17T10:00:00.000Z',
            acceptedAt: '2026-11-15T10:00:00.000Z',
            createdAt: '2026-11-14T10:00:00.000Z',
          },
        ]),
      ),
      http.delete(`${ORG}/invitations/:id`, ({ params }) => {
        revoked = params.id as string;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    renderWithProviders(<OrganizationDetailPage />, {
      initialUrl: '/console/realms/test-realm/organizations/acme',
      routePattern: '/console/realms/:name/organizations/:slug',
    });

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Revoke the invitation for pending@example.com',
      }),
    );
    expect(
      screen.queryByRole('button', {
        name: 'Revoke the invitation for accepted@example.com',
      }),
    ).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    await vi.waitFor(() => expect(revoked).toBe('inv-pending'));
  });

  it('reports a failed invitation without showing a token', async () => {
    mockOrganization();
    server.use(
      http.post(`${ORG}/invitations`, () =>
        HttpResponse.json({ message: 'nope' }, { status: 400 }),
      ),
    );

    renderWithProviders(<OrganizationDetailPage />, {
      initialUrl: '/console/realms/test-realm/organizations/acme',
      routePattern: '/console/realms/:name/organizations/:slug',
    });

    fireEvent.change(
      await screen.findByLabelText('Email', {
        selector: '#field-invite-email',
      }),
      {
        target: { value: 'new@example.com' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: /create invitation/i }));

    expect(await screen.findByText('nope')).toBeInTheDocument();
    expect(screen.queryByTestId('created-invitation')).not.toBeInTheDocument();
  });
});
