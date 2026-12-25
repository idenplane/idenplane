import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../test/mocks/server';
import { render } from '../../../test/utils';
import SamlSpCreatePage from '../SamlSpCreatePage';

describe('SAML service provider create page', () => {
  it('imports SP metadata from a URL, shows the warnings, and creates with the new settings', async () => {
    let metadataBody: Record<string, unknown> | null = null;
    let created: Record<string, unknown> | null = null;
    server.use(
      http.post(
        '/admin/realms/:name/saml-service-providers/metadata',
        async ({ request }) => {
          metadataBody = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json({
            fields: {
              entityId: 'https://app.example/saml',
              acsUrl: 'https://app.example/acs',
              validRedirectUris: ['https://app.example/*'],
              sloUrl: 'https://app.example/slo',
              sloBinding: 'post',
              certificate: null,
              nameIdFormat:
                'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
            },
            warnings: ['The metadata has no signing certificate.'],
          });
        },
      ),
      http.post(
        '/admin/realms/:name/saml-service-providers',
        async ({ request }) => {
          created = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json({ id: 'sp-1', ...created }, { status: 201 });
        },
      ),
    );
    const user = userEvent.setup();
    render(
      <Routes>
        <Route
          path="/console/realms/:name/saml-providers/create"
          element={<SamlSpCreatePage />}
        />
        <Route
          path="/console/realms/:name/saml-providers/sp-1"
          element={<h1>Application details</h1>}
        />
      </Routes>,
      { initialUrl: '/console/realms/test-realm/saml-providers/create' },
    );

    expect(screen.getByLabelText('Allow IdP-initiated SSO')).not.toBeChecked();
    expect(
      screen.getByText(/cannot be tied to a request the service provider made/),
    ).toBeInTheDocument();

    await user.type(
      screen.getByLabelText('…or metadata URL'),
      'https://app.example/metadata',
    );
    await user.click(screen.getByRole('button', { name: 'Import metadata' }));
    expect(
      await screen.findByText(/Filled from the metadata/),
    ).toBeInTheDocument();
    expect(metadataBody).toEqual({ url: 'https://app.example/metadata' });
    expect(
      screen.getByText('The metadata has no signing certificate.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Entity ID *')).toHaveValue(
      'https://app.example/saml',
    );
    expect(screen.getByLabelText('SLO Binding')).toHaveValue('post');

    await user.type(screen.getByLabelText('Name *'), 'App');
    await user.selectOptions(
      screen.getByLabelText('Signature Algorithm'),
      'rsa-sha512',
    );
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(
      await screen.findByRole('heading', { name: 'Application details' }),
    ).toBeVisible();
    expect(
      await screen.findByText('SAML service provider created.'),
    ).toBeVisible();
    expect(created).toEqual({
      name: 'App',
      entityId: 'https://app.example/saml',
      enabled: true,
      acsUrl: 'https://app.example/acs',
      sloUrl: 'https://app.example/slo',
      sloBinding: 'post',
      frontchannelLogout: true,
      validRedirectUris: ['https://app.example/*'],
      certificate: null,
      signAssertions: true,
      signResponses: true,
      signatureAlgorithm: 'rsa-sha512',
      nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      idpInitiatedSsoEnabled: false,
      idpInitiatedSsoUrlName: null,
      idpInitiatedSsoRelayState: null,
    });
  });
});
