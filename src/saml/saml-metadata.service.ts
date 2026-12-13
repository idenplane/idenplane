import { Injectable, NotFoundException } from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import { signingKeySecrets } from '../crypto/signing-key-secrets.js';
import {
  PUBLISHED_KEYS,
  PUBLISHED_KEY_ORDER,
} from '../realms/signing-key-schedule.js';
import { samlIdpCertificate } from './saml-idp-certificate.js';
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
  constructor(
    private readonly lookups: CachedLookupsService,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async currentCertificate(realm: Realm) {
    const key = await this.lookups.activeSigningKey(realm.id);
    if (!key)
      throw new NotFoundException('Realm has no SAML signing certificate');
    return samlIdpCertificate(realm.name, key);
  }

  async generateMetadata(realm: Realm, baseUrl: string): Promise<string> {
    // Use the JWKS publication policy, including retained and pre-published
    // keys. Self-signing those certificates requires the private halves here.
    const keys = await this.prisma.realmSigningKey.findMany({
      where: { realmId: realm.id, algorithm: 'RS256', ...PUBLISHED_KEYS },
      orderBy: PUBLISHED_KEY_ORDER,
    });
    const certificates = await Promise.all(
      keys.map((key) =>
        samlIdpCertificate(realm.name, {
          ...key,
          privateKey: signingKeySecrets.privateKeyPem(this.crypto, key),
        }),
      ),
    );
    const entityId = `${baseUrl}/realms/${realm.name}`;
    const ssoUrl = samlSsoEndpoint(baseUrl, realm.name);
    const certBodies = certificates
      .filter((cert, i) => i === 0 || cert.validToDate.getTime() > Date.now())
      .map((cert) => cert.raw.toString('base64'));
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
