import apiClient from './client';
import type { Role } from '../types';

export async function getRealmRoles(realmName: string): Promise<Role[]> {
  const { data } = await apiClient.get<Role[]>(
    `/realms/${realmName}/roles`,
  );
  return data;
}

export async function createRealmRole(
  realmName: string,
  role: { name: string; description?: string },
): Promise<Role> {
  const { data } = await apiClient.post<Role>(
    `/realms/${realmName}/roles`,
    role,
  );
  return data;
}

export async function deleteRealmRole(
  realmName: string,
  roleName: string,
): Promise<void> {
  await apiClient.delete(`/realms/${realmName}/roles/${roleName}`);
}

export async function getUserRealmRoles(
  realmName: string,
  userId: string,
): Promise<Role[]> {
  const { data } = await apiClient.get<Role[]>(
    `/realms/${realmName}/users/${userId}/role-mappings/realm`,
  );
  return data;
}

export async function assignUserRealmRoles(
  realmName: string,
  userId: string,
  roleNames: string[],
): Promise<void> {
  await apiClient.post(
    `/realms/${realmName}/users/${userId}/role-mappings/realm`,
    { roleNames },
  );
}

export async function removeUserRealmRoles(
  realmName: string,
  userId: string,
  roleNames: string[],
): Promise<void> {
  await apiClient.delete(
    `/realms/${realmName}/users/${userId}/role-mappings/realm`,
    { data: { roleNames } },
  );
}

// ─── Client Roles ────────────────────────────────────────

export async function getClientRoles(
  realmName: string,
  clientId: string,
): Promise<Role[]> {
  const { data } = await apiClient.get<Role[]>(
    `/realms/${realmName}/clients/${clientId}/roles`,
  );
  return data;
}

export async function getUserClientRoles(
  realmName: string,
  userId: string,
  clientId: string,
): Promise<Role[]> {
  const { data } = await apiClient.get<Role[]>(
    `/realms/${realmName}/users/${userId}/role-mappings/clients/${clientId}`,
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
    `/realms/${realmName}/users/${userId}/role-mappings/clients/${clientId}`,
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
    `/realms/${realmName}/users/${userId}/role-mappings/clients/${clientId}`,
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

export async function getRealmRoleComposites(
  realmName: string,
  roleName: string,
): Promise<ContainedRole[]> {
  const { data } = await apiClient.get<ContainedRole[]>(
    `/realms/${realmName}/roles/${encodeURIComponent(roleName)}/composites`,
  );
  return data;
}

export async function addRealmRoleComposites(
  realmName: string,
  roleName: string,
  body: CompositeRolesBody,
): Promise<ContainedRole[]> {
  const { data } = await apiClient.post<ContainedRole[]>(
    `/realms/${realmName}/roles/${encodeURIComponent(roleName)}/composites`,
    body,
  );
  return data;
}

export async function removeRealmRoleComposites(
  realmName: string,
  roleName: string,
  body: CompositeRolesBody,
): Promise<void> {
  await apiClient.delete(
    `/realms/${realmName}/roles/${encodeURIComponent(roleName)}/composites`,
    { data: body },
  );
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
    `/realms/${realmName}/users/${userId}/role-mappings/effective`,
  );
  return data;
}
