import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import { makeClient } from '../../../test/mocks/data';
import ClientDetailPage from '../ClientDetailPage';

function renderPage(realm = 'test-realm', id = 'orders-api') {
  return render(<ClientDetailPage />, {
    initialUrl: `/console/realms/${realm}/clients/${id}`,
    routePattern: '/console/realms/:name/clients/:id',
  });
}

describe('ClientDetailPage: resource identifier', () => {
  let saved: Record<string, unknown> | null;

  beforeEach(() => {
    saved = null;
    server.use(
      http.get('/admin/realms/:name/client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.get('/admin/realms/:name/clients/:id/default-client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.get('/admin/realms/:name/clients/:id/optional-client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.put('/admin/realms/:name/clients/:id', async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeClient());
      }),
    );
  });

  it('shows the stored resource identifier', async () => {
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(
          makeClient({
            clientId: 'orders-api',
            resourceIdentifier: 'https://api.example.com',
          }),
        ),
      ),
    );
    renderPage();

    const field = await screen.findByLabelText(/^resource identifier$/i);
    await waitFor(() => expect(field).toHaveValue('https://api.example.com'));
  });

  it('selects realm scopes by name and requires a selection to enable enforcement', async () => {
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(makeClient({ resourceIdentifier: 'https://api.example.com' })),
      ),
      http.get('/admin/realms/:name/client-scopes', () =>
        HttpResponse.json([{ id: 'r', name: 'orders:read' }, { id: 'w', name: 'orders:write' }]),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    const requireScope = await screen.findByRole('checkbox', { name: 'Require an API scope' });
    expect(requireScope).not.toBeChecked();
    await user.click(requireScope);
    const save = screen.getByRole('button', { name: 'Save Changes' });
    expect(save).toBeDisabled();
    expect(screen.getByText(/Select at least one API scope/)).toBeInTheDocument();
    const scopes = screen.getByRole('listbox', { name: 'API scopes' });
    await within(scopes).findByRole('option', { name: 'orders:write' });
    await user.selectOptions(scopes, ['orders:read', 'orders:write']);
    await user.click(save);
    await waitFor(() => expect(saved).toMatchObject({
      apiScopes: ['orders:read', 'orders:write'], requireApiScope: true,
    }));
  });

  it('loads the saved API settings and clears both with the resource identifier', async () => {
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(makeClient({
          resourceIdentifier: 'https://api.example.com', apiScopes: ['orders:read'], requireApiScope: true,
        })),
      ),
      http.get('/admin/realms/:name/client-scopes', () =>
        HttpResponse.json([{ id: 'r', name: 'orders:read' }]),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByRole('checkbox', { name: 'Require an API scope' })).toBeChecked();
    expect(screen.getByRole('listbox', { name: 'API scopes' })).toHaveValue(['orders:read']);
    await user.clear(screen.getByLabelText('Resource identifier'));
    expect(screen.getByText(/will clear the API scopes/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saved).toMatchObject({
      resourceIdentifier: null, apiScopes: [], requireApiScope: false,
    }));
  });

  it('preserves a cached API policy when saving another field after reopening the page', async () => {
    const client = makeClient({
      resourceIdentifier: 'https://api.example.com',
      apiScopes: ['orders:read'],
      requireApiScope: true,
    });
    server.use(
      http.get('/admin/realms/:name/clients/:id', () => HttpResponse.json(client)),
      http.get('/admin/realms/:name/client-scopes', () =>
        HttpResponse.json([{ id: 'r', name: 'orders:read' }]),
      ),
    );
    const user = userEvent.setup();
    const { rerender } = renderPage();
    await screen.findByRole('listbox', { name: 'API scopes' });
    rerender(<ClientDetailPage key="reopened" />);
    expect(screen.getByRole('checkbox', { name: 'Require an API scope' })).toBeChecked();
    expect(screen.getByRole('listbox', { name: 'API scopes' })).toHaveValue(['orders:read']);
    await user.type(screen.getByLabelText('Home URL'), 'https://app.example.com');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saved).toMatchObject({
      resourceIdentifier: client.resourceIdentifier,
      baseUrl: 'https://app.example.com',
    }));
    expect(saved).not.toHaveProperty('apiScopes');
    expect(saved).not.toHaveProperty('requireApiScope');
  });

  it('keeps the selected names if the realm scope list fails to load and can retry', async () => {
    let failed = true;
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(makeClient({
          resourceIdentifier: 'https://api.example.com',
          apiScopes: ['orders:read'],
          requireApiScope: true,
        })),
      ),
      http.get('/admin/realms/:name/client-scopes', () =>
        failed
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json([{ id: 'r', name: 'orders:read' }]),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/Could not load the realm/);
    const field = screen.getByRole('listbox', { name: 'API scopes' });
    expect(field).toBeDisabled();
    expect(field).toHaveValue(['orders:read']);
    failed = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(field).toBeEnabled());
    expect(field).toHaveValue(['orders:read']);
  });

  it('sends null when the back-channel logout URI is removed', async () => {
    const client = makeClient({ backchannelLogoutUri: 'https://app.example.com/logout' });
    server.use(http.get('/admin/realms/:name/clients/:id', () => HttpResponse.json(client)));
    const user = userEvent.setup();
    renderPage();
    await user.clear(await screen.findByLabelText('Backchannel Logout URI', { exact: true }));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saved).toMatchObject({ backchannelLogoutUri: null }));
  });

  it('saves the home URL, and null when it is emptied', async () => {
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(
          makeClient({
            clientId: 'orders-api',
            baseUrl: 'https://old.example.com',
          }),
        ),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    const field = await screen.findByLabelText(/^home url$/i);
    await waitFor(() => expect(field).toHaveValue('https://old.example.com'));

    await user.clear(field);
    await user.type(field, 'https://app.example.com');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!['baseUrl']).toBe('https://app.example.com');

    saved = null;
    await user.clear(field);
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!['baseUrl']).toBeNull();
  });

  it('links to the client roles page', async () => {
    renderPage();
    const link = await screen.findByRole('link', { name: 'Client roles' });
    expect(link).toHaveAttribute(
      'href',
      '/console/realms/test-realm/clients/orders-api/roles',
    );
  });

  it('saves a new resource identifier', async () => {
    const user = userEvent.setup();
    renderPage();
    const field = await screen.findByLabelText(/^resource identifier$/i);
    await screen.findByDisplayValue('My Application');

    await user.type(field, 'https://api.example.com');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!['resourceIdentifier']).toBe('https://api.example.com');
  });

  it('clears it when the field is emptied', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(
          makeClient({
            clientId: 'orders-api',
            resourceIdentifier: 'https://api.example.com',
          }),
        ),
      ),
    );
    renderPage();
    const field = await screen.findByDisplayValue('https://api.example.com');

    await user.clear(field);
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!['resourceIdentifier']).toBeNull();
  });
});

describe('ClientDetailPage: policy enforcement', () => {
  let saved: Record<string, unknown> | null;

  beforeEach(() => {
    saved = null;
    server.use(
      http.get('/admin/realms/:name/client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.get('/admin/realms/:name/clients/:id/default-client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.get('/admin/realms/:name/clients/:id/optional-client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.put('/admin/realms/:name/clients/:id', async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeClient());
      }),
    );
  });

  it('is Disabled for a client without the setting, and saves the chosen mode', async () => {
    const user = userEvent.setup();
    renderPage();
    const field = await screen.findByLabelText(
      /policy enforcement at sign-in/i,
    );
    await screen.findByDisplayValue('My Application');
    expect(field).toHaveValue('DISABLED');

    await user.selectOptions(field, 'ENFORCING');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!['policyEnforcementMode']).toBe('ENFORCING');
  });

  it('shows the stored mode', async () => {
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(makeClient({ policyEnforcementMode: 'PERMISSIVE' })),
      ),
    );
    renderPage();
    const field = await screen.findByLabelText(
      /policy enforcement at sign-in/i,
    );
    await waitFor(() => expect(field).toHaveValue('PERMISSIVE'));
  });
});

describe('ClientDetailPage: token signing algorithms', () => {
  let saved: Record<string, unknown> | null;

  beforeEach(() => {
    saved = null;
    server.use(
      http.get('/admin/realms/:name/client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.get('/admin/realms/:name/clients/:id/default-client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.get('/admin/realms/:name/clients/:id/optional-client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.put('/admin/realms/:name/clients/:id', async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeClient());
      }),
    );
  });

  it('shows the realm default for a client without a choice, and saves a chosen algorithm', async () => {
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(makeClient({ clientId: 'orders-api' })),
      ),
    );
    const user = userEvent.setup();
    renderPage();

    const idToken = await screen.findByLabelText('ID token signing algorithm');
    const accessToken = screen.getByLabelText('Access token signing algorithm');
    await waitFor(() => expect(idToken).toHaveValue(''));
    expect(accessToken).toHaveValue('');
    expect(
      screen.getAllByRole('option', { name: 'Realm default' }),
    ).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).not.toHaveProperty('idTokenSignedResponseAlg');
    expect(saved).not.toHaveProperty('accessTokenSignedResponseAlg');

    saved = null;
    await user.selectOptions(idToken, 'ES256');
    await user.selectOptions(accessToken, 'EdDSA');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).toEqual(
      expect.objectContaining({
        idTokenSignedResponseAlg: 'ES256',
        accessTokenSignedResponseAlg: 'EdDSA',
      }),
    );
  });

  it('shows the stored choice, and sends null to go back to the realm default', async () => {
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(
          makeClient({
            clientId: 'orders-api',
            idTokenSignedResponseAlg: 'ES256',
          }),
        ),
      ),
    );
    const user = userEvent.setup();
    renderPage();

    const idToken = await screen.findByLabelText('ID token signing algorithm');
    await waitFor(() => expect(idToken).toHaveValue('ES256'));
    await user.selectOptions(idToken, '');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).toEqual(
      expect.objectContaining({ idTokenSignedResponseAlg: null }),
    );
    expect(saved).not.toHaveProperty('accessTokenSignedResponseAlg');
  });
});

describe('ClientDetailPage: pushed authorization requests', () => {
  let saved: Record<string, unknown> | null;

  beforeEach(() => {
    saved = null;
    server.use(
      http.get('/admin/realms/:name/client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.get('/admin/realms/:name/clients/:id/default-client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.get('/admin/realms/:name/clients/:id/optional-client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.put('/admin/realms/:name/clients/:id', async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeClient());
      }),
    );
  });

  it('is off for a client without the setting, and saves it turned on', async () => {
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(makeClient({ clientId: 'orders-api' })),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    const box = await screen.findByLabelText(
      /^require pushed authorization requests$/i,
    );
    expect(box).not.toBeChecked();

    await user.click(box);
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!['requirePushedAuthorizationRequests']).toBe(true);
  });

  it('shows the signed-request requirement as off and saves it turned on', async () => {
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(
          makeClient({
            clientId: 'orders-api',
            jwksUri: 'https://app.example/jwks',
          }),
        ),
      ),
    );
    const user = userEvent.setup();
    renderPage();
    const box = await screen.findByLabelText(
      /^require signed request object$/i,
    );
    expect(box).not.toBeChecked();

    await user.click(box);
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!['requireSignedRequestObject']).toBe(true);
  });

  it('shows the stored setting', async () => {
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(
          makeClient({
            clientId: 'orders-api',
            requirePushedAuthorizationRequests: true,
          }),
        ),
      ),
    );
    renderPage();
    const box = await screen.findByLabelText(
      /^require pushed authorization requests$/i,
    );
    await waitFor(() => expect(box).toBeChecked());
  });
});

describe('ClientDetailPage: DPoP-bound tokens (RFC 9449)', () => {
  let saved: Record<string, unknown> | null;

  beforeEach(() => {
    saved = null;
    server.use(
      http.get('/admin/realms/:name/client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.get('/admin/realms/:name/clients/:id/default-client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.get('/admin/realms/:name/clients/:id/optional-client-scopes', () =>
        HttpResponse.json([]),
      ),
      http.put('/admin/realms/:name/clients/:id', async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeClient());
      }),
    );
  });

  it('is off for a client without the setting, and saves it when turned on', async () => {
    const user = userEvent.setup();
    renderPage();
    const box = await screen.findByLabelText(/require dpop-bound tokens/i);
    await screen.findByDisplayValue('My Application');
    expect(box).not.toBeChecked();

    await user.click(box);
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!['requireDpopBoundTokens']).toBe(true);
  });

  it('shows a client that requires DPoP', async () => {
    server.use(
      http.get('/admin/realms/:name/clients/:id', () =>
        HttpResponse.json(makeClient({ requireDpopBoundTokens: true })),
      ),
    );
    renderPage();
    const box = await screen.findByLabelText(/require dpop-bound tokens/i);
    await waitFor(() => expect(box).toBeChecked());
  });
});
