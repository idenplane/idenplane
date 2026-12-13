import apiClient from './client';
import type {
  LdapSyncResult,
  UserFederation,
  UserFederationMapper,
} from '../types';

export async function getFederations(
  realmName: string,
): Promise<UserFederation[]> {
  const { data } = await apiClient.get<UserFederation[]>(
    `/realms/${encodeURIComponent(realmName)}/user-federation`,
  );
  return data;
}

export async function getFederation(
  realmName: string,
  id: string,
): Promise<UserFederation> {
  const { data } = await apiClient.get<UserFederation>(
    `/realms/${encodeURIComponent(realmName)}/user-federation/${id}`,
  );
  return data;
}

export interface CreateFederationPayload {
  name: string;
  connectionUrl: string;
  bindDn: string;
  bindCredential: string;
  usersDn: string;
  providerType?: string;
  enabled?: boolean;
  priority?: number;
  startTls?: boolean;
  connectionTimeout?: number;
  userObjectClass?: string;
  usernameLdapAttr?: string;
  rdnLdapAttr?: string;
  uuidLdapAttr?: string;
  searchFilter?: string;
  syncMode?: string;
  syncPeriod?: number;
  importEnabled?: boolean;
  editMode?: string;
  syncRegistrations?: boolean;
  removeMissing?: string;
  pageSize?: number;
}

export async function createFederation(
  realmName: string,
  payload: CreateFederationPayload,
): Promise<UserFederation> {
  const { data } = await apiClient.post<UserFederation>(
    `/realms/${encodeURIComponent(realmName)}/user-federation`,
    payload,
  );
  return data;
}

export async function updateFederation(
  realmName: string,
  id: string,
  payload: Partial<Omit<CreateFederationPayload, 'searchFilter'>> & { searchFilter?: string | null },
): Promise<UserFederation> {
  const { data } = await apiClient.put<UserFederation>(
    `/realms/${encodeURIComponent(realmName)}/user-federation/${id}`,
    payload,
  );
  return data;
}

export async function deleteFederation(
  realmName: string,
  id: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/user-federation/${id}`,
  );
}

export async function testConnection(
  realmName: string,
  id: string,
): Promise<{ success: boolean; error?: string }> {
  const { data } = await apiClient.post<{ success: boolean; error?: string }>(
    `/realms/${encodeURIComponent(realmName)}/user-federation/${id}/test-connection`,
  );
  return data;
}

/** Runs a sync now; fails (502) with the LDAP error when LDAP fails. */
export async function syncFederation(
  realmName: string,
  id: string,
  mode: 'full' | 'changed' = 'full',
): Promise<LdapSyncResult> {
  const { data } = await apiClient.post<LdapSyncResult>(
    `/realms/${encodeURIComponent(realmName)}/user-federation/${id}/sync`,
    undefined,
    { params: { mode } },
  );
  return data;
}

export interface FederationMapperPayload {
  name: string;
  mapperType: string;
  ldapAttribute?: string;
  userAttribute?: string;
  config?: Record<string, unknown>;
}

export async function createFederationMapper(
  realmName: string,
  id: string,
  payload: FederationMapperPayload,
): Promise<UserFederationMapper> {
  const { data } = await apiClient.post<UserFederationMapper>(
    `/realms/${encodeURIComponent(realmName)}/user-federation/${id}/mappers`,
    payload,
  );
  return data;
}

export async function updateFederationMapper(
  realmName: string,
  id: string,
  mapperId: string,
  payload: Partial<FederationMapperPayload>,
): Promise<UserFederationMapper> {
  const { data } = await apiClient.put<UserFederationMapper>(
    `/realms/${encodeURIComponent(realmName)}/user-federation/${id}/mappers/${mapperId}`,
    payload,
  );
  return data;
}

export async function deleteFederationMapper(
  realmName: string,
  id: string,
  mapperId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/user-federation/${id}/mappers/${mapperId}`,
  );
}
