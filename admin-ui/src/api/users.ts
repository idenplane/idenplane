import apiClient from './client';
import type { User, OfflineSession } from '../types';

/** Filters of the users list; empty ones are not sent. */
export interface UserListFilters {
  /** Any of username, email, first or last name. */
  search?: string;
  /** Custom attributes, space-separated key:value pairs. */
  q?: string;
  /** A realm role, or with roleClient a role of that client. */
  role?: string;
  roleClient?: string;
  /** A group id or name: its direct members. */
  group?: string;
  /** Match whole values instead of a part. */
  exact?: boolean;
}

/** Page `page` (1-based) of `limit` users, sent as first/max. */
export async function getUsers(
  realmName: string,
  page = 1,
  limit = 20,
  filters: UserListFilters = {},
): Promise<{ users: User[]; total: number }> {
  const params: Record<string, string | number> = {
    first: (page - 1) * limit,
    max: limit,
  };
  for (const key of ['search', 'q', 'role', 'roleClient', 'group'] as const) {
    const value = filters[key]?.trim();
    if (value) params[key] = value;
  }
  if (filters.exact) params.exact = 'true';
  const { data } = await apiClient.get<{ users: User[]; total: number }>(
    `/realms/${encodeURIComponent(realmName)}/users`,
    { params },
  );
  return data;
}

export async function getUserById(
  realmName: string,
  id: string,
): Promise<User> {
  const { data } = await apiClient.get<User>(
    `/realms/${encodeURIComponent(realmName)}/users/${id}`,
  );
  return data;
}

export async function createUser(
  realmName: string,
  user: Partial<User> & { password?: string },
): Promise<User> {
  const { data } = await apiClient.post<User>(
    `/realms/${encodeURIComponent(realmName)}/users`,
    user,
  );
  return data;
}

export async function updateUser(
  realmName: string,
  id: string,
  user: Partial<User>,
): Promise<User> {
  const { data } = await apiClient.put<User>(
    `/realms/${encodeURIComponent(realmName)}/users/${id}`,
    user,
  );
  return data;
}

export async function deleteUser(realmName: string, id: string): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/users/${id}`,
  );
}

export async function resetPassword(
  realmName: string,
  id: string,
  password: string,
  temporary = false,
): Promise<void> {
  await apiClient.put(
    `/realms/${encodeURIComponent(realmName)}/users/${id}/reset-password`,
    { password, temporary },
  );
}

export async function unlockUser(
  realmName: string,
  userId: string,
): Promise<void> {
  await apiClient.post(
    `/realms/${encodeURIComponent(realmName)}/brute-force/users/${encodeURIComponent(userId)}/unlock`,
  );
}

export async function sendVerificationEmail(
  realmName: string,
  userId: string,
): Promise<void> {
  await apiClient.post(
    `/realms/${encodeURIComponent(realmName)}/users/${encodeURIComponent(userId)}/send-verification-email`,
  );
}

export async function resetTotpMfa(
  realmName: string,
  userId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/users/${encodeURIComponent(userId)}/mfa/totp`,
  );
}

/**
 * A second factor a sign-in asks for after the password. `webauthn`: the
 * user's passkeys and security keys, where the realm counts them as one.
 */
export type MfaMethod = 'totp' | 'sms' | 'email' | 'webauthn';

export interface MfaStatus {
  enabled: boolean;
  methods?: MfaMethod[];
  /** Passkeys (WebAuthn credentials), counted apart from the second factors. */
  passkeys?: number;
}

export async function getMfaStatus(
  realmName: string,
  userId: string,
): Promise<MfaStatus> {
  const { data } = await apiClient.get<MfaStatus>(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/mfa/status`,
  );
  return data;
}

/** Remove only the user's SMS phone (keeps an authenticator app). */
export async function resetSmsMfa(
  realmName: string,
  userId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/mfa/sms`,
  );
}

/** Turn off only the user's email codes (keeps the other factors). */
export async function resetEmailMfa(
  realmName: string,
  userId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/mfa/email`,
  );
}

/**
 * Full MFA reset: second factors, recovery codes and, unless `keepPasskeys`,
 * the user's passkeys.
 */
export async function resetMfa(
  realmName: string,
  userId: string,
  options: { keepPasskeys?: boolean } = {},
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/mfa`,
    {
      params: options.keepPasskeys ? { keepPasskeys: 'true' } : undefined,
    },
  );
}

export interface UserPasskey {
  id: string;
  friendlyName: string | null;
  deviceType: string;
  backedUp: boolean;
  transports: string[];
  createdAt: string;
  lastUsedAt: string | null;
}

export async function getPasskeys(
  realmName: string,
  userId: string,
): Promise<UserPasskey[]> {
  const { data } = await apiClient.get<UserPasskey[]>(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/mfa/passkeys`,
  );
  return data;
}

export async function removePasskey(
  realmName: string,
  userId: string,
  credentialId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/mfa/passkeys/${encodeURIComponent(credentialId)}`,
  );
}

export async function getOfflineSessions(
  realmName: string,
  userId: string,
): Promise<OfflineSession[]> {
  const { data } = await apiClient.get<OfflineSession[]>(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/offline-sessions`,
  );
  return data;
}

export async function revokeOfflineSession(
  realmName: string,
  userId: string,
  tokenId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/users/${userId}/offline-sessions/${tokenId}`,
  );
}

export interface ImpersonationResult {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresIn: number;
  impersonationSessionId: string;
}

export async function impersonateUser(
  realmName: string,
  userId: string,
): Promise<ImpersonationResult> {
  const { data } = await apiClient.post<{
    access_token: string;
    refresh_token: string;
    token_type: string;
    expires_in: number;
    impersonation_session_id: string;
  }>(
    `/realms/${encodeURIComponent(realmName)}/users/${encodeURIComponent(userId)}/impersonate`,
  );
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    tokenType: data.token_type,
    expiresIn: data.expires_in,
    impersonationSessionId: data.impersonation_session_id,
  };
}

export interface ActiveImpersonation {
  impersonationSessionId: string;
  createdAt: string;
  expiresAt: string;
}

export async function getActiveImpersonations(
  realmName: string,
  userId: string,
): Promise<ActiveImpersonation[]> {
  const { data } = await apiClient.get<ActiveImpersonation[]>(
    `/realms/${encodeURIComponent(realmName)}/impersonation/users/${encodeURIComponent(userId)}`,
  );
  return data;
}

export async function endImpersonation(
  realmName: string,
  impersonationSessionId: string,
): Promise<void> {
  await apiClient.post(
    `/realms/${encodeURIComponent(realmName)}/impersonation/end`,
    {
      impersonationSessionId,
    },
  );
}
