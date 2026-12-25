import { describe, it, expect } from 'vitest';
import type { ComponentProps } from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { makeClient } from '../../../test/mocks/data';
import { render } from '../../../test/utils';
import ClientAuthenticationPanel from '../ClientAuthenticationPanel';
import type { Client } from '../../../types';

const BASE = '/admin';

type PanelClient = ComponentProps<typeof ClientAuthenticationPanel>['client'];

function renderPanel(client: Partial<PanelClient> = {}, canWrite = true) {
  return render(
    <ClientAuthenticationPanel
      realm="test-realm"
      client={makeClient(client)}
      canWrite={canWrite}
    />,
  );
}

/** Captures the body of the next client update. */
function captureUpdate(): { body: Record<string, unknown> | null } {
  const captured: { body: Record<string, unknown> | null } = { body: null };
  server.use(
    http.put(`*${BASE}/realms/:name/clients/:id`, async ({ request }) => {
      captured.body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(makeClient(captured.body as Partial<Client>));
    }),
  );
  return captured;
}

describe('ClientAuthenticationPanel', () => {
  it('defaults to the client secret for a client without a method', () => {
    renderPanel();
    expect(screen.getByLabelText(/authentication method/i)).toHaveValue('');
    expect(screen.queryByLabelText(/jwks url/i)).not.toBeInTheDocument();
  });

  it('registers request signing keys for a public client', async () => {
    const captured = captureUpdate();
    const user = userEvent.setup();
    renderPanel({ clientType: 'PUBLIC', tokenEndpointAuthMethod: 'none' });

    await user.click(
      screen.getByRole('checkbox', {
        name: /register keys for signed authorization requests/i,
      }),
    );
    await user.type(
      screen.getByLabelText(/^jwks url$/i),
      'https://app.example.com/jwks.json',
    );
    await user.click(
      screen.getByRole('button', { name: /save authentication/i }),
    );

    await waitFor(() =>
      expect(captured.body).toEqual({
        jwksUri: 'https://app.example.com/jwks.json',
        jwks: null,
      }),
    );
  });

  it('switches to private_key_jwt with a JWKS URL', async () => {
    const user = userEvent.setup();
    const captured = captureUpdate();
    renderPanel();
    await user.selectOptions(
      screen.getByLabelText(/authentication method/i),
      'private_key_jwt',
    );
    expect(screen.getByTestId('client-auth-problem')).toHaveTextContent(
      /enter the url/i,
    );
    expect(
      screen.getByRole('button', { name: /save authentication/i }),
    ).toBeDisabled();

    await user.type(
      screen.getByLabelText(/^jwks url$/i),
      'https://app.example.com/jwks.json',
    );
    await user.click(
      screen.getByRole('button', { name: /save authentication/i }),
    );

    await waitFor(() => expect(captured.body).not.toBeNull());
    expect(captured.body).toEqual({
      tokenEndpointAuthMethod: 'private_key_jwt',
      jwksUri: 'https://app.example.com/jwks.json',
      jwks: null,
    });
  });

  it('sends an inline JWK Set, and refuses text that is not one', async () => {
    const user = userEvent.setup();
    const captured = captureUpdate();
    renderPanel();
    await user.selectOptions(
      screen.getByLabelText(/authentication method/i),
      'private_key_jwt',
    );
    await user.click(screen.getByLabelText(/paste the keys/i));
    const textarea = screen.getByLabelText(/jwk set \(public keys only\)/i);

    await user.type(textarea, 'not json');
    expect(screen.getByTestId('client-auth-problem')).toHaveTextContent(
      /not valid json/i,
    );

    await user.clear(textarea);
    // userEvent treats { and [ as special keys; paste the JSON instead.
    await user.click(textarea);
    await user.paste('{"keys":[{"kty":"EC","crv":"P-256","x":"x","y":"y"}]}');
    expect(screen.queryByTestId('client-auth-problem')).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: /save authentication/i }),
    );

    await waitFor(() => expect(captured.body).not.toBeNull());
    expect(captured.body).toEqual({
      tokenEndpointAuthMethod: 'private_key_jwt',
      jwksUri: null,
      jwks: { keys: [{ kty: 'EC', crv: 'P-256', x: 'x', y: 'y' }] },
    });
  });

  it('shows the registered keys and clears them when going back to a secret', async () => {
    const user = userEvent.setup();
    const captured = captureUpdate();
    renderPanel({
      tokenEndpointAuthMethod: 'private_key_jwt',
      jwksUri: 'https://app.example.com/jwks.json',
    });
    expect(screen.getByLabelText(/^jwks url$/i)).toHaveValue(
      'https://app.example.com/jwks.json',
    );

    await user.selectOptions(
      screen.getByLabelText(/authentication method/i),
      'client_secret_basic',
    );
    await user.click(
      screen.getByRole('button', { name: /save authentication/i }),
    );
    await waitFor(() => expect(captured.body).not.toBeNull());
    expect(captured.body).toEqual({
      tokenEndpointAuthMethod: 'client_secret_basic',
      jwksUri: null,
      jwks: null,
    });
  });

  it('shows the server’s reason when the keys are refused', async () => {
    const user = userEvent.setup();
    server.use(
      http.put(`*${BASE}/realms/:name/clients/:id`, () =>
        HttpResponse.json(
          { message: ['jwks must be a JWK Set of public keys'] },
          { status: 400 },
        ),
      ),
    );
    renderPanel({
      tokenEndpointAuthMethod: 'private_key_jwt',
      jwksUri: 'https://a.example/jwks',
    });
    await user.click(
      screen.getByRole('button', { name: /save authentication/i }),
    );
    expect(
      await screen.findByText(/must be a JWK Set of public keys/i),
    ).toBeInTheDocument();
  });

  it('changes exactly one CA rule and confirms before changing access', async () => {
    const user = userEvent.setup();
    const captured = captureUpdate();
    renderPanel({
      tokenEndpointAuthMethod: 'tls_client_auth',
      tlsClientAuthSanUri: 'spiffe://acme/old',
      tlsClientCertificateBoundAccessTokens: true,
    });
    expect(screen.getByLabelText(/authentication method/i)).toHaveValue(
      'tls_client_auth',
    );
    expect(screen.getByLabelText(/required certificate value/i)).toHaveValue(
      'spiffe://acme/old',
    );
    expect(screen.getByLabelText(/bind access tokens/i)).toBeChecked();
    expect(screen.getByRole('link', { name: /realm mtls/i })).toHaveAttribute(
      'href',
      '/console/realms/test-realm/mtls',
    );
    const rule = screen.getByLabelText(/matching rule/i);
    expect(within(rule).getAllByRole('option')).toHaveLength(5);
    await user.selectOptions(rule, 'tlsClientAuthSanDns');
    const save = screen.getByRole('button', { name: /save authentication/i });
    expect(save).toBeDisabled();
    await user.type(
      screen.getByLabelText(/required certificate value/i),
      'device.example.com',
    );
    await user.click(save);
    expect(captured.body).toBeNull();
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: /cancel/i,
      }),
    );
    expect(captured.body).toBeNull();
    await user.click(save);
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: /save authentication/i,
      }),
    );
    expect(
      await screen.findByText('Client authentication updated.'),
    ).toBeInTheDocument();
    expect(captured.body).toEqual({
      tokenEndpointAuthMethod: 'tls_client_auth',
      tlsClientAuthSanUri: null,
      tlsClientAuthSanDns: 'device.example.com',
      jwksUri: null,
      jwks: null,
    });
  });

  it('switches to pinned certificates, clears the CA rule and keeps request signing keys', async () => {
    const user = userEvent.setup();
    const captured = captureUpdate();
    server.use(
      http.get(
        '/admin/realms/test-realm/clients/client-1/tls-certificates',
        () => HttpResponse.json([]),
      ),
    );
    renderPanel({
      tokenEndpointAuthMethod: 'tls_client_auth',
      tlsClientAuthSubjectDn: 'CN=device',
      jwksUri: 'https://app.example.com/keys',
    });
    await user.selectOptions(
      screen.getByLabelText(/authentication method/i),
      'self_signed_tls_client_auth',
    );
    expect(
      await screen.findByText(/no certificates registered/i),
    ).toBeInTheDocument();
    await user.click(screen.getByLabelText(/bind access tokens/i));
    await user.click(
      screen.getByRole('button', { name: /save authentication/i }),
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: /save authentication/i,
      }),
    );
    await waitFor(() =>
      expect(captured.body).toEqual({
        tokenEndpointAuthMethod: 'self_signed_tls_client_auth',
        tlsClientAuthSubjectDn: null,
        tlsClientCertificateBoundAccessTokens: true,
        jwksUri: 'https://app.example.com/keys',
        jwks: null,
      }),
    );
  });

  it('keeps the existing JWKS for request signing when moving from a signed JWT to a CA', async () => {
    const user = userEvent.setup();
    const captured = captureUpdate();
    const jwksUri = 'https://client.example/keys';
    renderPanel({ tokenEndpointAuthMethod: 'private_key_jwt', jwksUri });
    await user.selectOptions(
      screen.getByLabelText(/authentication method/i),
      'tls_client_auth',
    );
    expect(
      screen.getByLabelText(/register keys for signed authorization requests/i),
    ).toBeChecked();
    await user.type(
      screen.getByLabelText(/required certificate value/i),
      'CN=Device',
    );
    await user.click(
      screen.getByRole('button', { name: /save authentication/i }),
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: /save authentication/i,
      }),
    );
    await waitFor(() =>
      expect(captured.body).toEqual({
        tokenEndpointAuthMethod: 'tls_client_auth',
        tlsClientAuthSubjectDn: 'CN=Device',
        jwksUri,
        jwks: null,
      }),
    );
  });

  it('allows a public client to bind tokens without choosing an authentication method', async () => {
    const user = userEvent.setup();
    const captured = captureUpdate();
    renderPanel({ clientType: 'PUBLIC', tokenEndpointAuthMethod: 'none' });
    expect(
      screen.queryByLabelText(/authentication method/i),
    ).not.toBeInTheDocument();
    await user.click(screen.getByLabelText(/bind access tokens/i));
    await user.click(
      screen.getByRole('button', { name: /save authentication/i }),
    );
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: /save authentication/i,
      }),
    );
    await waitFor(() =>
      expect(captured.body).toEqual({
        tlsClientCertificateBoundAccessTokens: true,
        jwksUri: null,
        jwks: null,
      }),
    );
  });

  it('keeps the submitted value and focuses the rejected field after closing the confirmation', async () => {
    const user = userEvent.setup();
    server.use(
      http.put('/admin/realms/test-realm/clients/client-1', () =>
        HttpResponse.json(
          { message: ['tlsClientAuthSubjectDn must be a valid DN'] },
          { status: 400 },
        ),
      ),
    );
    renderPanel();
    await user.selectOptions(
      screen.getByLabelText(/authentication method/i),
      'tls_client_auth',
    );
    const value = screen.getByLabelText(/required certificate value/i);
    await user.type(value, 'invalid');
    await user.click(
      screen.getByRole('button', { name: /save authentication/i }),
    );
    const dialog = within(screen.getByRole('alertdialog'));
    await user.click(
      dialog.getByRole('button', { name: /save authentication/i }),
    );
    expect(await dialog.findByText(/must be a valid DN/i)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: /cancel/i }));
    expect(value).toHaveValue('invalid');
    expect(value).toHaveFocus();
    expect(value).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(/must be a valid DN/i);
  });

  it('blocks duplicate form submits while an update is pending', async () => {
    const pending = Promise.withResolvers<void>();
    let requests = 0;
    server.use(
      http.put('/admin/realms/test-realm/clients/client-1', async () => {
        requests++;
        await pending.promise;
        return HttpResponse.json(makeClient());
      }),
    );
    renderPanel();
    const form = screen.getByRole('form', { name: /client authentication/i });
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(requests).toBe(1));
    expect(
      screen.getByRole('button', { name: /save authentication/i }),
    ).toHaveAttribute('aria-busy', 'true');
    pending.resolve();
    expect(
      await screen.findByText('Client authentication updated.'),
    ).toBeInTheDocument();
    expect(requests).toBe(1);
  });

  it('can inspect existing registrations without switching methods or having write access', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(
        '/admin/realms/test-realm/clients/client-1/tls-certificates',
        () =>
          HttpResponse.json([
            {
              id: 'one',
              subject: 'CN=Device',
              x5tS256: 'a'.repeat(43),
              notAfter: '2028-05-01T00:00:00Z',
            },
          ]),
      ),
    );
    renderPanel({}, false);
    expect(screen.getByLabelText(/authentication method/i)).toBeDisabled();
    expect(screen.getByLabelText(/bind access tokens/i)).toBeDisabled();
    expect(
      screen.getByRole('button', { name: /save authentication/i }),
    ).toBeDisabled();
    await user.click(
      screen.getByRole('button', { name: 'Manage client certificates' }),
    );
    expect(await screen.findByText('CN=Device')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View details' })).toBeEnabled();
    expect(
      screen.queryByRole('button', { name: 'Register certificate' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Remove certificate' }),
    ).not.toBeInTheDocument();
  });
});
