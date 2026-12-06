import { Injectable } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { CachedLookupsService } from '../cache/cached-lookups.service.js';

/**
 * A realm's SAML SSO endpoint: the Location the metadata publishes, and so
 * the only Destination an AuthnRequest may name.
 */
export function samlSsoEndpoint(baseUrl: string, realmName: string): string {
  return `${baseUrl}/realms/${realmName}/protocol/saml`;
}

@Injectable()
export class SamlMetadataService {
  constructor(private readonly lookups: CachedLookupsService) {}

  async generateMetadata(realm: Realm, baseUrl: string): Promise<string> {
    // Every published key, the current signing key first. After a key
    // rotation a service provider that reads this metadata trusts the new key
    // as well as the old one, until the old one is retired. RSA keys only:
    // SAML signs with the realm's RS256 key, never its ES256 or EdDSA keys.
    const keys = (await this.lookups.verificationKeys(realm.id)).filter(
      (k) => k.algorithm === 'RS256',
    );

    const entityId = `${baseUrl}/realms/${realm.name}`;
    const ssoUrl = samlSsoEndpoint(baseUrl, realm.name);

    // Extract PEM body (strip header/footer and whitespace) for the certificate
    const certBodies = keys.length
      ? keys.map((k) =>
          k.publicKey
            .replace(/-----BEGIN [A-Z ]+-----/g, '')
            .replace(/-----END [A-Z ]+-----/g, '')
            .replace(/\s+/g, ''),
        )
      : [''];
    const keyDescriptors = certBodies
      .map(
        (certBody) => `    <KeyDescriptor use="signing">
      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
        <ds:X509Data>
          <ds:X509Certificate>${certBody}</ds:X509Certificate>
        </ds:X509Data>
      </ds:KeyInfo>
    </KeyDescriptor>`,
      )
      .join('\n');

    return `<?xml version="1.0" encoding="UTF-8"?>
<EntityDescriptor
  xmlns="urn:oasis:names:tc:SAML:2.0:metadata"
  entityID="${this.escapeXml(entityId)}">
  <IDPSSODescriptor
    WantAuthnRequestsSigned="false"
    protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
${keyDescriptors}
    <NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</NameIDFormat>
    <NameIDFormat>urn:oasis:names:tc:SAML:2.0:nameid-format:persistent</NameIDFormat>
    <NameIDFormat>urn:oasis:names:tc:SAML:2.0:nameid-format:transient</NameIDFormat>
    <SingleLogoutService
      Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"
      Location="${this.escapeXml(ssoUrl)}" />
    <SingleLogoutService
      Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect"
      Location="${this.escapeXml(ssoUrl)}" />
    <SingleSignOnService
      Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"
      Location="${this.escapeXml(ssoUrl)}" />
    <SingleSignOnService
      Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect"
      Location="${this.escapeXml(ssoUrl)}" />
  </IDPSSODescriptor>
</EntityDescriptor>`;
  }

  private escapeXml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }
}
