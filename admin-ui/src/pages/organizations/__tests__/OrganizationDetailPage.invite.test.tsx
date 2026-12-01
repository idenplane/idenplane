import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { renderWithProviders } from '../../../test/utils';
import OrganizationDetailPage from '../OrganizationDetailPage';

const ORG = '/admin/realms/test-realm/organizations/acme';

function mockOrganization() {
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
      }),
    ),
    http.get(`${ORG}/members`, () => HttpResponse.json([])),
    http.get(`${ORG}/invitations`, () => HttpResponse.json([])),
  );
}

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

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByTestId('created-invitation')).not.toBeInTheDocument();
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

    expect(
      await screen.findByText('Failed to create the invitation.'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('created-invitation')).not.toBeInTheDocument();
  });
});
