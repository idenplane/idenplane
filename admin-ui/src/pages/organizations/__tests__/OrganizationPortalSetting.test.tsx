import { mockMe, SignedIn } from '../../../test/signedIn';
import { describe, it, expect } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { renderWithProviders } from '../../../test/utils';
import { makeRealm } from '../../../test/mocks/data';
import OrganizationPortalSetting from '../OrganizationPortalSetting';

describe('OrganizationPortalSetting', () => {
  it('shows the portal off and turns it on with only that setting', async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.get('/admin/realms/test-realm', () =>
        HttpResponse.json(
          makeRealm({ name: 'test-realm', orgAdminPortalEnabled: false }),
        ),
      ),
      http.put('/admin/realms/test-realm', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          makeRealm({ name: 'test-realm', orgAdminPortalEnabled: true }),
        );
      }),
    );

    renderWithProviders(<OrganizationPortalSetting realmName="test-realm" />);

    expect(
      await screen.findByText('Organization admin portal'),
    ).toBeInTheDocument();
    expect(screen.getByText('Off')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /turn on portal/i }));
    await waitFor(() => expect(body).toEqual({ orgAdminPortalEnabled: true }));
  });

  it('shows realm admins why the portal controls are disabled', async () => {
    mockMe({ roles: ['realm-admin'], managedRealms: ['test-realm'] });
    server.use(http.get('/admin/realms/test-realm', () =>
      HttpResponse.json(makeRealm({ name: 'test-realm', orgAdminPortalEnabled: false })),
    ));
    renderWithProviders(
      <SignedIn><OrganizationPortalSetting realmName="test-realm" /></SignedIn>,
    );
    expect(await screen.findByText(/only a super-admin can change realm settings/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /turn on portal/i })).toBeDisabled();
    expect(screen.getByRole('spinbutton')).toBeDisabled();
  });

  it('shows the portal on for a realm that has it', async () => {
    server.use(
      http.get('/admin/realms/test-realm', () =>
        HttpResponse.json(
          makeRealm({ name: 'test-realm', orgAdminPortalEnabled: true }),
        ),
      ),
    );

    renderWithProviders(<OrganizationPortalSetting realmName="test-realm" />);

    expect(await screen.findByText('On')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /turn off portal/i }),
    ).toBeInTheDocument();
  });
});

describe('OrganizationPortalSetting re-authentication window', () => {
  it('saves only the recent sign-in window', async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.get('/admin/realms/test-realm', () =>
        HttpResponse.json(
          makeRealm({
            name: 'test-realm',
            orgAdminPortalEnabled: true,
            orgAdminReauthMinutes: 15,
          }),
        ),
      ),
      http.put('/admin/realms/test-realm', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          makeRealm({
            name: 'test-realm',
            orgAdminPortalEnabled: true,
            orgAdminReauthMinutes: 5,
          }),
        );
      }),
    );

    renderWithProviders(<OrganizationPortalSetting realmName="test-realm" />);

    const input = await screen.findByLabelText(
      /recent sign-in for sso and mfa changes/i,
    );
    expect(input).toHaveValue(15);
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.click(save);
    await waitFor(() => expect(body).toEqual({ orgAdminReauthMinutes: 5 }));
  });

  it('refuses a window out of bounds', async () => {
    server.use(
      http.get('/admin/realms/test-realm', () =>
        HttpResponse.json(
          makeRealm({ name: 'test-realm', orgAdminReauthMinutes: 0 }),
        ),
      ),
    );

    renderWithProviders(<OrganizationPortalSetting realmName="test-realm" />);

    const input = await screen.findByLabelText(
      /recent sign-in for sso and mfa changes/i,
    );
    fireEvent.change(input, { target: { value: '5000' } });
    expect(
      screen.getByText(/whole number of minutes from 0 to 1440/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});
