import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { makeClient } from '../../../test/mocks/data';
import { render } from '../../../test/utils';
import ClientAuthenticationPanel from '../ClientAuthenticationPanel';
import type { Client } from '../../../types';

const BASE = '/admin';

function renderPanel(client: Partial<Client> = {}, canWrite = true) {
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

  it('leaves a certificate client to the API', () => {
    renderPanel({ tokenEndpointAuthMethod: 'tls_client_auth' });
    expect(screen.getByText(/tls client certificate/i)).toBeInTheDocument();
    expect(
      screen.queryByLabelText(/authentication method/i),
    ).not.toBeInTheDocument();
  });

  it('is read-only without write access', () => {
    renderPanel({}, false);
    expect(screen.getByLabelText(/authentication method/i)).toBeDisabled();
    expect(
      screen.getByRole('button', { name: /save authentication/i }),
    ).toBeDisabled();
  });
});
