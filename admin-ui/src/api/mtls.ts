import apiClient from './client';

export type CertificateScope = { realm: string } & (
  | { kind: 'client'; clientId: string; clientName: string }
  | { kind: 'ca' | 'revoked' }
);

interface Certificate {
  id: string;
  createdAt: string;
  subject: string;
  x5tS256: string;
  notBefore?: string;
  notAfter: string;
}

interface Revocation {
  id: string;
  createdAt: string;
  x5tS256: string | null;
  issuerDn: string | null;
  serialNumber: string | null;
  reason: string | null;
}

export type CertificateRow = Certificate | Revocation;
export type CertificateDetails =
  | Revocation
  | (Certificate & {
      certificatePem: string;
      issuer?: string;
      serialNumber?: string;
    });

export type CertificateInput = (
  | { certificatePem: string }
  | { x5tS256: string }
  | { issuerDn: string; serialNumber: string }
) & { reason?: string };

const realmPath = (realm: string) => `/realms/${encodeURIComponent(realm)}`;

function collection(scope: CertificateScope) {
  const base = realmPath(scope.realm);
  switch (scope.kind) {
    case 'client':
      return `${base}/clients/${encodeURIComponent(scope.clientId)}/tls-certificates`;
    case 'ca':
      return `${base}/tls-trust-anchors`;
    case 'revoked':
      return `${base}/tls-revoked-certificates`;
  }
}

export async function listCertificates(scope: CertificateScope) {
  const { data } = await apiClient.get<CertificateRow[]>(collection(scope));
  return data;
}

export async function getCertificate(scope: CertificateScope, id: string) {
  const { data } = await apiClient.get<CertificateDetails>(
    `${collection(scope)}/${encodeURIComponent(id)}`,
  );
  return data;
}

export async function addCertificate(
  scope: CertificateScope,
  input: CertificateInput,
) {
  await apiClient.post(collection(scope), input);
}

export async function removeCertificate(scope: CertificateScope, id: string) {
  await apiClient.delete(`${collection(scope)}/${encodeURIComponent(id)}`);
}

export interface MtlsSettings {
  mtlsClientAuthEnabled: boolean;
  mtlsTrustGlobalAnchors: boolean;
}

export async function updateMtlsSetting(
  realm: string,
  setting: keyof MtlsSettings,
  enabled: boolean,
) {
  await apiClient.patch(realmPath(realm), { [setting]: enabled });
}
