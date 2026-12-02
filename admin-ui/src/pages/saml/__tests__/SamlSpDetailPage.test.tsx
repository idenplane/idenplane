import { describe, it, expect, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import SamlSpDetailPage from '../SamlSpDetailPage';
import {
  samlAttributesFormFrom,
  samlAttributesFromForm,
} from '../samlAttributesForm';
import type { SamlServiceProvider } from '../../../types';

const BASE = '/admin/realms/:name/saml-service-providers/:id';

const sp = (over: Partial<SamlServiceProvider> = {}): SamlServiceProvider => ({
  id: 'sp-1',
  realmId: 'r1',
  entityId: 'https://app.example/saml',
  name: 'App',
  enabled: true,
  acsUrl: 'https://app.example/acs',
  sloUrl: null,
  certificate: null,
  nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  signAssertions: true,
  signResponses: true,
  attributeStatements: {},
  validRedirectUris: [],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

function renderDetail() {
  return render(<SamlSpDetailPage />, {
    initialUrl: '/console/realms/test-realm/saml-providers/sp-1',
    routePattern: '/console/realms/:name/saml-providers/:id',
  });
}

describe('SAML service provider attributes', () => {
  let current: SamlServiceProvider;
  let saved: Record<string, unknown> | null;

  beforeEach(() => {
    current = sp();
    saved = null;
    server.use(
      http.get(BASE, () => HttpResponse.json(current)),
      http.put(BASE, async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(current);
      }),
    );
  });

  it('a provider without settings sends the five defaults only', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'App' });
    expect(screen.getByLabelText(/Send email, firstName/)).toBeChecked();
    expect(screen.getByLabelText(/Send the user's roles/)).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!['attributeStatements']).toEqual({
      includeDefaults: true,
      roles: null,
      groups: null,
      attributes: [],
    });
  });

  it('adds the role and group lists and a fixed attribute', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'App' });

    await user.click(screen.getByLabelText(/Send the user's roles/));
    const rolesName = screen.getByLabelText('Roles Attribute Name *');
    await user.clear(rolesName);
    await user.type(rolesName, 'https://aws.amazon.com/SAML/Attributes/Role');
    await user.type(
      screen.getByLabelText('Also the Roles of Client'),
      'my-app',
    );
    await user.click(screen.getByLabelText(/Send the user's groups/));
    await user.click(screen.getByLabelText(/Full path/));
    await user.click(screen.getByRole('button', { name: 'Add Attribute' }));
    await user.type(screen.getByLabelText('Name'), 'tenant');
    await user.selectOptions(screen.getByLabelText('Source'), 'static');
    await user.type(screen.getByLabelText('Value'), 'acme');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved!['attributeStatements']).toEqual({
      includeDefaults: true,
      roles: {
        name: 'https://aws.amazon.com/SAML/Attributes/Role',
        clientId: 'my-app',
      },
      groups: { name: 'groups', fullPath: true },
      attributes: [{ name: 'tenant', source: 'static', value: 'acme' }],
    });
  });

  it('shows a stored setting and the server refusal', async () => {
    current = sp({
      attributeStatements: {
        includeDefaults: false,
        groups: { name: 'memberOf', fullPath: false },
        attributes: [
          { name: 'dept', source: 'user-attribute', value: 'department' },
        ],
      },
    });
    server.use(
      http.put(BASE, () =>
        HttpResponse.json(
          {
            statusCode: 400,
            message: [
              "attributeStatements: 'department' is neither a user field",
            ],
          },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'App' });
    expect(screen.getByLabelText(/Send email, firstName/)).not.toBeChecked();
    expect(screen.getByLabelText('Groups Attribute Name *')).toHaveValue(
      'memberOf',
    );
    expect(screen.getByLabelText('User Attribute')).toHaveValue('department');

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "'department' is neither a user field",
    );
  });

  it('keeps name formats the form does not edit', () => {
    const stored = {
      roles: { name: 'Role', nameFormat: 'uri' },
      attributes: [
        {
          name: 'a',
          source: 'static' as const,
          value: 'x',
          nameFormat: 'unspecified',
        },
      ],
    };
    expect(
      samlAttributesFromForm(samlAttributesFormFrom(stored), stored),
    ).toEqual({
      includeDefaults: true,
      roles: { name: 'Role', clientId: null, nameFormat: 'uri' },
      groups: null,
      attributes: [
        { name: 'a', source: 'static', value: 'x', nameFormat: 'unspecified' },
      ],
    });
  });
});
