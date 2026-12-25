import apiClient from './client';

export const SCIM_SCOPES = ['users:read', 'users:write', 'groups:read', 'groups:write'] as const;
export type ScimScope = (typeof SCIM_SCOPES)[number];

export function isScimScope(value: string): value is ScimScope {
  return (SCIM_SCOPES as readonly string[]).includes(value);
}

export interface ScimToken {
  id: string;
  name: string;
  enabled: boolean;
  revoked: boolean;
  expiresAt: string | null;
  scopes: string[];
  description: string | null;
  createdAt: string;
}

export interface ScimTokenCreateResult extends ScimToken {
  token: string;
}

export interface ScimAttributeMapping {
  id: string;
  realmId: string;
  resourceType: string;
  scimAttribute: string;
  idenplaneAttribute: string;
  enabled: boolean;
  direction: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScimStatus {
  enabled: boolean;
  userAutocreate: boolean;
  groupSyncEnabled: boolean;
  activeTokens: number;
  totalUsers: number;
  totalGroups: number;
}

export async function getScimTokens(realmName: string): Promise<ScimToken[]> {
  const { data } = await apiClient.get<ScimToken[]>(
    `/realms/${encodeURIComponent(realmName)}/scim/tokens`,
  );
  return data;
}

export async function createScimToken(
  realmName: string,
  payload: {
    name: string;
    description?: string;
    expiresAt?: string;
    scopes: ScimScope[];
  },
): Promise<ScimTokenCreateResult> {
  const { data } = await apiClient.post<ScimTokenCreateResult>(
    `/realms/${encodeURIComponent(realmName)}/scim/tokens`,
    payload,
  );
  return data;
}

export async function deleteScimToken(realmName: string, tokenId: string): Promise<void> {
  await apiClient.delete(`/realms/${encodeURIComponent(realmName)}/scim/tokens/${tokenId}`);
}

export async function revokeScimToken(realmName: string, tokenId: string): Promise<void> {
  await apiClient.put(`/realms/${encodeURIComponent(realmName)}/scim/tokens/${tokenId}/revoke`);
}

export async function enableScimToken(realmName: string, tokenId: string): Promise<void> {
  await apiClient.put(`/realms/${encodeURIComponent(realmName)}/scim/tokens/${tokenId}/enable`);
}

export async function disableScimToken(realmName: string, tokenId: string): Promise<void> {
  await apiClient.put(`/realms/${encodeURIComponent(realmName)}/scim/tokens/${tokenId}/disable`);
}

export async function getScimAttributeMappings(realmName: string): Promise<ScimAttributeMapping[]> {
  const { data } = await apiClient.get<ScimAttributeMapping[]>(
    `/realms/${encodeURIComponent(realmName)}/scim/attribute-mappings`,
  );
  return data;
}

export async function createScimAttributeMapping(
  realmName: string,
  payload: {
    resourceType: 'User';
    scimAttribute: string;
    idenplaneAttribute: string;
    direction: 'inbound';
  },
): Promise<ScimAttributeMapping> {
  const { data } = await apiClient.post<ScimAttributeMapping>(
    `/realms/${encodeURIComponent(realmName)}/scim/attribute-mappings`,
    payload,
  );
  return data;
}

export async function deleteScimAttributeMapping(
  realmName: string,
  mappingId: string,
): Promise<void> {
  await apiClient.delete(`/realms/${encodeURIComponent(realmName)}/scim/attribute-mappings/${mappingId}`);
}

export async function getScimStatus(realmName: string): Promise<ScimStatus> {
  const { data } = await apiClient.get<ScimStatus>(
    `/realms/${encodeURIComponent(realmName)}/scim/status`,
  );
  return data;
}
