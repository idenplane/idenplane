import type { Prisma } from '@prisma/client';
import { X509Certificate } from 'node:crypto';
import type { KeycloakClient } from './keycloak-types.js';

/**
 * A Keycloak SAML client (`protocol: saml`) as an Idenplane SAML service
 * provider, from the attributes Keycloak stores on the client
 * (SamlConfigAttributes / SamlProtocol):
 *
 * - ACS: `saml_assertion_consumer_url_post`, else the "Master SAML
 *   Processing URL" (`adminUrl`), else the first exact redirect URI.
 *   Idenplane answers over HTTP-POST only.
 * - SLO: `saml_single_logout_service_url_redirect` (HTTP-Redirect) or
 *   `..._post` (HTTP-POST), with the client's `frontchannelLogout`.
 * - Signing: `saml.client.signature` with `saml.signing.certificate` (the
 *   SP's requests must then be signed), `saml.assertion.signature`,
 *   `saml.server.signature`, `saml.signature.algorithm` (RSA_SHA256 or
 *   RSA_SHA512; anything else becomes RSA-SHA256, with a warning).
 * - `saml_name_id_format`: username, email, persistent, transient.
 * - IdP-initiated SSO: `saml_idp_initiated_sso_url_name` turns it on (as
 *   in Keycloak), with `saml_idp_initiated_sso_relay_state`.
 *
 * What Idenplane does not do (assertion encryption for the SP, artifact or
 * SOAP bindings, wildcard redirect URIs) is left out with a warning.
 */
export interface KeycloakSamlClientImport {
  /** Null when the client cannot be imported; `skipReason` says why. */
  data: Omit<Prisma.SamlServiceProviderCreateManyInput, 'realmId'> | null;
  skipReason?: string;
  warnings: string[];
}

const NAMEID_FORMATS: Record<string, string> = {
  username: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified',
  email: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  persistent: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
  transient: 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient',
};

const SIGNATURE_ALGORITHMS: Record<string, string> = {
  RSA_SHA256: 'rsa-sha256',
  RSA_SHA512: 'rsa-sha512',
};

function isUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/** A Keycloak certificate attribute (base64 DER or PEM) as PEM, or null. */
function certificate(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  const body = value
    .replace(/-----(BEGIN|END) CERTIFICATE-----/g, '')
    .replace(/\s+/g, '');
  const pem = `-----BEGIN CERTIFICATE-----\n${(body.match(/.{1,64}/g) ?? []).join('\n')}\n-----END CERTIFICATE-----\n`;
  try {
    new X509Certificate(pem);
    return pem;
  } catch {
    return null;
  }
}

export function keycloakSamlServiceProvider(
  client: KeycloakClient,
): KeycloakSamlClientImport {
  const a = client.attributes ?? {};
  const name = client.clientId;
  const warnings: string[] = [];
  const warn = (message: string) =>
    warnings.push(`SAML client '${name}': ${message}`);

  const exact = (client.redirectUris ?? []).filter(
    (u) => !u.includes('*') && isUrl(u),
  );
  if ((client.redirectUris ?? []).some((u) => u.includes('*'))) {
    warn(
      'wildcard redirect URIs are not imported: Idenplane checks the ACS URL of a request exactly; add each ACS URL',
    );
  }
  const acsUrl = [
    a['saml_assertion_consumer_url_post'],
    client.adminUrl,
    exact[0],
  ].find(isUrl);
  if (!acsUrl) {
    return {
      data: null,
      skipReason: `SAML client '${name}' has no HTTP-POST assertion consumer URL (saml_assertion_consumer_url_post, adminUrl or an exact redirect URI); not imported`,
      warnings,
    };
  }
  if (
    a['saml_assertion_consumer_url_redirect'] &&
    !a['saml_assertion_consumer_url_post']
  ) {
    warn(
      'its assertion consumer URL uses the HTTP-Redirect binding; Idenplane posts the response (HTTP-POST) to the URL it imported',
    );
  }

  const sloRedirect = a['saml_single_logout_service_url_redirect'];
  const sloPost = a['saml_single_logout_service_url_post'];
  const sloUrl = isUrl(sloRedirect)
    ? sloRedirect
    : isUrl(sloPost)
      ? sloPost
      : null;
  if (
    !sloUrl &&
    (a['saml_single_logout_service_url_soap'] ||
      a['saml_single_logout_service_url_artifact'])
  ) {
    warn(
      'its single logout URL uses the SOAP or artifact binding, which Idenplane does not send; Single Logout is off for it',
    );
  }

  let cert: string | null = null;
  if (a['saml.client.signature'] === 'true') {
    cert = certificate(a['saml.signing.certificate']);
    if (!cert) {
      warn(
        'it requires signed requests but its signing certificate cannot be read; its requests are accepted unsigned until a certificate is added',
      );
    }
  }
  if (a['saml.encrypt'] === 'true') {
    warn(
      'it has assertion encryption on; Idenplane does not encrypt assertions for service providers',
    );
  }

  const kcAlg = a['saml.signature.algorithm'];
  const signatureAlgorithm =
    (kcAlg && SIGNATURE_ALGORITHMS[kcAlg]) || 'rsa-sha256';
  if (kcAlg && !SIGNATURE_ALGORITHMS[kcAlg]) {
    warn(
      `its signature algorithm ${kcAlg} is not supported; Idenplane signs with RSA-SHA256`,
    );
  }

  const kcFormat = a['saml_name_id_format'];
  const nameIdFormat =
    (kcFormat && NAMEID_FORMATS[kcFormat]) || NAMEID_FORMATS['username'];
  if (kcFormat && !NAMEID_FORMATS[kcFormat]) {
    warn(`NameID format '${kcFormat}' is not known; the username is sent`);
  }

  const urlName = a['saml_idp_initiated_sso_url_name']?.trim() || null;
  const validUrlName = urlName && /^[A-Za-z0-9._~-]{1,200}$/.test(urlName);
  if (urlName && !validUrlName) {
    warn(
      `its IdP-initiated SSO URL name '${urlName}' is not usable; IdP-initiated SSO is off for it`,
    );
  }

  return {
    data: {
      entityId: client.clientId,
      name: client.name || client.clientId,
      enabled: client.enabled ?? true,
      acsUrl,
      validRedirectUris: [...new Set(exact)].filter((u) => u !== acsUrl),
      sloUrl,
      sloBinding:
        sloUrl && sloUrl === sloPost && sloUrl !== sloRedirect
          ? 'post'
          : 'redirect',
      frontchannelLogout: client.frontchannelLogout ?? true,
      certificate: cert,
      nameIdFormat,
      // Keycloak's defaults: the document signed, the assertion not.
      signAssertions: a['saml.assertion.signature'] === 'true',
      signResponses: a['saml.server.signature'] !== 'false',
      signatureAlgorithm,
      idpInitiatedSsoEnabled: !!validUrlName,
      idpInitiatedSsoUrlName: validUrlName ? urlName : null,
      idpInitiatedSsoRelayState:
        a['saml_idp_initiated_sso_relay_state']?.trim() || null,
    },
    warnings,
  };
}
