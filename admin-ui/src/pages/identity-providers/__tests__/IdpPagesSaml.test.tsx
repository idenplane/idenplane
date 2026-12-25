import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import IdpCreatePage from '../IdpCreatePage';
import IdpListPage from '../IdpListPage';
import IdpDetailPage from '../IdpDetailPage';

const PEM = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----';

const samlIdp = {
  id: 'idp-1',
  realmId: 'r1',
  alias: 'okta',
  displayName: 'Okta',
  enabled: true,
  providerType: 'saml',
  clientId: '',
  clientSecret: '••••••',
  authorizationUrl: '',
  tokenUrl: '',
  userinfoUrl: null,
  jwksUrl: null,
  issuer: null,
  defaultScopes: '',
  trustEmail: false,
  linkOnly: false,
  syncUserProfile: true,
  samlConfig: {
    entityId: 'https://okta.example/saml',
    ssoUrl: 'https://okta.example/sso',
    ssoBinding: 'redirect',
    signingCertificates: [PEM],
    nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
    signAuthnRequests: false,
    wantAssertionsSigned: true,
    wantResponseSigned: false,
    allowSha1: false,
    wantAssertionsEncrypted: false,
    allowRsa15KeyTransport: false,
    sloUrl: null,
    sloBinding: 'redirect',
    clockSkewSeconds: 60,
    subjectAttribute: null,
    usernameSource: 'email',
    attributes: {},
  },
  samlSp: {
    entityId:
      'https://iam.example.com/realms/test-realm/broker/okta/saml/metadata',
    acsUrl: 'https://iam.example.com/realms/test-realm/broker/okta/saml/acs',
    metadataUrl:
      'https://iam.example.com/realms/test-realm/broker/okta/saml/metadata',
    sloUrl: 'https://iam.example.com/realms/test-realm/broker/okta/saml/slo',
  },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

describe('SAML identity providers in the admin console', () => {
  it('the create form has a SAML variant: metadata import fills it, the OIDC fields go away, samlConfig is sent', async () => {
    let created: Record<string, unknown> | null = null;
    let finishImport!: () => void;
    const importing = new Promise<void>((resolve) => {
      finishImport = resolve;
    });
    server.use(
      http.post(
        '/admin/realms/:name/identity-providers/saml-metadata',
        async ({ request }) => {
          const body = (await request.json()) as { xml?: string };
          expect(body.xml).toContain('EntityDescriptor');
          await importing;
          return HttpResponse.json({
            entityId: 'https://sts.windows.net/tenant/',
            ssoUrl: 'https://login.microsoftonline.com/tenant/saml2',
            ssoBinding: 'redirect',
            signingCertificates: [PEM],
            nameIdFormat:
              'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
            sloUrl: 'https://login.microsoftonline.com/tenant/saml2/logout',
            sloBinding: 'post',
          });
        },
      ),
      http.post(
        '/admin/realms/:name/identity-providers',
        async ({ request }) => {
          created = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json(
            { ...samlIdp, alias: 'entra' },
            { status: 201 },
          );
        },
      ),
    );
    const user = userEvent.setup();
    render(
      <Routes>
        <Route
          path="/console/realms/:name/identity-providers/create"
          element={<IdpCreatePage />}
        />
        <Route
          path="/console/realms/:name/identity-providers/entra"
          element={<h1>Entra details</h1>}
        />
      </Routes>,
      { initialUrl: '/console/realms/test-realm/identity-providers/create' },
    );

    await user.type(screen.getByLabelText(/^alias/i), 'entra');
    await user.selectOptions(screen.getByLabelText(/provider type/i), 'saml');

    expect(screen.queryByLabelText(/client id/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^ACS URL/i)).toHaveValue(
      `${window.location.origin}/realms/test-realm/broker/entra/saml/acs`,
    );

    await user.click(screen.getByLabelText(/metadata xml/i));
    await user.paste('<EntityDescriptor entityID="x"/>');
    await user.click(screen.getByRole('button', { name: /import metadata/i }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled(),
    );
    expect(screen.getByLabelText(/provider type/i)).toBeDisabled();
    finishImport();
    expect(
      await screen.findByText(/filled from the metadata/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/idp entity id/i)).toHaveValue(
      'https://sts.windows.net/tenant/',
    );
    // With a logout URL, the SP's own SLO endpoint is shown to register.
    expect(screen.getByLabelText(/^sp single logout url$/i)).toHaveValue(
      `${window.location.origin}/realms/test-realm/broker/entra/saml/slo`,
    );
    expect(screen.getByLabelText(/^logout binding$/i)).toHaveValue('post');
    await user.click(screen.getByLabelText(/require encrypted assertions/i));

    await user.click(screen.getByRole('button', { name: /^create$/i }));
    expect(
      await screen.findByRole('heading', { name: 'Entra details' }),
    ).toBeVisible();
    expect(await screen.findByText('Identity provider created.')).toBeVisible();
    expect(created).toMatchObject({
      alias: 'entra',
      providerType: 'saml',
      samlConfig: {
        entityId: 'https://sts.windows.net/tenant/',
        ssoUrl: 'https://login.microsoftonline.com/tenant/saml2',
        signingCertificates: [PEM],
        wantAssertionsSigned: true,
        allowSha1: false,
        wantAssertionsEncrypted: true,
        allowRsa15KeyTransport: false,
        sloUrl: 'https://login.microsoftonline.com/tenant/saml2/logout',
        sloBinding: 'post',
      },
    });
    expect(created).not.toHaveProperty('clientId');
  });

  it('reloads a failed provider list and exposes the empty state', async () => {
    const list = '/admin/realms/test-realm/identity-providers';
    server.use(
      http.get(list, () => HttpResponse.json({}, { status: 503 }), {
        once: true,
      }),
      http.get(list, () => HttpResponse.json([])),
    );
    const user = userEvent.setup();
    render(<IdpListPage />, {
      initialUrl: '/console/realms/test-realm/identity-providers',
      routePattern: '/console/realms/:name/identity-providers',
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load identity providers.',
    );
    expect(
      screen.queryByText('No identity providers configured.'),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByText('No identity providers configured.'),
    ).toBeVisible();
  });

  it('a SAML provider shows its SP metadata URL to copy, and no "not supported" label', async () => {
    server.use(
      http.get('/admin/realms/:name/identity-providers/:alias', () =>
        HttpResponse.json(samlIdp),
      ),
    );
    render(<IdpDetailPage />, {
      initialUrl: '/console/realms/test-realm/identity-providers/okta',
      routePattern: '/console/realms/:name/identity-providers/:alias',
    });
    expect(await screen.findByLabelText(/^sp metadata url$/i)).toHaveValue(
      samlIdp.samlSp.metadataUrl,
    );
    const user = userEvent.setup();
    await user.click(
      screen.getByRole('button', { name: /copy sp metadata url/i }),
    );
    expect(await screen.findByText('Copied')).toBeVisible();
    expect(await navigator.clipboard.readText()).toBe(
      samlIdp.samlSp.metadataUrl,
    );
    expect(screen.getByLabelText(/provider type/i)).toHaveValue('saml');
    expect(screen.queryByText(/not supported\)/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/idp signing certificates/i)).toHaveValue(PEM);
    // No logout URL: no SP logout endpoint to register.
    expect(
      screen.queryByLabelText(/^sp single logout url$/i),
    ).not.toBeInTheDocument();
    expect(
      screen.getByLabelText(/require encrypted assertions/i),
    ).not.toBeChecked();
  });
});
