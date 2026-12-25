import apiClient from './client';

export interface ServiceAccount {
  id: string;
  realmId: string;
  name: string;
  description: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** An API key as the server returns it (its secret only once, at creation). */
export interface ApiKey {
  id: string;
  serviceAccountId: string;
  name: string | null;
  keyPrefix: string | null;
  scopes: string[];
  revoked: boolean;
  revokedAt: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  requestCount: number;
  maxRequestsPerDay: number | null;
  maxRequestsPerMonth: number | null;
  rateLimitPerMinute: number | null;
  /** When true, only clients in `allowedIpRanges` may exchange the key. */
  requireIpRestriction: boolean;
  /** IPv4/IPv6 addresses and CIDR blocks. */
  allowedIpRanges: string[];
  createdAt: string;
}

interface ServiceAccountMetrics {
  serviceAccountId: string;
  totalRequests: number;
  lastUsedAt: string | null;
  keys: Pick<
    ApiKey,
    | 'id'
    | 'name'
    | 'keyPrefix'
    | 'requestCount'
    | 'lastUsedAt'
    | 'createdAt'
    | 'expiresAt'
    | 'revoked'
  >[];
}

export async function getServiceAccountMetrics(
  realmName: string,
  accountId: string,
) {
  const { data } = await apiClient.get<ServiceAccountMetrics>(
    `/realms/${encodeURIComponent(realmName)}/service-accounts/${encodeURIComponent(accountId)}/metrics`,
  );
  return data;
}

export interface ApiKeyCreateResult extends ApiKey {
  plainKey: string;
}

export interface ApiKeyRotateResult {
  newKey: ApiKeyCreateResult;
  oldKeyId: string;
  gracePeriodEndsAt: string;
}

export interface CreateServiceAccountDto {
  name: string;
  description?: string;
}

export interface UpdateServiceAccountDto {
  name?: string;
  description?: string | null;
  enabled?: boolean;
}

export interface CreateApiKeyDto {
  name?: string;
  scopes?: string[];
  expiresAt?: string;
  maxRequestsPerDay?: number;
  maxRequestsPerMonth?: number;
  rateLimitPerMinute?: number;
  requireIpRestriction?: boolean;
  allowedIpRanges?: string[];
}

/** Fields left out keep their value; null clears one. */
export interface UpdateApiKeyDto {
  name?: string | null;
  scopes?: string[] | null;
  expiresAt?: string | null;
  maxRequestsPerDay?: number | null;
  maxRequestsPerMonth?: number | null;
  rateLimitPerMinute?: number | null;
  requireIpRestriction?: boolean;
  allowedIpRanges?: string[] | null;
}

export async function getServiceAccounts(
  realmName: string,
): Promise<ServiceAccount[]> {
  const { data } = await apiClient.get<ServiceAccount[]>(
    `/realms/${encodeURIComponent(realmName)}/service-accounts`,
  );
  return data;
}

export async function getServiceAccount(
  realmName: string,
  accountId: string,
): Promise<ServiceAccount> {
  const { data } = await apiClient.get<ServiceAccount>(
    `/realms/${encodeURIComponent(realmName)}/service-accounts/${accountId}`,
  );
  return data;
}

export async function createServiceAccount(
  realmName: string,
  dto: CreateServiceAccountDto,
): Promise<ServiceAccount> {
  const { data } = await apiClient.post<ServiceAccount>(
    `/realms/${encodeURIComponent(realmName)}/service-accounts`,
    dto,
  );
  return data;
}

export async function updateServiceAccount(
  realmName: string,
  accountId: string,
  dto: UpdateServiceAccountDto,
): Promise<ServiceAccount> {
  const { data } = await apiClient.put<ServiceAccount>(
    `/realms/${encodeURIComponent(realmName)}/service-accounts/${accountId}`,
    dto,
  );
  return data;
}

export async function deleteServiceAccount(
  realmName: string,
  accountId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/service-accounts/${accountId}`,
  );
}

export async function getApiKeys(
  realmName: string,
  accountId: string,
): Promise<ApiKey[]> {
  const { data } = await apiClient.get<ApiKey[]>(
    `/realms/${encodeURIComponent(realmName)}/service-accounts/${accountId}/api-keys`,
  );
  return data;
}

export async function createApiKey(
  realmName: string,
  accountId: string,
  dto: CreateApiKeyDto,
): Promise<ApiKeyCreateResult> {
  const { data } = await apiClient.post<ApiKeyCreateResult>(
    `/realms/${encodeURIComponent(realmName)}/service-accounts/${accountId}/api-keys`,
    dto,
  );
  return data;
}

export async function updateApiKey(
  realmName: string,
  accountId: string,
  keyId: string,
  dto: UpdateApiKeyDto,
): Promise<ApiKey> {
  const { data } = await apiClient.put<ApiKey>(
    `/realms/${encodeURIComponent(realmName)}/service-accounts/${accountId}/api-keys/${keyId}`,
    dto,
  );
  return data;
}

export async function revokeApiKey(
  realmName: string,
  accountId: string,
  keyId: string,
): Promise<void> {
  await apiClient.post(
    `/realms/${encodeURIComponent(realmName)}/service-accounts/${accountId}/api-keys/${keyId}/revoke`,
  );
}

export async function rotateApiKey(
  realmName: string,
  accountId: string,
  keyId: string,
): Promise<ApiKeyRotateResult> {
  const { data } = await apiClient.post<ApiKeyRotateResult>(
    `/realms/${encodeURIComponent(realmName)}/service-accounts/${accountId}/api-keys/${keyId}/rotate`,
  );
  return data;
}
