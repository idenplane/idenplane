import apiClient from './client';

export type StreamType = 'http' | 'syslog';

export interface StreamSettings {
  name: string;
  enabled: boolean;
  url?: string;
  httpHeaders?: Record<string, string>;
  syslogHost?: string;
  syslogPort?: number;
  syslogProtocol?: 'udp' | 'tcp';
  syslogFacility?: number;
}

interface StreamResponse {
  id: string;
  name: string;
  enabled: boolean;
  streamType: StreamType;
  url: string | null;
  httpHeaders: Record<string, string> | null;
  syslogHost: string | null;
  syslogPort: number | null;
  syslogProtocol: 'udp' | 'tcp';
  syslogFacility: number;
  createdAt: string;
  updatedAt: string;
}

export type AuditStream = Omit<StreamResponse, 'httpHeaders'> & {
  headerNames: string[];
};

function streams(realm: string) {
  return `/realms/${encodeURIComponent(realm)}/audit-streams`;
}

// Header values never belong in the query cache or an editable input.
function readStream({ httpHeaders, ...stream }: StreamResponse): AuditStream {
  return { ...stream, headerNames: Object.keys(httpHeaders ?? {}) };
}

export async function listAuditStreams(realm: string) {
  const { data } = await apiClient.get<StreamResponse[]>(streams(realm));
  return data.map(readStream);
}

export async function getAuditStream(realm: string, id: string) {
  const { data } = await apiClient.get<StreamResponse>(
    `${streams(realm)}/${encodeURIComponent(id)}`,
  );
  return readStream(data);
}

export async function createAuditStream(
  realm: string,
  body: StreamSettings & { streamType: StreamType },
) {
  await apiClient.post(streams(realm), body);
}

export async function updateAuditStream(
  realm: string,
  id: string,
  body: StreamSettings,
) {
  await apiClient.put(`${streams(realm)}/${encodeURIComponent(id)}`, body);
}

export async function deleteAuditStream(realm: string, id: string) {
  await apiClient.delete(`${streams(realm)}/${encodeURIComponent(id)}`);
}
