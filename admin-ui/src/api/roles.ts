import apiClient from './client';
import type { Role, User } from '../types';

export async function getDirectRoleUsers(
  realmName: string,
  roleName: string,
  first: number,
  max: number,
): Promise<{ users: User[]; total: number }> {
  const { data } = await apiClient.get<{ users: User[]; total: number }>(
    `/realms/${encodeURIComponent(realmName)}/roles/${encodeURIComponent(roleName)}/users`,
    { params: { first, max, effective: 'false' } },
  );
  return data;
}

export async function getRealmRoles(realmName: string): Promise<Role[]> {
  const { data } = await apiClient.get<Role[]>(
    `/realms/${encodeURIComponent(realmName)}/roles`,
  );
  return data;
}

export async function createRealmRole(
  realmName: string,
  role: { name: string; description?: string; requireMfa?: boolean },
): Promise<Role> {
  const { data } = await apiClient.post<Role>(
    `/realms/${encodeURIComponent(realmName)}/roles`,
    role,
  );
  return data;
}

export async function setRealmRoleMfa(
  realmName: string,
  roleName: string,
  requireMfa: boolean,
): Promise<Role> {
  const { data } = await apiClient.patch<Role>(
    `/realms/${encodeURIComponent(realmName)}/roles/${encodeURIComponent(roleName)}`,
    { requireMfa },
  );
  return data;
}

export async function deleteRealmRole(
  realmName: string,
  roleName: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/roles/${encodeURIComponent(roleName)}`,
  );
}

export async function getUserRealmRoles(
  realmName: string,
  userId: string,
): Promise<Role[]> {
  const { data } = await apiClient.get<Role[]>(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/role-mappings/realm`,
  );
  return data;
}

export async function assignUserRealmRoles(
  realmName: string,
  userId: string,
  roleNames: string[],
): Promise<void> {
  await apiClient.post(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/role-mappings/realm`,
    { roleNames },
  );
}

export async function removeUserRealmRoles(
  realmName: string,
  userId: string,
  roleNames: string[],
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/role-mappings/realm`,
    { data: { roleNames } },
  );
}

// ─── Client Roles ────────────────────────────────────────

export async function getClientRoles(
  realmName: string,
  clientId: string,
): Promise<Role[]> {
  const { data } = await apiClient.get<Role[]>(
    `/realms/${encodeURIComponent(realmName)}/clients/${encodeURIComponent(clientId)}/roles`,
  );
  return data;
}

export async function createClientRole(
  realmName: string,
  clientId: string,
  role: { name: string; description?: string },
): Promise<Role> {
  const { data } = await apiClient.post<Role>(
    `/realms/${encodeURIComponent(realmName)}/clients/${encodeURIComponent(clientId)}/roles`,
    role,
  );
  return data;
}

export async function updateClientRole(
  realmName: string,
  clientId: string,
  roleName: string,
  changes: { name?: string; description?: string },
): Promise<Role> {
  const { data } = await apiClient.patch<Role>(
    `/realms/${encodeURIComponent(realmName)}/clients/${encodeURIComponent(clientId)}/roles/${encodeURIComponent(roleName)}`,
    changes,
  );
  return data;
}

export async function deleteClientRole(
  realmName: string,
  clientId: string,
  roleName: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/clients/${encodeURIComponent(clientId)}/roles/${encodeURIComponent(roleName)}`,
  );
}

export async function getUserClientRoles(
  realmName: string,
  userId: string,
  clientId: string,
): Promise<Role[]> {
  const { data } = await apiClient.get<Role[]>(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/role-mappings/clients/${encodeURIComponent(clientId)}`,
  );
  return data;
}

export async function assignUserClientRoles(
  realmName: string,
  userId: string,
  clientId: string,
  roleNames: string[],
): Promise<void> {
  await apiClient.post(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/role-mappings/clients/${encodeURIComponent(clientId)}`,
    { roleNames },
  );
}

export async function removeUserClientRoles(
  realmName: string,
  userId: string,
  clientId: string,
  roleNames: string[],
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/role-mappings/clients/${encodeURIComponent(clientId)}`,
    { data: { roleNames } },
  );
}

// ─── Composite Roles ─────────────────────────────────────

/** A role a composite role contains; `client` is set for a client role. */
export type ContainedRole = Role & { client: { clientId: string } | null };

/** Roles to add to or remove from a composite role. */
export interface CompositeRolesBody {
  realmRoles?: string[];
  clientRoles?: Array<{ clientId: string; roles: string[] }>;
}

/** The composites endpoint of a realm role, or of a client role when `clientId` is set. */
function compositesPath(
  realmName: string,
  roleName: string,
  clientId?: string,
) {
  const role = encodeURIComponent(roleName);
  return clientId
    ? `/realms/${encodeURIComponent(realmName)}/clients/${encodeURIComponent(clientId)}/roles/${role}/composites`
    : `/realms/${encodeURIComponent(realmName)}/roles/${role}/composites`;
}

export async function getRoleComposites(
  realmName: string,
  roleName: string,
  clientId?: string,
): Promise<ContainedRole[]> {
  const { data } = await apiClient.get<ContainedRole[]>(
    compositesPath(realmName, roleName, clientId),
  );
  return data;
}

export async function addRoleComposites(
  realmName: string,
  roleName: string,
  body: CompositeRolesBody,
  clientId?: string,
): Promise<ContainedRole[]> {
  const { data } = await apiClient.post<ContainedRole[]>(
    compositesPath(realmName, roleName, clientId),
    body,
  );
  return data;
}

export async function removeRoleComposites(
  realmName: string,
  roleName: string,
  body: CompositeRolesBody,
  clientId?: string,
): Promise<void> {
  await apiClient.delete(compositesPath(realmName, roleName, clientId), {
    data: body,
  });
}

// ─── Effective Roles ─────────────────────────────────────

/** Every role a user holds: direct, through groups and through composites. */
export interface EffectiveRoles {
  realmRoles: string[];
  clientRoles: Record<string, string[]>;
}

export async function getUserEffectiveRoles(
  realmName: string,
  userId: string,
): Promise<EffectiveRoles> {
  const { data } = await apiClient.get<EffectiveRoles>(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/role-mappings/effective`,
  );
  return data;
}
