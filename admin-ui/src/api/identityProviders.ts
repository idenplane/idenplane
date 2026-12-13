import apiClient from './client';
import type {
  IdentityProvider,
  IdentityProviderMapper,
  SamlIdpConfig,
  SamlMetadataFields,
} from '../types';

export async function getIdentityProviders(
  realmName: string,
): Promise<IdentityProvider[]> {
  const { data } = await apiClient.get<IdentityProvider[]>(
    `/realms/${encodeURIComponent(realmName)}/identity-providers`,
  );
  return data;
}

export async function getIdentityProvider(
  realmName: string,
  alias: string,
): Promise<IdentityProvider> {
  const { data } = await apiClient.get<IdentityProvider>(
    `/realms/${encodeURIComponent(realmName)}/identity-providers/${encodeURIComponent(alias)}`,
  );
  return data;
}

export interface CreateIdpPayload {
  alias: string;
  displayName?: string;
  enabled?: boolean;
  providerType?: string;
  /** oidc/oauth2 only. */
  clientId?: string;
  clientSecret?: string;
  authorizationUrl?: string;
  tokenUrl?: string;
  userinfoUrl?: string;
  jwksUrl?: string;
  issuer?: string;
  defaultScopes?: string;
  trustEmail?: boolean;
  linkOnly?: boolean;
  syncUserProfile?: boolean;
  /** saml only. */
  samlConfig?: Partial<SamlIdpConfig>;
}

export async function createIdentityProvider(
  realmName: string,
  payload: CreateIdpPayload,
): Promise<IdentityProvider> {
  const { data } = await apiClient.post<IdentityProvider>(
    `/realms/${encodeURIComponent(realmName)}/identity-providers`,
    payload,
  );
  return data;
}

export async function updateIdentityProvider(
  realmName: string,
  alias: string,
  payload: Partial<Omit<CreateIdpPayload, 'alias' | 'displayName' | 'userinfoUrl' | 'jwksUrl' | 'issuer'>> & {
    displayName?: string | null;
    userinfoUrl?: string | null;
    jwksUrl?: string | null;
    issuer?: string | null;
  },
): Promise<IdentityProvider> {
  const { data } = await apiClient.put<IdentityProvider>(
    `/realms/${encodeURIComponent(realmName)}/identity-providers/${encodeURIComponent(alias)}`,
    payload,
  );
  return data;
}

export async function deleteIdentityProvider(
  realmName: string,
  alias: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/identity-providers/${encodeURIComponent(alias)}`,
  );
}

/** Reads IdP metadata (pasted XML or a URL) into SAML settings; stores nothing. */
export async function readSamlMetadata(
  realmName: string,
  source: { xml: string } | { url: string },
): Promise<SamlMetadataFields> {
  const { data } = await apiClient.post<SamlMetadataFields>(
    `/realms/${encodeURIComponent(realmName)}/identity-providers/saml-metadata`,
    source,
  );
  return data;
}

export interface IdpMapperPayload {
  name: string;
  mapperType: string;
  syncMode?: string;
  claim?: string | null;
  claimValue?: string | null;
  claimValueRegex?: boolean;
  target: string;
  targetClientId?: string | null;
}

export async function getIdpMappers(
  realmName: string,
  alias: string,
): Promise<IdentityProviderMapper[]> {
  const { data } = await apiClient.get<IdentityProviderMapper[]>(
    `/realms/${encodeURIComponent(realmName)}/identity-providers/${encodeURIComponent(alias)}/mappers`,
  );
  return data;
}

export async function createIdpMapper(
  realmName: string,
  alias: string,
  payload: IdpMapperPayload,
): Promise<IdentityProviderMapper> {
  const { data } = await apiClient.post<IdentityProviderMapper>(
    `/realms/${encodeURIComponent(realmName)}/identity-providers/${encodeURIComponent(alias)}/mappers`,
    payload,
  );
  return data;
}

export async function updateIdpMapper(
  realmName: string,
  alias: string,
  mapperId: string,
  payload: Partial<IdpMapperPayload>,
): Promise<IdentityProviderMapper> {
  const { data } = await apiClient.put<IdentityProviderMapper>(
    `/realms/${encodeURIComponent(realmName)}/identity-providers/${encodeURIComponent(alias)}/mappers/${mapperId}`,
    payload,
  );
  return data;
}

export async function deleteIdpMapper(
  realmName: string,
  alias: string,
  mapperId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/identity-providers/${encodeURIComponent(alias)}/mappers/${mapperId}`,
  );
}
