import apiClient from './client';

export type AttributeType =
  'text' | 'number' | 'boolean' | 'select' | 'multi-select';

export interface CustomAttribute {
  id: string;
  realmId: string;
  name: string;
  displayName: string;
  type: AttributeType;
  required: boolean;
  showOnRegistration: boolean;
  showOnProfile: boolean;
  options: string[] | null;
  sortOrder?: number;
  mapToOidcClaim?: string | null;
  createdAt: string;
  updatedAt: string;
}

export async function getCustomAttributes(
  realmName: string,
): Promise<CustomAttribute[]> {
  const { data } = await apiClient.get<CustomAttribute[]>(
    `/realms/${encodeURIComponent(realmName)}/custom-attributes`,
  );
  return data;
}

export async function getCustomAttribute(
  realmName: string,
  id: string,
): Promise<CustomAttribute> {
  const { data } = await apiClient.get<CustomAttribute>(
    `/realms/${encodeURIComponent(realmName)}/custom-attributes/${id}`,
  );
  return data;
}

export async function createCustomAttribute(
  realmName: string,
  payload: Partial<CustomAttribute>,
): Promise<CustomAttribute> {
  const { data } = await apiClient.post<CustomAttribute>(
    `/realms/${encodeURIComponent(realmName)}/custom-attributes`,
    payload,
  );
  return data;
}

export async function updateCustomAttribute(
  realmName: string,
  id: string,
  payload: Partial<CustomAttribute>,
): Promise<CustomAttribute> {
  const { data } = await apiClient.put<CustomAttribute>(
    `/realms/${encodeURIComponent(realmName)}/custom-attributes/${id}`,
    payload,
  );
  return data;
}

export async function deleteCustomAttribute(
  realmName: string,
  id: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/custom-attributes/${id}`,
  );
}

export interface UserAttribute {
  attributeId: string;
  name: string;
  displayName: string;
  type: AttributeType;
  value: string;
}

export async function getUserAttributes(
  realmName: string,
  userId: string,
): Promise<UserAttribute[]> {
  const { data } = await apiClient.get<UserAttribute[]>(
    `/realms/${encodeURIComponent(realmName)}/users/${encodeURIComponent(userId)}/attributes`,
  );
  return data;
}

export async function updateUserAttributes(
  realmName: string,
  userId: string,
  attributes: Record<string, string>,
): Promise<UserAttribute[]> {
  const { data } = await apiClient.put<UserAttribute[]>(
    `/realms/${encodeURIComponent(realmName)}/users/${encodeURIComponent(userId)}/attributes`,
    { attributes },
  );
  return data;
}
