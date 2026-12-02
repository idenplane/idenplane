import { describe, it, expect } from 'vitest';
import {
  applySpMetadata,
  emptySamlSpForm,
  idpInitiatedSsoLink,
  samlSpFormFrom,
  samlSpPayloadFromForm,
} from '../samlSpForm';
import type { SamlServiceProvider, SamlSpMetadataFields } from '../../../types';

const metadata = (over: Partial<SamlSpMetadataFields> = {}): SamlSpMetadataFields => ({
  entityId: 'https://sp.example/saml',
  acsUrl: 'https://sp.example/acs',
  validRedirectUris: ['https://sp.example/*', 'https://sp.example/app'],
  sloUrl: 'https://sp.example/slo',
  sloBinding: 'post',
  certificate: '  MIIBCERT\n',
  nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
  ...over,
});

describe('applySpMetadata', () => {
  it('fills the metadata fields and leaves the others alone', () => {
    const form = {
      ...emptySamlSpForm(),
      name: 'My App',
      enabled: false,
      signResponses: false,
      signatureAlgorithm: 'rsa-sha512' as const,
      frontchannelLogout: false,
      idpInitiatedSsoEnabled: true,
      idpInitiatedSsoUrlName: 'my-app',
      idpInitiatedSsoRelayState: '/home',
    };
    expect(applySpMetadata(form, metadata({ signAssertions: false }))).toEqual({
      ...form,
      entityId: 'https://sp.example/saml',
      acsUrl: 'https://sp.example/acs',
      validRedirectUris: 'https://sp.example/*\nhttps://sp.example/app',
      sloUrl: 'https://sp.example/slo',
      sloBinding: 'post',
      certificate: 'MIIBCERT',
      nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
      signAssertions: false,
    });
  });

  it('clears an SLO URL and certificate the metadata does not list, keeps signAssertions', () => {
    const form = {
      ...emptySamlSpForm(),
      sloUrl: 'https://old.example/slo',
      certificate: 'OLD',
      signAssertions: true,
    };
    const next = applySpMetadata(
      form,
      metadata({ sloUrl: null, sloBinding: 'redirect', certificate: null }),
    );
    expect(next.sloUrl).toBe('');
    expect(next.sloBinding).toBe('redirect');
    expect(next.certificate).toBe('');
    expect(next.signAssertions).toBe(true);
  });
});

describe('samlSpPayloadFromForm', () => {
  it('sends the server defaults for a new provider, empty values as null', () => {
    const payload = samlSpPayloadFromForm({
      ...emptySamlSpForm(),
      name: ' App ',
      entityId: 'https://sp.example/saml',
      acsUrl: 'https://sp.example/acs',
      validRedirectUris: 'https://sp.example/*\n\n  https://sp.example/b  \n',
    });
    expect(payload).toEqual({
      name: 'App',
      entityId: 'https://sp.example/saml',
      enabled: true,
      acsUrl: 'https://sp.example/acs',
      sloUrl: null,
      sloBinding: 'redirect',
      frontchannelLogout: true,
      validRedirectUris: ['https://sp.example/*', 'https://sp.example/b'],
      certificate: null,
      signAssertions: true,
      signResponses: true,
      signatureAlgorithm: 'rsa-sha256',
      nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      idpInitiatedSsoEnabled: false,
      idpInitiatedSsoUrlName: null,
      idpInitiatedSsoRelayState: null,
    });
  });

  it('round-trips a stored provider', () => {
    const sp: SamlServiceProvider = {
      id: 'sp-1',
      realmId: 'r1',
      entityId: 'https://sp.example/saml',
      name: 'App',
      enabled: false,
      acsUrl: 'https://sp.example/acs',
      sloUrl: 'https://sp.example/slo',
      certificate: 'MIIBCERT',
      nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient',
      signAssertions: false,
      signResponses: true,
      attributeStatements: {},
      validRedirectUris: ['https://sp.example/*'],
      sloBinding: 'post',
      frontchannelLogout: false,
      signatureAlgorithm: 'rsa-sha512',
      idpInitiatedSsoEnabled: true,
      idpInitiatedSsoUrlName: 'app',
      idpInitiatedSsoRelayState: '/start',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    expect(samlSpPayloadFromForm(samlSpFormFrom(sp))).toEqual({
      name: 'App',
      entityId: 'https://sp.example/saml',
      enabled: false,
      acsUrl: 'https://sp.example/acs',
      sloUrl: 'https://sp.example/slo',
      sloBinding: 'post',
      frontchannelLogout: false,
      validRedirectUris: ['https://sp.example/*'],
      certificate: 'MIIBCERT',
      signAssertions: false,
      signResponses: true,
      signatureAlgorithm: 'rsa-sha512',
      nameIdFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient',
      idpInitiatedSsoEnabled: true,
      idpInitiatedSsoUrlName: 'app',
      idpInitiatedSsoRelayState: '/start',
    });
  });
});

describe('idpInitiatedSsoLink', () => {
  it('builds the protocol link of the realm', () => {
    expect(idpInitiatedSsoLink('https://iam.example.com', 'my realm', 'app~1')).toBe(
      'https://iam.example.com/realms/my%20realm/protocol/saml/clients/app~1',
    );
  });
});
