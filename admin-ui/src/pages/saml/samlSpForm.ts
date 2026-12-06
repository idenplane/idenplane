import type { CreateSamlSpPayload } from '../../api/samlServiceProviders';
import type { SamlServiceProvider, SamlSpMetadataFields } from '../../types';
import type { TranslationKey } from '../../i18n';

/** NameID formats offered for a service provider, with short labels (keys of the `saml` namespace). */
export const SP_NAMEID_FORMATS: ReadonlyArray<{ value: string; label: TranslationKey<'saml'> }> = [
  { value: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress', label: 'nameIdFormats.emailAddress' },
  { value: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified', label: 'nameIdFormats.unspecified' },
  { value: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent', label: 'nameIdFormats.persistent' },
  { value: 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient', label: 'nameIdFormats.transient' },
];

export const SIGNATURE_ALGORITHMS: ReadonlyArray<{
  value: 'rsa-sha256' | 'rsa-sha512';
  label: string;
}> = [
  { value: 'rsa-sha256', label: 'RSA-SHA256' },
  { value: 'rsa-sha512', label: 'RSA-SHA512' },
];

/** What `idpInitiatedSsoUrlName` may hold (the server checks it too). */
export const IDP_INITIATED_URL_NAME_PATTERN = '[A-Za-z0-9._~\\-]{1,200}';

/** The settings of a SAML service provider, as the inputs hold them. */
export interface SamlSpForm {
  name: string;
  entityId: string;
  enabled: boolean;
  acsUrl: string;
  sloUrl: string;
  sloBinding: 'redirect' | 'post';
  frontchannelLogout: boolean;
  /** One per line. */
  validRedirectUris: string;
  certificate: string;
  signAssertions: boolean;
  signResponses: boolean;
  signatureAlgorithm: 'rsa-sha256' | 'rsa-sha512';
  nameIdFormat: string;
  idpInitiatedSsoEnabled: boolean;
  idpInitiatedSsoUrlName: string;
  idpInitiatedSsoRelayState: string;
}

/** A new provider, with the server's defaults. */
export const emptySamlSpForm = (): SamlSpForm => ({
  name: '',
  entityId: '',
  enabled: true,
  acsUrl: '',
  sloUrl: '',
  sloBinding: 'redirect',
  frontchannelLogout: true,
  validRedirectUris: '',
  certificate: '',
  signAssertions: true,
  signResponses: true,
  signatureAlgorithm: 'rsa-sha256',
  nameIdFormat: SP_NAMEID_FORMATS[0].value,
  idpInitiatedSsoEnabled: false,
  idpInitiatedSsoUrlName: '',
  idpInitiatedSsoRelayState: '',
});

export function samlSpFormFrom(sp: SamlServiceProvider): SamlSpForm {
  return {
    name: sp.name,
    entityId: sp.entityId,
    enabled: sp.enabled,
    acsUrl: sp.acsUrl,
    sloUrl: sp.sloUrl ?? '',
    sloBinding: sp.sloBinding ?? 'redirect',
    frontchannelLogout: sp.frontchannelLogout ?? true,
    validRedirectUris: (sp.validRedirectUris ?? []).join('\n'),
    certificate: sp.certificate ?? '',
    signAssertions: sp.signAssertions,
    signResponses: sp.signResponses,
    signatureAlgorithm: sp.signatureAlgorithm ?? 'rsa-sha256',
    nameIdFormat: sp.nameIdFormat,
    idpInitiatedSsoEnabled: sp.idpInitiatedSsoEnabled ?? false,
    idpInitiatedSsoUrlName: sp.idpInitiatedSsoUrlName ?? '',
    idpInitiatedSsoRelayState: sp.idpInitiatedSsoRelayState ?? '',
  };
}

/**
 * The fields SP metadata fills, over what the form already holds. An SLO URL
 * or certificate the metadata does not list is cleared; signAssertions is
 * kept unless the metadata says (WantAssertionsSigned). Name, enabled,
 * signResponses, the signature algorithm, front-channel logout and the
 * IdP-initiated settings are never touched.
 */
export function applySpMetadata(
  form: SamlSpForm,
  m: SamlSpMetadataFields,
): SamlSpForm {
  return {
    ...form,
    entityId: m.entityId,
    acsUrl: m.acsUrl,
    validRedirectUris: m.validRedirectUris.join('\n'),
    sloUrl: m.sloUrl ?? '',
    sloBinding: m.sloBinding,
    certificate: m.certificate?.trim() ?? '',
    nameIdFormat: m.nameIdFormat,
    signAssertions: m.signAssertions ?? form.signAssertions,
  };
}

/** The lines of a text box, trimmed, without blank ones. */
export function splitLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * The create/update payload. Empty optional values go as null so an update
 * clears them (a create stores null for them anyway).
 */
export function samlSpPayloadFromForm(
  form: SamlSpForm,
): Omit<CreateSamlSpPayload, 'attributeStatements'> {
  const opt = (v: string) => (v.trim() ? v.trim() : null);
  return {
    name: form.name.trim(),
    entityId: form.entityId.trim(),
    enabled: form.enabled,
    acsUrl: form.acsUrl.trim(),
    sloUrl: opt(form.sloUrl),
    sloBinding: form.sloBinding,
    frontchannelLogout: form.frontchannelLogout,
    validRedirectUris: splitLines(form.validRedirectUris),
    certificate: opt(form.certificate),
    signAssertions: form.signAssertions,
    signResponses: form.signResponses,
    signatureAlgorithm: form.signatureAlgorithm,
    nameIdFormat: form.nameIdFormat,
    idpInitiatedSsoEnabled: form.idpInitiatedSsoEnabled,
    idpInitiatedSsoUrlName: opt(form.idpInitiatedSsoUrlName),
    idpInitiatedSsoRelayState: opt(form.idpInitiatedSsoRelayState),
  };
}

/** The link that starts IdP-initiated SSO for this provider. */
export function idpInitiatedSsoLink(
  origin: string,
  realmName: string,
  urlName: string,
): string {
  return `${origin}/realms/${encodeURIComponent(realmName)}/protocol/saml/clients/${encodeURIComponent(urlName)}`;
}
