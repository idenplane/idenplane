import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import IdpDetailPage from '../IdpDetailPage';
import type { IdentityProviderMapper } from '../../../types';

const IDP = '/admin/realms/:name/identity-providers/:alias';

const oidcIdp = {
  id: 'idp-1',
  realmId: 'r1',
  alias: 'entra',
  displayName: 'Entra ID',
  enabled: true,
  providerType: 'oidc',
  clientId: 'c',
  clientSecret: '••••••',
  authorizationUrl: 'https://login.example/auth',
  tokenUrl: 'https://login.example/token',
  userinfoUrl: null,
  jwksUrl: null,
  issuer: null,
  defaultScopes: 'openid',
  trustEmail: false,
  linkOnly: false,
  syncUserProfile: true,
  samlConfig: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const mapper = (
  over: Partial<IdentityProviderMapper>,
): IdentityProviderMapper => ({
  id: 'm-1',
  identityProviderId: 'idp-1',
  name: 'eng',
  mapperType: 'role',
  syncMode: 'FORCE',
  claim: 'groups',
  claimValue: 'engineering',
  target: 'developer',
  targetClientId: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

function renderDetail() {
  return render(<IdpDetailPage />, {
    initialUrl: '/console/realms/test-realm/identity-providers/entra',
    routePattern: '/console/realms/:name/identity-providers/:alias',
  });
}

describe('identity provider mappers in the admin console', () => {
  let mappers: IdentityProviderMapper[];

  beforeEach(() => {
    mappers = [
      mapper({}),
      mapper({
        id: 'm-2',
        name: 'everyone',
        syncMode: 'IMPORT',
        claim: null,
        claimValue: null,
        target: 'viewer',
        targetClientId: 'my-app',
      }),
      mapper({
        id: 'm-3',
        name: 'dept',
        mapperType: 'attribute',
        claim: 'department',
        claimValue: null,
        target: 'department',
      }),
    ];
    server.use(
      http.get(IDP, () => HttpResponse.json(oidcIdp)),
      http.get(`${IDP}/mappers`, () => HttpResponse.json(mappers)),
    );
  });

  it('lists what each mapper does', async () => {
    renderDetail();
    expect(
      await screen.findByText('groups = engineering → role developer'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('always → client role my-app/viewer'),
    ).toBeInTheDocument();
    expect(screen.getByText('department → department')).toBeInTheDocument();
    expect(screen.getByText('IMPORT')).toBeInTheDocument();
  });

  it('adds a claim-to-group mapper', async () => {
    let created: Record<string, unknown> | null = null;
    server.use(
      http.post(`${IDP}/mappers`, async ({ request }) => {
        created = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(mapper({ id: 'm-4', ...created }), {
          status: 201,
        });
      }),
    );
    const user = userEvent.setup();
    renderDetail();
    await screen.findByText('groups = engineering → role developer');

    await user.click(screen.getByRole('button', { name: 'Add Mapper' }));
    await user.type(screen.getByLabelText('Mapper Name *'), 'ops');
    await user.selectOptions(screen.getByLabelText('Type'), 'group');
    expect(screen.queryByLabelText('Client')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Claim'), 'groups');
    await user.type(screen.getByLabelText('Value'), 'operations');
    await user.type(screen.getByLabelText('Group *'), 'ops');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toEqual({
      name: 'ops',
      mapperType: 'group',
      syncMode: 'FORCE',
      claim: 'groups',
      claimValue: 'operations',
      claimValueRegex: false,
      target: 'ops',
      targetClientId: null,
    });
  });

  it('adds a regular-expression mapper, attribute mappers included', async () => {
    let created: Record<string, unknown> | null = null;
    server.use(
      http.post(`${IDP}/mappers`, async ({ request }) => {
        created = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(mapper({ id: 'm-4', ...created }), {
          status: 201,
        });
      }),
    );
    const user = userEvent.setup();
    renderDetail();
    await screen.findByText('groups = engineering → role developer');

    await user.click(screen.getByRole('button', { name: 'Add Mapper' }));
    await user.type(screen.getByLabelText('Mapper Name *'), 'corp-mail');
    await user.selectOptions(screen.getByLabelText('Type'), 'attribute');
    expect(screen.queryByLabelText('Value')).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('Regular expression'));
    await user.type(screen.getByLabelText('Claim *'), 'emails');
    await user.type(screen.getByLabelText('Pattern *'), '.+@corp[[.]example');
    await user.type(screen.getByLabelText('User Attribute *'), 'workEmail');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toMatchObject({
      mapperType: 'attribute',
      claim: 'emails',
      claimValue: '.+@corp[.]example',
      claimValueRegex: true,
      target: 'workEmail',
    });
  });

  it('describes a regular-expression mapper', async () => {
    mappers = [
      mapper({ claimValue: 'eng-.*', claimValueRegex: true }),
    ];
    renderDetail();
    expect(
      await screen.findByText('groups matches /eng-.*/ → role developer'),
    ).toBeInTheDocument();
  });

  it("shows the server's refusal", async () => {
    server.use(
      http.post(`${IDP}/mappers`, () =>
        HttpResponse.json(
          { statusCode: 400, message: "realm role 'nope' not found" },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderDetail();
    await screen.findByText('groups = engineering → role developer');
    await user.click(screen.getByRole('button', { name: 'Add Mapper' }));
    await user.type(screen.getByLabelText('Mapper Name *'), 'x');
    await user.type(screen.getByLabelText('Role *'), 'nope');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(
      await screen.findByText("realm role 'nope' not found"),
    ).toBeInTheDocument();
  });

  it('deletes a mapper after confirmation', async () => {
    let deleted: string | null = null;
    server.use(
      http.delete(`${IDP}/mappers/:mapperId`, ({ params }) => {
        deleted = params['mapperId'] as string;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderDetail();
    await user.click(
      await screen.findByRole('button', { name: 'Delete mapper eng' }),
    );
    expect(screen.getByText(/What it already gave/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(deleted).toBe('m-1'));
  });
});
