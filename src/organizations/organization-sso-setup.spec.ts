import {
  SsoSetupError,
  countJwksKeys,
  httpsUrl,
  readOidcDiscovery,
  readSamlMetadata,
  type SsoHttp,
} from './organization-sso-setup.js';
import { pemBody } from '../broker/saml/saml-sp-credentials.js';
import { makeFakeIdp } from '../broker/saml/__mocks__/fake-saml-idp.js';

const ISSUER = 'https://login.acme.example';

function discovery(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    userinfo_endpoint: `${ISSUER}/userinfo`,
    jwks_uri: `${ISSUER}/keys`,
    ...overrides,
  });
}

function fakeHttp(body: string): SsoHttp & {
  get: jest.Mock;
  assertPublic: jest.Mock;
} {
  return {
    get: jest.fn().mockResolvedValue(body),
    assertPublic: jest.fn().mockResolvedValue(undefined),
  };
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof SsoSetupError) return err.key;
    throw err;
  }
  throw new Error('expected a failure');
}

describe('httpsUrl', () => {
  it('accepts https URLs only, without credentials or fragment', () => {
    expect(httpsUrl(' https://a.example/x ')).toBe('https://a.example/x');
    for (const bad of [
      'http://a.example',
      'javascript:alert(1)',
      'https://user:pw@a.example',
      'https://a.example/#x',
      'not a url',
      42,
    ]) {
      expect(httpsUrl(bad)).toBeNull();
    }
  });
});

describe('readOidcDiscovery', () => {
  it('reads the endpoints from the issuer’s discovery document', async () => {
    const http = fakeHttp(discovery());
    await expect(readOidcDiscovery(`${ISSUER}/`, http)).resolves.toEqual({
      discoveryUrl: `${ISSUER}/.well-known/openid-configuration`,
      issuer: ISSUER,
      authorizationUrl: `${ISSUER}/authorize`,
      tokenUrl: `${ISSUER}/token`,
      userinfoUrl: `${ISSUER}/userinfo`,
      jwksUrl: `${ISSUER}/keys`,
    });
    expect(http.get).toHaveBeenCalledWith(
      `${ISSUER}/.well-known/openid-configuration`,
      'application/json',
      'msgOrgSsoDiscoveryFailed',
    );
  });

  it('accepts the full discovery URL', async () => {
    const http = fakeHttp(discovery());
    await readOidcDiscovery(`${ISSUER}/.well-known/openid-configuration`, http);
    expect(http.get.mock.calls[0][0]).toBe(
      `${ISSUER}/.well-known/openid-configuration`,
    );
  });

  it('checks that the server-side endpoints are public addresses', async () => {
    const http = fakeHttp(discovery());
    await readOidcDiscovery(ISSUER, http);
    expect(http.assertPublic.mock.calls.map((c) => c[0])).toEqual([
      `${ISSUER}/token`,
      `${ISSUER}/keys`,
      `${ISSUER}/userinfo`,
    ]);
    http.assertPublic.mockRejectedValueOnce(
      new SsoSetupError('msgOrgSsoUrlNotPublic'),
    );
    expect(await failure(readOidcDiscovery(ISSUER, http))).toBe(
      'msgOrgSsoUrlNotPublic',
    );
  });

  it('refuses another issuer than the address names', async () => {
    const http = fakeHttp(discovery({ issuer: 'https://evil.example' }));
    expect(await failure(readOidcDiscovery(ISSUER, http))).toBe(
      'msgOrgSsoIssuerMismatch',
    );
  });

  it('refuses http, missing endpoints and a non-JSON answer', async () => {
    expect(
      await failure(
        readOidcDiscovery('http://login.acme.example', fakeHttp('')),
      ),
    ).toBe('msgOrgSsoDiscoveryInvalid');
    expect(
      await failure(
        readOidcDiscovery(
          ISSUER,
          fakeHttp(
            discovery({ token_endpoint: 'http://login.acme.example/t' }),
          ),
        ),
      ),
    ).toBe('msgOrgSsoDiscoveryInvalid');
    expect(
      await failure(
        readOidcDiscovery(ISSUER, fakeHttp(discovery({ jwks_uri: undefined }))),
      ),
    ).toBe('msgOrgSsoDiscoveryInvalid');
    expect(await failure(readOidcDiscovery(ISSUER, fakeHttp('<html>')))).toBe(
      'msgOrgSsoDiscoveryFailed',
    );
  });
});

describe('countJwksKeys', () => {
  it('counts the published keys', async () => {
    await expect(
      countJwksKeys(`${ISSUER}/keys`, fakeHttp('{"keys":[{},{}]}')),
    ).resolves.toBe(2);
    await expect(countJwksKeys(`${ISSUER}/keys`, fakeHttp('{}'))).resolves.toBe(
      0,
    );
    expect(
      await failure(countJwksKeys(`${ISSUER}/keys`, fakeHttp('nope'))),
    ).toBe('msgOrgSsoTestKeysFailed');
  });
});

describe('readSamlMetadata', () => {
  it('refuses a non-https metadata URL and invalid metadata', async () => {
    expect(
      await failure(
        readSamlMetadata({ url: 'http://idp.example/md' }, fakeHttp('')),
      ),
    ).toBe('msgOrgSsoMetadataFailed');
    expect(
      await failure(readSamlMetadata({ xml: '<not-metadata/>' }, fakeHttp(''))),
    ).toBe('msgOrgSsoMetadataFailed');
    expect(
      await failure(
        readSamlMetadata(
          { xml: '<!DOCTYPE x [<!ENTITY e "x">]><x/>' },
          fakeHttp(''),
        ),
      ),
    ).toBe('msgOrgSsoMetadataFailed');
  });

  it('reads valid metadata into a checked SAML configuration', async () => {
    const idp = await makeFakeIdp();
    const xml = `<?xml version="1.0"?>
<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://idp.acme.example/">
  <IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <KeyDescriptor use="signing"><KeyInfo xmlns="http://www.w3.org/2000/09/xmldsig#"><X509Data><X509Certificate>${pemBody(idp.certificatePem)}</X509Certificate></X509Data></KeyInfo></KeyDescriptor>
    <NameIDFormat>urn:oasis:names:tc:SAML:2.0:nameid-format:persistent</NameIDFormat>
    <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.acme.example/sso"/>
  </IDPSSODescriptor>
</EntityDescriptor>`;
    const http = fakeHttp(xml);
    const setup = await readSamlMetadata(
      { url: 'https://idp.acme.example/md' },
      http,
    );
    expect(setup.metadataUrl).toBe('https://idp.acme.example/md');
    expect(setup.config).toEqual(
      expect.objectContaining({
        entityId: 'https://idp.acme.example/',
        ssoUrl: 'https://idp.acme.example/sso',
        ssoBinding: 'redirect',
      }),
    );
    expect(setup.config.signingCertificates).toHaveLength(1);

    // Pasted XML wins over a URL, and nothing is fetched.
    const pasted = await readSamlMetadata(
      { xml, url: 'https://x.example' },
      fakeHttp(''),
    );
    expect(pasted.metadataUrl).toBeNull();
  });

  it('fetches the metadata URL through the SSRF-safe client', async () => {
    const http = fakeHttp('<not-metadata/>');
    await failure(readSamlMetadata({ url: 'https://idp.example/md' }, http));
    expect(http.get).toHaveBeenCalledWith(
      'https://idp.example/md',
      expect.stringContaining('xml'),
      'msgOrgSsoMetadataFailed',
    );
  });
});
