import apiClient from './client';

export type AdminRole = 'super-admin' | 'realm-admin' | 'view-only';

/** GET /admin/auth/me: the signed-in admin as the server authorizes it. */
export interface AdminMe {
  userId: string;
  username: string | null;
  kind: 'user' | 'api-key';
  roles: AdminRole[];
  superAdmin: boolean;
  mcpRemoteEnabled?: boolean;
  /** Reads every realm (super-admin or view-only). */
  readAllRealms: boolean;
  /** Changes every realm and runs server-wide operations. */
  writeAllRealms: boolean;
  /** Realms managed as a realm-admin. */
  managedRealms: string[];
  /** Console MFA; null for the admin API key. */
  mfa: {
    enrolled: boolean;
    required: boolean;
    /** This session proved a second factor. */
    verified: boolean;
    amr: string[];
    authTime: number | null;
  } | null;
}

export async function getMe(): Promise<AdminMe> {
  const { data } = await apiClient.get<AdminMe>('/auth/me');
  return data;
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<string> {
  const { data } = await apiClient.post<{ access_token: string }>('/auth/change-password', {
    currentPassword,
    newPassword,
  });
  return data.access_token;
}

/** A master realm admin, as GET /admin/admin-accounts lists it. */
export interface AdminAccount {
  id: string;
  username: string;
  email: string | null;
  enabled: boolean;
  roles: AdminRole[];
  realms: string[];
  /** Console second factors. */
  mfa: {
    enrolled: boolean;
    totp: boolean;
    passkeys: number;
    recoveryCodes: number;
    oldFormatRecoveryCodes: boolean;
  };
}

export async function listAdminAccounts(): Promise<AdminAccount[]> {
  const { data } = await apiClient.get<AdminAccount[]>('/admin-accounts');
  return data;
}

export async function setAdminRealms(
  userId: string,
  realms: string[],
): Promise<{ realms: string[] }> {
  const { data } = await apiClient.put<{ realms: string[] }>(
    `/admin-accounts/${encodeURIComponent(userId)}/realms`,
    { realms },
  );
  return data;
}

export interface ConnectedApp {
  clientId: string;
  name: string;
  redirectHost: string;
  userId: string | null;
  username: string | null;
  scope: string;
  consentedAt: string | null;
  lastUsed: string | null;
}

const connectionsPath = (all: boolean) => all ? '/mcp/connections' : '/auth/connected-apps';

export async function connectedApps(all: boolean): Promise<ConnectedApp[]> {
  const { data } = await apiClient.get<ConnectedApp[]>(connectionsPath(all));
  return data;
}

export async function revokeApp(clientId: string, all: boolean) {
  await apiClient.delete(`${connectionsPath(all)}/${encodeURIComponent(clientId)}`);
}
