import { keycloakSamlServiceProvider } from './keycloak-saml-clients.js';
import { makeFakeIdp } from '../broker/saml/__mocks__/fake-saml-idp.js';
import type { KeycloakClient } from './keycloak-types.js';

const pemBody = (pem: string) =>
  pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');

describe('keycloakSamlServiceProvider', () => {
  const base: KeycloakClient = {
    clientId: 'https://sp.example.test/metadata',
    name: 'Example SP',
    protocol: 'saml',
    redirectUris: ['https://sp.example.test/*'],
    attributes: {
      saml_assertion_consumer_url_post: 'https://sp.example.test/acs',
    },
  };

  it('maps ACS, SLO, NameID format, signing and IdP-initiated SSO', async () => {
    const sp = await makeFakeIdp('https://sp.example.test/metadata');
    const result = keycloakSamlServiceProvider({
      ...base,
      frontchannelLogout: true,
      attributes: {
        ...base.attributes,
        saml_single_logout_service_url_redirect: 'https://sp.example.test/slo',
        'saml.client.signature': 'true',
        'saml.signing.certificate': pemBody(sp.certificatePem),
        'saml.assertion.signature': 'true',
        'saml.server.signature': 'false',
        'saml.signature.algorithm': 'RSA_SHA512',
        saml_name_id_format: 'email',
        saml_idp_initiated_sso_url_name: 'example',
        saml_idp_initiated_sso_relay_state: '/home',
      },
    });
    expect(result.data).toEqual(
      expect.objectContaining({
        entityId: 'https://sp.example.test/metadata',
        name: 'Example SP',
        acsUrl: 'https://sp.example.test/acs',
        sloUrl: 'https://sp.example.test/slo',
        sloBinding: 'redirect',
        frontchannelLogout: true,
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
        signAssertions: true,
        signResponses: false,
        signatureAlgorithm: 'rsa-sha512',
        idpInitiatedSsoEnabled: true,
        idpInitiatedSsoUrlName: 'example',
        idpInitiatedSsoRelayState: '/home',
      }),
    );
    expect(result.data?.certificate).toContain('BEGIN CERTIFICATE');
    // The wildcard redirect URI is reported, not imported.
    expect(result.data?.validRedirectUris).toEqual([]);
    expect(result.warnings.join(' ')).toContain('wildcard');
  });

  it("keeps Keycloak's defaults: unspecified NameID, document signed, no IdP-initiated SSO", () => {
    const result = keycloakSamlServiceProvider(base);
    expect(result.data).toEqual(
      expect.objectContaining({
        nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
        signAssertions: false,
        signResponses: true,
        signatureAlgorithm: 'rsa-sha256',
        sloUrl: null,
        certificate: null,
        idpInitiatedSsoEnabled: false,
        idpInitiatedSsoUrlName: null,
      }),
    );
  });

  it('uses the POST single logout URL with the POST binding', () => {
    const result = keycloakSamlServiceProvider({
      ...base,
      frontchannelLogout: false,
      attributes: {
        ...base.attributes,
        saml_single_logout_service_url_post: 'https://sp.example.test/slo-post',
      },
    });
    expect(result.data).toEqual(
      expect.objectContaining({
        sloUrl: 'https://sp.example.test/slo-post',
        sloBinding: 'post',
        frontchannelLogout: false,
      }),
    );
  });

  it('falls back to the Master SAML Processing URL, then an exact redirect URI', () => {
    expect(
      keycloakSamlServiceProvider({
        ...base,
        attributes: {},
        adminUrl: 'https://sp.example.test/saml',
      }).data?.acsUrl,
    ).toBe('https://sp.example.test/saml');
    const exact = keycloakSamlServiceProvider({
      ...base,
      attributes: {},
      redirectUris: ['https://sp.example.test/a', 'https://sp.example.test/b'],
    });
    expect(exact.data?.acsUrl).toBe('https://sp.example.test/a');
    expect(exact.data?.validRedirectUris).toEqual([
      'https://sp.example.test/b',
    ]);
  });

  it('skips a client with no usable ACS URL, and says why', () => {
    const result = keycloakSamlServiceProvider({
      ...base,
      attributes: {},
      redirectUris: ['https://sp.example.test/*'],
    });
    expect(result.data).toBeNull();
    expect(result.skipReason).toContain('no HTTP-POST assertion consumer URL');
  });

  it('warns about what it cannot carry over', () => {
    const result = keycloakSamlServiceProvider({
      ...base,
      attributes: {
        ...base.attributes,
        'saml.encrypt': 'true',
        'saml.client.signature': 'true',
        'saml.signing.certificate': 'not-a-certificate',
        'saml.signature.algorithm': 'RSA_SHA1',
        saml_name_id_format: 'kerberos',
        saml_idp_initiated_sso_url_name: 'has spaces',
        saml_single_logout_service_url_soap: 'https://sp.example.test/soap',
      },
    });
    const text = result.warnings.join('\n');
    expect(text).toContain('encryption');
    expect(text).toContain('certificate cannot be read');
    expect(text).toContain('RSA_SHA1');
    expect(text).toContain("'kerberos'");
    expect(text).toContain('IdP-initiated SSO is off');
    expect(text).toContain('SOAP');
    expect(result.data).toEqual(
      expect.objectContaining({
        certificate: null,
        signatureAlgorithm: 'rsa-sha256',
        idpInitiatedSsoEnabled: false,
        sloUrl: null,
      }),
    );
  });
});
