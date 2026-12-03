import apiClient from './client';

/** The resources of the admin permissions (`<resource>:read|write`). */
export const PERMISSION_RESOURCES = [
  {
    id: 'realms',
    label: 'Realm settings',
    hint: 'settings, keys, themes, webhooks, attributes',
  },
  {
    id: 'users',
    label: 'Users',
    hint: 'users, credentials, MFA, role mappings, registrations',
  },
  { id: 'groups', label: 'Groups', hint: '' },
  { id: 'roles', label: 'Roles', hint: 'realm and client roles' },
  {
    id: 'clients',
    label: 'Clients',
    hint: 'clients, scopes, SAML, service accounts, NHI, SCIM',
  },
  { id: 'sessions', label: 'Sessions', hint: 'sessions, session risk' },
  {
    id: 'events',
    label: 'Events',
    hint: 'login and admin events, audit streams, statistics',
  },
  {
    id: 'identity-providers',
    label: 'Identity providers',
    hint: 'and user federation',
  },
  {
    id: 'authentication',
    label: 'Authentication',
    hint: 'flows, risk policies, brute force',
  },
  { id: 'authorization', label: 'Authorization policies', hint: '' },
  { id: 'organizations', label: 'Organizations', hint: '' },
  {
    id: 'impersonation',
    label: 'Impersonation',
    hint: 'refused to API keys by the server',
  },
  {
    id: 'system',
    label: 'System',
    hint: 'server-wide: plugins, upgrades, metrics; needs all realms',
  },
  {
    id: 'admin-accounts',
    label: 'Admin accounts',
    hint: 'admins and their MFA: amounts to full access',
  },
  {
    id: 'api-keys',
    label: 'Admin API keys',
    hint: 'create, edit, rotate and revoke keys like this one',
  },
] as const;

export type PermissionResource = (typeof PERMISSION_RESOURCES)[number]['id'];
export type PermissionLevel = 'none' | 'read' | 'write';

/** The read-only preset: every read of realm data, nothing server-wide. */
export const READ_ONLY_PRESET: Partial<
  Record<PermissionResource, PermissionLevel>
> = {
  realms: 'read',
  users: 'read',
  groups: 'read',
  roles: 'read',
  clients: 'read',
  sessions: 'read',
  events: 'read',
  'identity-providers': 'read',
  authentication: 'read',
  authorization: 'read',
  organizations: 'read',
};

/** A scoped admin API key as GET /admin/api-keys lists it (never the key). */
export interface AdminApiKey {
  id: string;
  name: string;
  description: string | null;
  keyPrefix: string;
  permissions: string[];
  allRealms: boolean;
  realms: string[];
  allowedIps: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  createdBy: string;
  revokedAt: string | null;
  /** When the secret was last rotated. */
  rotatedAt: string | null;
  /** Until when the secret before the last rotation still works. */
  previousKeyValidUntil: string | null;
  status: 'active' | 'expired' | 'revoked';
}

export interface CreateAdminApiKey {
  name: string;
  description?: string;
  permissions: string[];
  allRealms?: boolean;
  realms?: string[];
  expiresAt?: string;
  allowedIps?: string[];
}

export async function listAdminApiKeys(): Promise<AdminApiKey[]> {
  const { data } = await apiClient.get<AdminApiKey[]>('/api-keys');
  return data;
}

/** The created key, with its value in `key`: shown once. */
export async function createAdminApiKey(
  body: CreateAdminApiKey,
): Promise<AdminApiKey & { key: string }> {
  const { data } = await apiClient.post<AdminApiKey & { key: string }>(
    '/api-keys',
    body,
  );
  return data;
}

/** What an edit may change: never the permissions or realms. */
export interface UpdateAdminApiKey {
  name?: string;
  description?: string | null;
  allowedIps?: string[];
  /** Only an earlier expiry (or a first one). */
  expiresAt?: string;
}

export async function updateAdminApiKey(
  id: string,
  body: UpdateAdminApiKey,
): Promise<AdminApiKey> {
  const { data } = await apiClient.patch<AdminApiKey>(
    `/api-keys/${encodeURIComponent(id)}`,
    body,
  );
  return data;
}

/** The longest grace period of a rotation, in seconds (a day). */
export const MAX_ROTATION_GRACE_SECONDS = 86_400;

/** The rotated key, with its new value in `key`: shown once. */
export async function rotateAdminApiKey(
  id: string,
  gracePeriodSeconds: number,
): Promise<AdminApiKey & { key: string }> {
  const { data } = await apiClient.post<AdminApiKey & { key: string }>(
    `/api-keys/${encodeURIComponent(id)}/rotate`,
    { gracePeriodSeconds },
  );
  return data;
}

export async function revokeAdminApiKey(id: string): Promise<AdminApiKey> {
  const { data } = await apiClient.post<AdminApiKey>(
    `/api-keys/${encodeURIComponent(id)}/revoke`,
  );
  return data;
}

/** Permission levels per resource → the permission list the API takes. */
export function permissionsOf(
  levels: Partial<Record<PermissionResource, PermissionLevel>>,
): string[] {
  return PERMISSION_RESOURCES.flatMap(({ id }) => {
    const level = levels[id] ?? 'none';
    return level === 'none' ? [] : [`${id}:${level}`];
  });
}
