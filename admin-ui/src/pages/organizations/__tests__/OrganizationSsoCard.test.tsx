import { describe, it, expect } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { renderWithProviders } from '../../../test/utils';
import OrganizationSsoCard from '../OrganizationSsoCard';
import type { Organization } from '../../../api/organizations';

const ORG = '/admin/realms/test-realm/organizations/acme';

const org: Organization = {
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
  verifiedDomains: ['acme.example'],
  ssoRedirectByEmailDomain: false,
  autoAssignMembers: false,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

function mockApi(connections: unknown[] = []) {
  server.use(
    http.get(`${ORG}/sso-connections`, () => HttpResponse.json(connections)),
    http.get('/admin/realms/test-realm/identity-providers', () =>
      HttpResponse.json([
        { alias: 'acme-okta', displayName: 'Acme Okta', providerType: 'oidc', enabled: true },
        { alias: 'acme-adfs', displayName: null, providerType: 'saml', enabled: true },
      ]),
    ),
  );
}

function renderCard(over: Partial<Organization> = {}) {
  renderWithProviders(
    <OrganizationSsoCard realmName="test-realm" slug="acme" org={{ ...org, ...over }} canWrite />,
  );
}

describe('OrganizationSsoCard', () => {
  it('shows the verified domains and the linked identity providers', async () => {
    mockApi([
      {
        id: 'sso-1',
        organizationId: 'org-1',
        type: 'oidc',
        name: 'Acme Okta',
        enabled: true,
        identityProviderAlias: 'acme-okta',
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ]);
    renderCard();
    expect(screen.getByRole('list', { name: 'Verified domains' })).toHaveTextContent(
      'acme.example',
    );
    expect(await screen.findByText('acme-okta')).toBeInTheDocument();
  });

  it('saves home-realm discovery and automatic membership', async () => {
    mockApi();
    let sent: unknown;
    server.use(
      http.put(ORG, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ ...org, ...(sent as object) });
      }),
    );
    renderCard();

    fireEvent.click(screen.getByLabelText(/redirect to sso when the email domain matches/i));
    fireEvent.click(screen.getByLabelText(/add users as members automatically/i));
    fireEvent.click(screen.getByRole('button', { name: /save single sign-on/i }));

    await waitFor(() =>
      expect(sent).toEqual({ ssoRedirectByEmailDomain: true, autoAssignMembers: true }),
    );
  });

  it('warns that nothing is redirected without a linked identity provider', async () => {
    mockApi();
    renderCard({ ssoRedirectByEmailDomain: true });
    expect(await screen.findByRole('note')).toHaveTextContent(/nothing is redirected/i);
  });

  it('links an identity provider as an SSO connection of its type', async () => {
    mockApi();
    let sent: unknown;
    server.use(
      http.post(`${ORG}/sso-connections`, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ id: 'sso-2' }, { status: 201 });
      }),
    );
    renderCard();

    const select = screen.getByLabelText(/link an identity provider/i);
    await screen.findByRole('option', { name: 'acme-adfs' });
    fireEvent.change(select, { target: { value: 'acme-adfs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));

    await waitFor(() =>
      expect(sent).toEqual({
        type: 'saml',
        name: 'acme-adfs',
        config: {},
        identityProviderAlias: 'acme-adfs',
      }),
    );
  });
});
