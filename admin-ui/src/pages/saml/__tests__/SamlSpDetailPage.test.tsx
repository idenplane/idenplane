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
  sloBinding: 'redirect',
  frontchannelLogout: true,
  signatureAlgorithm: 'rsa-sha256',
  idpInitiatedSsoEnabled: false,
  idpInitiatedSsoUrlName: null,
  idpInitiatedSsoRelayState: null,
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

describe('SAML service provider logout, signing and IdP-initiated SSO settings', () => {
  let current: SamlServiceProvider;
  let saved: Record<string, unknown> | null;

  beforeEach(() => {
    current = sp({
      sloUrl: 'https://app.example/slo',
      sloBinding: 'post',
      frontchannelLogout: false,
      signatureAlgorithm: 'rsa-sha512',
      idpInitiatedSsoEnabled: true,
      idpInitiatedSsoUrlName: 'app',
      idpInitiatedSsoRelayState: '/home',
    });
    saved = null;
    server.use(
      http.get(BASE, () => HttpResponse.json(current)),
      http.put(BASE, async ({ request }) => {
        saved = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(current);
      }),
    );
  });

  it('shows the stored settings and the IdP-initiated link, and saves the edits', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'App' });

    expect(screen.getByLabelText('SLO Binding')).toHaveValue('post');
    expect(screen.getByLabelText(/Front-channel logout/)).not.toBeChecked();
    expect(screen.getByLabelText('Signature Algorithm')).toHaveValue('rsa-sha512');
    expect(screen.getByLabelText('Allow IdP-initiated SSO')).toBeChecked();
    expect(screen.getByLabelText('Default RelayState')).toHaveValue('/home');
    expect(screen.getByLabelText('IdP-initiated SSO Link')).toHaveValue(
      `${window.location.origin}/realms/test-realm/protocol/saml/clients/app`,
    );

    await user.click(screen.getByLabelText('Enabled'));
    await user.selectOptions(screen.getByLabelText('SLO Binding'), 'redirect');
    await user.click(screen.getByLabelText(/Front-channel logout/));
    const urlName = screen.getByLabelText(/IdP-initiated SSO URL Name/);
    await user.clear(urlName);
    await user.type(urlName, 'app-2');
    expect(screen.getByLabelText('IdP-initiated SSO Link')).toHaveValue(
      `${window.location.origin}/realms/test-realm/protocol/saml/clients/app-2`,
    );
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).toMatchObject({
      enabled: false,
      sloUrl: 'https://app.example/slo',
      sloBinding: 'redirect',
      frontchannelLogout: true,
      signatureAlgorithm: 'rsa-sha512',
      idpInitiatedSsoEnabled: true,
      idpInitiatedSsoUrlName: 'app-2',
      idpInitiatedSsoRelayState: '/home',
    });
  });

  it('hides the link and clears the name when IdP-initiated SSO is turned off', async () => {
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'App' });

    await user.click(screen.getByLabelText('Allow IdP-initiated SSO'));
    await user.clear(screen.getByLabelText(/IdP-initiated SSO URL Name/));
    expect(screen.queryByLabelText('IdP-initiated SSO Link')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).toMatchObject({
      idpInitiatedSsoEnabled: false,
      idpInitiatedSsoUrlName: null,
    });
  });

  it('updates the form from metadata, shows the warnings, and saves only on Save', async () => {
    let metadataBody: Record<string, unknown> | null = null;
    server.use(
      http.post(
        '/admin/realms/:name/saml-service-providers/metadata',
        async ({ request }) => {
          metadataBody = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json({
            fields: {
              entityId: 'https://app.example/saml2',
              acsUrl: 'https://app.example/saml2/acs',
              validRedirectUris: ['https://app.example/*'],
              sloUrl: 'https://app.example/saml2/slo',
              sloBinding: 'redirect',
              certificate: 'MIIBCERT',
              nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
              signAssertions: false,
            },
            warnings: ['The metadata lists 2 ACS endpoints; the first is used.'],
          });
        },
      ),
    );
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'App' });

    await user.click(screen.getByRole('button', { name: 'Update from metadata' }));
    await user.click(screen.getByLabelText('Metadata XML'));
    await user.paste('<EntityDescriptor entityID="https://app.example/saml2"/>');
    await user.click(screen.getByRole('button', { name: 'Import metadata' }));

    expect(await screen.findByText(/Filled from the metadata/)).toBeInTheDocument();
    expect(metadataBody).toEqual({
      xml: '<EntityDescriptor entityID="https://app.example/saml2"/>',
    });
    expect(screen.getByText(/the first is used/)).toBeInTheDocument();
    expect(screen.getByLabelText('Entity ID *')).toHaveValue('https://app.example/saml2');
    expect(screen.getByLabelText('ACS URL *')).toHaveValue('https://app.example/saml2/acs');
    expect(screen.getByLabelText('SLO Binding')).toHaveValue('redirect');
    expect(screen.getByLabelText('Certificate')).toHaveValue('MIIBCERT');
    expect(screen.getByLabelText('Valid Redirect URIs')).toHaveValue('https://app.example/*');
    expect(saved).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).toMatchObject({
      name: 'App',
      entityId: 'https://app.example/saml2',
      acsUrl: 'https://app.example/saml2/acs',
      validRedirectUris: ['https://app.example/*'],
      sloUrl: 'https://app.example/saml2/slo',
      sloBinding: 'redirect',
      certificate: 'MIIBCERT',
      nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
      signAssertions: false,
      // Not in metadata: kept as stored.
      signResponses: true,
      frontchannelLogout: false,
      signatureAlgorithm: 'rsa-sha512',
      idpInitiatedSsoUrlName: 'app',
    });
  });

  it('shows why the metadata could not be read', async () => {
    server.use(
      http.post('/admin/realms/:name/saml-service-providers/metadata', () =>
        HttpResponse.json(
          { statusCode: 400, message: 'The metadata has no SPSSODescriptor' },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderDetail();
    await screen.findByRole('heading', { name: 'App' });

    await user.click(screen.getByRole('button', { name: 'Update from metadata' }));
    await user.type(screen.getByLabelText('…or metadata URL'), 'https://app.example/metadata');
    await user.click(screen.getByRole('button', { name: 'Import metadata' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The metadata has no SPSSODescriptor',
    );
    expect(screen.getByLabelText('Entity ID *')).toHaveValue('https://app.example/saml');
  });
});
