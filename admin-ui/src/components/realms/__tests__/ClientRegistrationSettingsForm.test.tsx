import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeRealm } from '../../../test/mocks/data';
import ClientRegistrationSettingsForm from '../ClientRegistrationSettingsForm';

describe('ClientRegistrationSettingsForm', () => {
  it('seeds fields from the realm prop', () => {
    render(
      <ClientRegistrationSettingsForm
        realm={makeRealm({
          name: 'my-realm',
          clientRegistrationEnabled: true,
          clientRegistrationOpen: false,
          clientRegistrationGrantTypes: ['authorization_code', 'client_credentials'],
          clientRegistrationRedirectHosts: ['app.example.com', 'localhost'],
          clientRegistrationScopes: ['orders:read'],
          clientRegistrationAuthMethods: ['private_key_jwt'],
        })}
      />,
    );
    expect(screen.getByLabelText('Enable client registration')).toBeChecked();
    expect(screen.getByLabelText(/allow open registration/i)).not.toBeChecked();
    expect(screen.getByLabelText('Authorization code')).toBeChecked();
    expect(screen.getByLabelText('Client credentials')).toBeChecked();
    expect(screen.getByLabelText('Refresh token')).not.toBeChecked();
    expect(screen.getByLabelText(/private_key_jwt/)).toBeChecked();
    expect(screen.getByLabelText('client_secret_basic')).not.toBeChecked();
    expect(screen.getByLabelText('Allowed redirect URI hosts')).toHaveValue('app.example.com\nlocalhost');
    expect(screen.getByLabelText('Allowed client scopes')).toHaveValue('orders:read');
    expect(screen.getByTestId('registration-endpoint')).toHaveTextContent(
      '/realms/my-realm/clients-registrations/openid-connect',
    );
  });

  it('hides the endpoint while registration is off', () => {
    render(<ClientRegistrationSettingsForm realm={makeRealm({ clientRegistrationEnabled: false })} />);
    expect(screen.getByLabelText('Enable client registration')).not.toBeChecked();
    expect(screen.queryByTestId('registration-endpoint')).not.toBeInTheDocument();
  });

  it('submits the registration settings and shows a success banner', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.put('*/admin/realms/:name', async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeRealm(capturedBody));
      }),
    );
    const user = userEvent.setup();
    render(<ClientRegistrationSettingsForm realm={makeRealm({ name: 'my-realm' })} />);

    await user.click(screen.getByLabelText('Enable client registration'));
    await user.click(screen.getByLabelText('Client credentials'));
    await user.click(screen.getByLabelText('client_secret_basic'));
    await user.type(screen.getByLabelText('Allowed redirect URI hosts'), 'app.example.com{enter}{enter} localhost ');
    await user.type(screen.getByLabelText('Allowed client scopes'), 'orders:read');

    const save = screen.getByRole('button', { name: /save changes/i });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    expect(await screen.findByText('Client registration settings updated successfully.')).toBeInTheDocument();
    expect(capturedBody).toEqual({
      clientRegistrationEnabled: true,
      clientRegistrationOpen: false,
      clientRegistrationGrantTypes: ['authorization_code', 'refresh_token', 'client_credentials'],
      clientRegistrationRedirectHosts: ['app.example.com', 'localhost'],
      clientRegistrationScopes: ['orders:read'],
      clientRegistrationAuthMethods: ['private_key_jwt'],
    });
  });
});
