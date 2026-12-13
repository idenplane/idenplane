import apiClient from './client';

export interface LockedUser {
  id: string;
  username: string;
  email: string | null;
  lockedUntil: string;
}

export async function getLockedUsers(realmName: string): Promise<LockedUser[]> {
  const { data } = await apiClient.get<LockedUser[]>(
    `/realms/${encodeURIComponent(realmName)}/brute-force/locked-users`,
  );
  return data;
}

/** An IP address whose sign-ins are blocked by the per-IP lockout. */
export interface BlockedIp {
  ipAddress: string;
  lockedUntil: string;
}

export async function getBlockedIps(realmName: string): Promise<BlockedIp[]> {
  const { data } = await apiClient.get<BlockedIp[]>(
    `/realms/${encodeURIComponent(realmName)}/brute-force/blocked-ips`,
  );
  return data;
}

/** Lifts a block early. Needs a recent second factor (use withStepUp). */
export async function unblockIp(realmName: string, ip: string): Promise<void> {
  await apiClient.post(
    `/realms/${encodeURIComponent(realmName)}/brute-force/blocked-ips/${encodeURIComponent(ip)}/unblock`,
  );
}
