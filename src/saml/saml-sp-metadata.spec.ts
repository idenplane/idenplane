import { makeFakeIdp } from '../broker/saml/__mocks__/fake-saml-idp.js';
import { SpMetadataError, parseSpMetadata } from './saml-sp-metadata.js';

const MD = 'urn:oasis:names:tc:SAML:2.0:metadata';
const POST = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST';
const REDIRECT = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect';
const ARTIFACT = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Artifact';

const body = (pem: string) =>
  pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');

const keyDescriptor = (cert: string, use?: string) =>
  `<md:KeyDescriptor${use ? ` use="${use}"` : ''}><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data><ds:X509Certificate>${body(cert)}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>`;

const metadata = (inner: string, attrs = '') =>
  `<?xml version="1.0"?>
<md:EntityDescriptor xmlns:md="${MD}" entityID="https://sp.example.test/metadata">
  <md:SPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"${attrs}>
    ${inner}
  </md:SPSSODescriptor>
</md:EntityDescriptor>`;

describe('parseSpMetadata', () => {
  let signing: string;
  let encryption: string;

  beforeAll(async () => {
    signing = (await makeFakeIdp('a')).certificatePem;
    encryption = (await makeFakeIdp('b')).certificatePem;
  });

  it('reads every field a service provider needs', () => {
    const { fields, warnings } = parseSpMetadata(
      metadata(
        `${keyDescriptor(signing, 'signing')}
    ${keyDescriptor(encryption, 'encryption')}
    <md:SingleLogoutService Binding="${POST}" Location="https://sp.example.test/slo-post"/>
    <md:SingleLogoutService Binding="${REDIRECT}" Location="https://sp.example.test/slo"/>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:AssertionConsumerService Binding="${POST}" Location="https://sp.example.test/acs-2" index="2"/>
    <md:AssertionConsumerService Binding="${ARTIFACT}" Location="https://sp.example.test/art" index="0"/>
    <md:AssertionConsumerService Binding="${POST}" Location="https://sp.example.test/acs" index="1" isDefault="true"/>`,
        ' AuthnRequestsSigned="true" WantAssertionsSigned="true"',
      ),
    );
    expect(fields).toEqual({
      entityId: 'https://sp.example.test/metadata',
      acsUrl: 'https://sp.example.test/acs',
      validRedirectUris: ['https://sp.example.test/acs-2'],
      sloUrl: 'https://sp.example.test/slo',
      sloBinding: 'redirect',
      certificate: expect.stringContaining('-----BEGIN CERTIFICATE-----'),
      nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      signAssertions: true,
    });
    expect(body(fields.certificate as string)).toBe(body(signing));
    expect(warnings.join('\n')).toContain('another binding than HTTP-POST');
    expect(warnings.join('\n')).toContain('encryption certificate');
  });

  it('takes the HTTP-POST logout endpoint when there is no HTTP-Redirect one', () => {
    const { fields } = parseSpMetadata(
      metadata(`<md:SingleLogoutService Binding="${POST}" Location="https://sp.example.test/slo"/>
    <md:AssertionConsumerService Binding="${POST}" Location="https://sp.example.test/acs" index="0"/>`),
    );
    expect(fields.sloUrl).toBe('https://sp.example.test/slo');
    expect(fields.sloBinding).toBe('post');
    expect(fields.certificate).toBeNull();
    expect(fields.signAssertions).toBeUndefined();
    // No NameIDFormat listed: unspecified (the username).
    expect(fields.nameIdFormat).toBe(
      'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
    );
  });

  it('accepts comments and an EntitiesDescriptor holding one service provider', () => {
    const { fields } = parseSpMetadata(
      `<md:EntitiesDescriptor xmlns:md="${MD}"><!-- generated -->${metadata(
        `<md:AssertionConsumerService Binding="${POST}" Location="https://sp.example.test/acs"/>`,
      ).replace('<?xml version="1.0"?>', '')}</md:EntitiesDescriptor>`,
    );
    expect(fields.entityId).toBe('https://sp.example.test/metadata');
  });

  it('warns when the SP signs its requests but publishes no certificate', () => {
    const { warnings } = parseSpMetadata(
      metadata(
        `<md:AssertionConsumerService Binding="${POST}" Location="https://sp.example.test/acs"/>`,
        ' AuthnRequestsSigned="true"',
      ),
    );
    expect(warnings.join('\n')).toContain('no signing certificate');
  });

  it.each([
    [
      'a DTD (XXE)',
      `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>`,
      'DTD',
    ],
    ['malformed XML', '<md:EntityDescriptor', 'well-formed'],
    [
      'no SPSSODescriptor',
      `<md:EntityDescriptor xmlns:md="${MD}" entityID="x"/>`,
      'no SAML service provider',
    ],
    [
      'two SPSSODescriptors',
      `<md:EntitiesDescriptor xmlns:md="${MD}">${metadata('').replace('<?xml version="1.0"?>', '')}${metadata('').replace('<?xml version="1.0"?>', '')}</md:EntitiesDescriptor>`,
      'more than one',
    ],
    [
      'no entityID',
      metadata('').replace(' entityID="https://sp.example.test/metadata"', ''),
      'no entityID',
    ],
    [
      'no HTTP-POST ACS',
      metadata(
        `<md:AssertionConsumerService Binding="${ARTIFACT}" Location="https://sp.example.test/art"/>`,
      ),
      'HTTP-POST',
    ],
    [
      'a plain-http ACS',
      metadata(
        `<md:AssertionConsumerService Binding="${POST}" Location="http://sp.example.test/acs"/>`,
      ),
      'https URL',
    ],
    [
      'a javascript: ACS',
      metadata(
        `<md:AssertionConsumerService Binding="${POST}" Location="javascript:alert(1)"/>`,
      ),
      'https URL',
    ],
    [
      'an unreadable certificate',
      metadata(
        `<md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data><ds:X509Certificate>bm90IGEgY2VydA==</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor><md:AssertionConsumerService Binding="${POST}" Location="https://sp.example.test/acs"/>`,
      ),
      'cannot be read',
    ],
  ])('refuses %s', (_what, xml, message) => {
    expect(() => parseSpMetadata(xml)).toThrow(SpMetadataError);
    expect(() => parseSpMetadata(xml)).toThrow(message);
  });

  it('refuses a document over the size limit', () => {
    expect(() => parseSpMetadata(' '.repeat(1024 * 1024 + 1))).toThrow(
      'too large',
    );
  });
});
