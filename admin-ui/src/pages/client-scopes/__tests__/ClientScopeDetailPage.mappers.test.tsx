import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import ClientScopeDetailPage from '../ClientScopeDetailPage';

const SCOPE_URL = '/admin/realms/:name/client-scopes/:scopeId';

function scope(protocolMappers: unknown[] = []) {
  return {
    id: 'scope-1',
    realmId: 'realm-1',
    name: 'profile',
    description: 'Profile claims',
    protocol: 'openid-connect',
    builtIn: false,
    protocolMappers,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function mapper(id: string, name: string, config: Record<string, unknown>) {
  return {
    id,
    clientScopeId: 'scope-1',
    name,
    protocol: 'openid-connect',
    mapperType: 'oidc-hardcoded-claim-mapper',
    config,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function renderPage() {
  return render(<ClientScopeDetailPage />, {
    initialUrl: '/console/realms/test-realm/client-scopes/scope-1',
    routePattern: '/console/realms/:name/client-scopes/:scopeId',
  });
}

/** The mapper form name field (the scope form above has a Name too). */
const mapperNameInput = () =>
  document.getElementById('mapperName') as HTMLInputElement;

const checkbox = (label: string) =>
  screen.getByRole('checkbox', { name: label });

describe('ClientScopeDetailPage protocol mapper token claims', () => {
  let posted: Record<string, unknown> | null;
  let put: Record<string, unknown> | null;

  beforeEach(() => {
    posted = null;
    put = null;
    server.use(
      http.get(SCOPE_URL, () =>
        HttpResponse.json(
          scope([
            // Stored before the switches: the access token only.
            mapper('m-legacy', 'legacy claim', {
              'claim.name': 'dept',
              'claim.value': 'x',
            }),
            mapper('m-id', 'id only', {
              'claim.name': 'team',
              'access.token.claim': 'false',
              'id.token.claim': 'true',
              'userinfo.token.claim': 'false',
            }),
          ]),
        ),
      ),
      http.post(`${SCOPE_URL}/protocol-mappers`, async ({ request }) => {
        posted = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: 'm-new', ...posted }, { status: 201 });
      }),
      http.put(
        `${SCOPE_URL}/protocol-mappers/:mapperId`,
        async ({ request, params }) => {
          put = {
            id: params.mapperId,
            ...((await request.json()) as Record<string, unknown>),
          };
          return HttpResponse.json(put);
        },
      ),
    );
  });

  it('saves only the description and keeps the scope name read-only', async () => {
    server.use(
      http.put(SCOPE_URL, async ({ request }) => {
        put = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(scope());
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const name = await screen.findByLabelText('Name', { selector: '#name' });
    expect(name).toHaveAttribute('readonly');
    const description = screen.getByLabelText('Description', { exact: true });
    await user.clear(description);
    await user.type(description, 'Updated scope description');
    await user.click(screen.getByRole('button', { name: 'Save', exact: true }));
    await waitFor(() =>
      expect(put).toEqual({ description: 'Updated scope description' }),
    );
  });

  it('offers the three token claim checkboxes, all on for a new mapper', async () => {
    renderPage();
    await screen.findByText('legacy claim');
    expect(checkbox('Add to access token')).toBeChecked();
    expect(checkbox('Add to ID token')).toBeChecked();
    expect(checkbox('Add to userinfo')).toBeChecked();
  });

  it('shows where each stored mapper adds its claims, read as the server reads it', async () => {
    renderPage();
    const legacyRow = (await screen.findByText('legacy claim')).closest('tr')!;
    expect(within(legacyRow).getByText('Access')).toBeInTheDocument();
    const idRow = screen.getByText('id only').closest('tr')!;
    expect(within(idRow).getByText('ID')).toBeInTheDocument();
  });

  it('adds a mapper with the switches from the checkboxes and the rest of the config from the JSON field', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('legacy claim');

    await user.type(mapperNameInput(), 'department');
    await user.selectOptions(
      screen.getByLabelText('Mapper Type'),
      'oidc-hardcoded-claim-mapper',
    );
    await user.click(checkbox('Add to userinfo'));
    const config = screen.getByLabelText(/config \(json/i);
    await user.clear(config);
    // A switch typed into the JSON is overridden by its checkbox.
    await user.type(
      config,
      '{{"claim.name":"dept","claim.value":"sales","id.token.claim":"false"}',
    );
    await user.click(screen.getByRole('button', { name: /^add mapper$/i }));

    await waitFor(() => expect(posted).not.toBeNull());
    expect(posted).toEqual({
      name: 'department',
      mapperType: 'oidc-hardcoded-claim-mapper',
      config: {
        'claim.name': 'dept',
        'claim.value': 'sales',
        'access.token.claim': 'true',
        'id.token.claim': 'true',
        'userinfo.token.claim': 'false',
      },
    });
  });

  it('offers the Keycloak realm role mapper and only the UserInfo switch for authentication claims', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('legacy claim');
    const type = screen.getByLabelText('Mapper Type');
    await user.selectOptions(type, 'oidc-usermodel-realm-role-mapper');
    expect(checkbox('Add to ID token')).toBeChecked();
    await user.selectOptions(type, 'oidc-acr-amr-mapper');
    expect(screen.queryByLabelText('Add to ID token')).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText('Add to access token'),
    ).not.toBeInTheDocument();
    expect(checkbox('Add to userinfo')).toBeChecked();
    await user.type(mapperNameInput(), 'authentication');
    await user.click(screen.getByRole('button', { name: /^add mapper$/i }));
    await waitFor(() =>
      expect(posted).toEqual({
        name: 'authentication',
        mapperType: 'oidc-acr-amr-mapper',
        config: {
          'access.token.claim': 'false',
          'id.token.claim': 'false',
          'userinfo.token.claim': 'true',
        },
      }),
    );
  });

  it('offers the group membership mapper, starting it with the groups claim and full paths', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('legacy claim');

    expect(
      screen.queryByText(/direct memberships only/i),
    ).not.toBeInTheDocument();
    await user.type(mapperNameInput(), 'groups');
    await user.selectOptions(
      screen.getByLabelText('Mapper Type'),
      'oidc-group-membership-mapper',
    );
    expect(screen.getByText(/direct memberships only/i)).toBeInTheDocument();
    expect(
      JSON.parse(
        (screen.getByLabelText(/config \(json/i) as HTMLTextAreaElement).value,
      ),
    ).toEqual({
      'claim.name': 'groups',
      'full.path': 'true',
    });
    await user.click(screen.getByRole('button', { name: /^add mapper$/i }));

    await waitFor(() => expect(posted).not.toBeNull());
    expect(posted).toEqual({
      name: 'groups',
      mapperType: 'oidc-group-membership-mapper',
      config: {
        'claim.name': 'groups',
        'full.path': 'true',
        'access.token.claim': 'true',
        'id.token.claim': 'true',
        'userinfo.token.claim': 'true',
      },
    });
  });

  it('keeps a config already typed when the group membership mapper is picked', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('legacy claim');

    const config = screen.getByLabelText(
      /config \(json/i,
    ) as HTMLTextAreaElement;
    await user.clear(config);
    await user.type(config, '{{"claim.name":"teams"}');
    await user.selectOptions(
      screen.getByLabelText('Mapper Type'),
      'oidc-group-membership-mapper',
    );
    expect(JSON.parse(config.value)).toEqual({ 'claim.name': 'teams' });
  });

  it('refuses config JSON that is not an object', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('legacy claim');
    await user.type(mapperNameInput(), 'bad');
    const config = screen.getByLabelText(/config \(json/i);
    await user.clear(config);
    await user.type(config, '[[1]');
    await user.click(screen.getByRole('button', { name: /^add mapper$/i }));
    expect(
      await screen.findByText('Invalid JSON in config field'),
    ).toBeInTheDocument();
    expect(posted).toBeNull();
  });

  it('edits a stored mapper: reads its switches into the checkboxes and saves them back with its config', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('legacy claim');

    await user.click(
      screen.getByRole('button', { name: 'Edit mapper legacy claim' }),
    );
    // Stored without switches: the access token only.
    expect(checkbox('Add to access token')).toBeChecked();
    expect(checkbox('Add to ID token')).not.toBeChecked();
    expect(checkbox('Add to userinfo')).not.toBeChecked();
    // The JSON field holds the rest of the config.
    expect(
      JSON.parse(
        (screen.getByLabelText(/config \(json/i) as HTMLTextAreaElement).value,
      ),
    ).toEqual({ 'claim.name': 'dept', 'claim.value': 'x' });
    expect(screen.getByLabelText(/mapper type/i)).toBeDisabled();

    await user.click(checkbox('Add to ID token'));
    await user.click(screen.getByRole('button', { name: /^save mapper$/i }));

    await waitFor(() => expect(put).not.toBeNull());
    expect(put).toEqual({
      id: 'm-legacy',
      name: 'legacy claim',
      config: {
        'claim.name': 'dept',
        'claim.value': 'x',
        'access.token.claim': 'true',
        'id.token.claim': 'true',
        'userinfo.token.claim': 'false',
      },
    });
    expect(posted).toBeNull();
  });

  it('cancelling an edit goes back to an empty new-mapper form', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('id only');
    await user.click(
      screen.getByRole('button', { name: 'Edit mapper id only' }),
    );
    expect(checkbox('Add to access token')).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(
      screen.getByRole('button', { name: /^add mapper$/i }),
    ).toBeInTheDocument();
    expect(mapperNameInput()).toHaveValue('');
    expect(checkbox('Add to access token')).toBeChecked();
    expect(checkbox('Add to ID token')).toBeChecked();
    expect(checkbox('Add to userinfo')).toBeChecked();
  });
});

it('keeps the protocol visible and reports an update failure next to the scope', async () => {
  server.use(
    http.get(SCOPE_URL, () => HttpResponse.json(scope())),
    http.put(SCOPE_URL, () =>
      HttpResponse.json({ message: 'Scope is locked' }, { status: 409 }),
    ),
  );
  renderPage();
  const description = await screen.findByDisplayValue('Profile claims');
  expect(
    within(description.closest('form')!).getByText('openid-connect'),
  ).toBeInTheDocument();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await within(description.closest('form')!).findByText('Scope is locked');
  expect(description).toHaveValue('Profile claims');
});
