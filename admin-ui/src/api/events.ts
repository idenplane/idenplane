import apiClient from './client';

export interface LoginEvent {
  id: string;
  realmId: string;
  userId: string | null;
  sessionId: string | null;
  type: string;
  clientId: string | null;
  ipAddress: string | null;
  error: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface AdminEvent {
  id: string;
  realmId: string;
  adminUserId: string;
  operationType: string;
  resourceType: string;
  resourcePath: string;
  representation: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
  /** Position in the realm's hash chain (null until the backfill places it). */
  seq?: number | null;
  hash?: string | null;
}

/** The result of walking a realm's admin event hash chain. */
export interface AdminEventChainVerification {
  ok: boolean;
  checked: number;
  pending: number;
  anchor: { seq: number; hash: string };
  head: { seq: number; hash: string };
  firstBreak: {
    seq: number | null;
    id: string | null;
    createdAt: string | null;
    reason: 'modified' | 'linkage' | 'missing-hash' | 'truncated';
    message: string;
  } | null;
  verifiedAt: string;
}

export async function verifyAdminEvents(
  realmName: string,
): Promise<AdminEventChainVerification> {
  const { data } = await apiClient.get<AdminEventChainVerification>(
    `/realms/${encodeURIComponent(realmName)}/admin-events/verify`,
  );
  return data;
}

export interface EventFilters {
  type?: string;
  userId?: string;
  clientId?: string;
  operationType?: string;
  resourceType?: string;
  dateFrom?: string;
  dateTo?: string;
}

type Page = { first?: number; max?: number };
type LoginFilters = Omit<EventFilters, 'operationType' | 'resourceType'>;
type AdminFilters = Omit<EventFilters, 'type' | 'userId' | 'clientId'>;

export async function getLoginEvents(
  realmName: string,
  params?: LoginFilters & Page,
) {
  const { data } = await apiClient.get<LoginEvent[]>(
    `/realms/${encodeURIComponent(realmName)}/events`,
    { params },
  );
  return data;
}

export async function clearLoginEvents(realmName: string): Promise<void> {
  await apiClient.delete(`/realms/${encodeURIComponent(realmName)}/events`);
}

export async function getAdminEvents(
  realmName: string,
  params?: AdminFilters & Page,
) {
  const { data } = await apiClient.get<AdminEvent[]>(
    `/realms/${encodeURIComponent(realmName)}/admin-events`,
    { params },
  );
  return data;
}

export interface EventExport extends Page {
  format: 'json' | 'csv';
  dateFrom?: string;
  dateTo?: string;
  eventType?: string;
  userId?: string;
  clientId?: string;
  ipAddress?: string;
}

export async function downloadEvents(
  realm: string,
  kind: 'login' | 'admin',
  params: EventExport,
) {
  const { data } = await apiClient.get<string>(
    `/realms/${encodeURIComponent(realm)}/events/${kind}/export`,
    {
      params,
      // Preserve export text exactly, including large numbers in JSON. The
      // client's MFA and error handlers still need structured error responses.
      transformResponse: (body: string, _headers, status) => {
        if (status === 200) return body;
        try {
          return JSON.parse(body);
        } catch {
          return body;
        }
      },
    },
  );
  const file = new Blob([data], {
    type:
      params.format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json',
  });
  const url = URL.createObjectURL(file);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = `${kind}-events-${realm}.${params.format}`;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}
