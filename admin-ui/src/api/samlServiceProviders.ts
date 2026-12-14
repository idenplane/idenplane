import apiClient from './client';
import type {
  SamlAttributeStatements,
  SamlServiceProvider,
  SamlSpMetadataImport,
} from '../types';

export async function getSamlSps(
  realmName: string,
): Promise<SamlServiceProvider[]> {
  const { data } = await apiClient.get<SamlServiceProvider[]>(
    `/realms/${encodeURIComponent(realmName)}/saml-service-providers`,
  );
  return data;
}

export async function getSamlSp(
  realmName: string,
  id: string,
): Promise<SamlServiceProvider> {
  const { data } = await apiClient.get<SamlServiceProvider>(
    `/realms/${encodeURIComponent(realmName)}/saml-service-providers/${id}`,
  );
  return data;
}

export interface CreateSamlSpPayload {
  entityId: string;
  name: string;
  acsUrl: string;
  enabled?: boolean;
  /** null clears it on update. */
  sloUrl?: string | null;
  sloBinding?: 'redirect' | 'post';
  frontchannelLogout?: boolean;
  /** null clears it on update. */
  certificate?: string | null;
  nameIdFormat?: string;
  signAssertions?: boolean;
  signResponses?: boolean;
  signatureAlgorithm?: 'rsa-sha256' | 'rsa-sha512';
  /** The server refuses true without an `idpInitiatedSsoUrlName` (400). */
  idpInitiatedSsoEnabled?: boolean;
  /** Unique in the realm (409 otherwise). */
  idpInitiatedSsoUrlName?: string | null;
  idpInitiatedSsoRelayState?: string | null;
  attributeStatements?: SamlAttributeStatements;
  validRedirectUris?: string[];
}

/**
 * Reads SP metadata (pasted XML or an https URL) into service provider
 * fields, with warnings to check by hand; stores nothing (400 when unusable).
 */
export async function readSamlSpMetadata(
  realmName: string,
  source: { xml: string } | { url: string },
): Promise<SamlSpMetadataImport> {
  const { data } = await apiClient.post<SamlSpMetadataImport>(
    `/realms/${encodeURIComponent(realmName)}/saml-service-providers/metadata`,
    source,
  );
  return data;
}

export async function createSamlSp(
  realmName: string,
  payload: CreateSamlSpPayload,
): Promise<SamlServiceProvider> {
  const { data } = await apiClient.post<SamlServiceProvider>(
    `/realms/${encodeURIComponent(realmName)}/saml-service-providers`,
    payload,
  );
  return data;
}

export async function updateSamlSp(
  realmName: string,
  id: string,
  payload: Partial<CreateSamlSpPayload>,
): Promise<SamlServiceProvider> {
  const { data } = await apiClient.put<SamlServiceProvider>(
    `/realms/${encodeURIComponent(realmName)}/saml-service-providers/${id}`,
    payload,
  );
  return data;
}

export async function deleteSamlSp(
  realmName: string,
  id: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/saml-service-providers/${id}`,
  );
}
