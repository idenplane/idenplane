import apiClient from './client';
import type {
  NhiIdentity,
  NhiCredential,
  NhiCredentialPolicy as Policy,
  NhiUsageStats,
  NhiAuditLog,
  NhiTlsAuthMode,
} from '../types';

// ── Types ────────────────────────────────────────────────────────────────────

/** The server's NhiIdentityType (prisma/schema.prisma). */
export type NhiIdentityType =
  'IOT_DEVICE' | 'AI_AGENT' | 'SERVICE' | 'MACHINE_TO_MACHINE';
export type NhiLifecycleStatus =
  'PROVISIONING' | 'ACTIVE' | 'SUSPENDED' | 'DECOMMISSIONED';
/** The server's NhiCredentialType. MTLS is a legacy alias of CERTIFICATE. */
export type NhiCredentialType =
  'API_KEY' | 'CERTIFICATE' | 'JWT' | 'OAUTH' | 'MTLS';

export interface CreateNhiIdentityDto {
  name: string;
  identityType?: NhiIdentityType;
  description?: string;
  permissionScopes?: string[];
  agentPurpose?: string;
  metadata?: Record<string, unknown>;
  tags?: string[];
}

export interface UpdateNhiIdentityDto {
  name?: string;
  description?: string | null;
  enabled?: boolean;
  permissionScopes?: string[];
  agentPurpose?: string | null;
  metadata?: Record<string, unknown>;
  tags?: string[];
}

/** The one subject/SAN rule of a PKI certificate credential. */
export type NhiPkiRuleField =
  | 'tlsClientAuthSubjectDn'
  | 'tlsClientAuthSanDns'
  | 'tlsClientAuthSanUri'
  | 'tlsClientAuthSanIp'
  | 'tlsClientAuthSanEmail';

export interface CreateNhiCredentialDto extends Partial<
  Record<NhiPkiRuleField, string>
> {
  credentialType?: NhiCredentialType;
  name: string;
  expiresAt?: string;
  allowedIpRanges?: string[];
  rotationRequired?: boolean;
  /** RFC 8705: SELF_SIGNED pins certificatePem; PKI names one rule. */
  tlsAuthMode?: NhiTlsAuthMode;
  /** The certificate only; a private key is refused. */
  certificatePem?: string;
  /** JWT: exactly one of publicKeyPem, jwks, jwksUri and jwksFromIssuer. */
  publicKeyPem?: string;
  jwks?: { keys: Record<string, unknown>[] };
  jwksUri?: string;
  /** JWT: find the jwksUri by OpenID Connect discovery of jwtIssuer, when created. */
  jwksFromIssuer?: boolean;
  /** JWT signing algorithm. When unset, accepts RS256, ES256, PS256, PS384 and PS512. */
  jwtSigningAlgorithm?: string;
  /** JWT: the iss the assertion must carry; the identity's id when unset. */
  jwtIssuer?: string;
  /** JWT: the aud the assertion must carry; the realm's issuer or token endpoint when unset. */
  jwtAudience?: string;
  /** JWT: the sub the assertion carries (needs jwtIssuer); the identity's id when unset. */
  jwtSubject?: string;
  /** JWT: how far ahead exp may be, in seconds (60 to 86400); 300 when unset. */
  jwtMaxAssertionLifetime?: number;
}

export interface RotateNhiCredentialDto extends Partial<
  Record<NhiPkiRuleField, string>
> {
  name?: string;
  /** SELF_SIGNED: the new certificate. */
  certificatePem?: string;
  /** Seconds the old certificate keeps working. Default: the policy's, else 86400. */
  overlapSeconds?: number;
}

export type NhiClientAuthMethod =
  | 'self_signed_tls_client_auth'
  | 'tls_client_auth'
  | 'client_secret_basic'
  | 'client_secret_post';

/** The OAuth client of an NHI identity: certificate (RFC 8705) or OAUTH credential secret. */
export interface NhiOAuthClient {
  id: string;
  clientId: string;
  name: string | null;
  enabled: boolean;
  clientType: 'CONFIDENTIAL';
  grantTypes: string[];
  tokenEndpointAuthMethod: NhiClientAuthMethod;
  /** True for the certificate methods; secret-authenticated tokens are not bound. */
  tlsClientCertificateBoundAccessTokens: boolean;
  nhiIdentityId: string;
  tokenEndpoint: string;
  mtlsClientAuthEnabled: boolean;
  createdAt: string;
}

export interface SetCertificateDto {
  certificatePem: string;
  certificateChain?: string;
  privateKeyPem?: string;
}

export const certificateAlgorithms = [
  'ECDSA_P256',
  'ECDSA_P384',
  'RSA_2048',
  'RSA_4096',
] as const;
export type CertificateAlgorithm = (typeof certificateAlgorithms)[number];

export interface GenerateCertificateDto {
  name: string;
  subjectCommonName?: string;
  subjectOrganization?: string;
  subjectOrganizationalUnit?: string;
  subjectLocality?: string;
  subjectState?: string;
  subjectCountry?: string;
  subjectAlternativeNames?: string;
  validityDays?: number;
  keyAlgorithm?: CertificateAlgorithm;
}

export interface CertificateInfo {
  subject: string;
  issuer: string;
  notBefore: string;
  notAfter: string;
  fingerprint: string;
}

export interface DeviceCertificate {
  certificatePem: string;
  privateKeyPem: string;
  info: CertificateInfo;
}

interface RequestLimits {
  maxRequestsPerDay: number | null;
  maxRequestsPerMonth: number | null;
  rateLimitPerMinute: number | null;
}

export type NhiCredentialPolicy = Omit<Policy, keyof RequestLimits> &
  RequestLimits;

export interface CreateNhiCredentialPolicyDto extends Partial<RequestLimits> {
  name: string;
  description?: string;
  enabled?: boolean;
  priority?: number;
  credentialType?: NhiCredentialType;
  rotationIntervalDays?: number;
  rotationBeforeDays?: number;
  autoRotate?: boolean;
  maxCredentialAgeDays?: number;
  rotationOverlapSeconds?: number;
  requireCertificate?: boolean;
  requireIpRestriction?: boolean;
  requireAuditLogging?: boolean;
}

export type UpdateNhiCredentialPolicyDto =
  Partial<CreateNhiCredentialPolicyDto>;

export interface BulkDeviceItemDto {
  name: string;
  description?: string;
  generateCertificate?: boolean;
  certificateKeyAlgorithm?: CertificateAlgorithm;
  permissionScopes?: string[];
  enabled?: boolean;
  environment?: string;
  certificateValidityDays?: number;
  metadata?: Record<string, unknown>;
  tags?: string[];
}

export interface BulkRegistrationDto {
  devices: BulkDeviceItemDto[];
}

export interface BulkRegistrationResponseDto {
  total: number;
  successful: number;
  failed: number;
  results: Array<{
    name: string;
    success: boolean;
    id: string;
    certificateInfo?: CertificateInfo;
    certificatePem?: string;
    privateKeyPem?: string;
    error?: string;
  }>;
}

export interface AuditLogQuery {
  nhiIdentityId?: string;
  action?: string;
  success?: boolean;
  dateFrom?: string;
  dateTo?: string;
  first?: number;
  max?: number;
}

// ── NHI Identity API functions ────────────────────────────────────────────────

export async function getNhiIdentities(
  realmName: string,
): Promise<NhiIdentity[]> {
  const { data } = await apiClient.get<NhiIdentity[]>(
    `/realms/${encodeURIComponent(realmName)}/nhi`,
  );
  return data;
}

export async function getNhiIdentityById(
  realmName: string,
  id: string,
): Promise<NhiIdentity> {
  const { data } = await apiClient.get<NhiIdentity>(
    `/realms/${encodeURIComponent(realmName)}/nhi/${id}`,
  );
  return data;
}

export async function createNhiIdentity(
  realmName: string,
  dto: CreateNhiIdentityDto,
): Promise<NhiIdentity> {
  const { data } = await apiClient.post<NhiIdentity>(
    `/realms/${encodeURIComponent(realmName)}/nhi`,
    dto,
  );
  return data;
}

export async function updateNhiIdentity(
  realmName: string,
  id: string,
  dto: UpdateNhiIdentityDto,
): Promise<NhiIdentity> {
  const { data } = await apiClient.put<NhiIdentity>(
    `/realms/${encodeURIComponent(realmName)}/nhi/${id}`,
    dto,
  );
  return data;
}

export async function deleteNhiIdentity(
  realmName: string,
  id: string,
): Promise<void> {
  await apiClient.delete(`/realms/${encodeURIComponent(realmName)}/nhi/${id}`);
}

// ── Lifecycle API functions ───────────────────────────────────────────────────

export async function activateNhiIdentity(
  realmName: string,
  id: string,
): Promise<NhiIdentity> {
  const { data } = await apiClient.post<NhiIdentity>(
    `/realms/${encodeURIComponent(realmName)}/nhi/${encodeURIComponent(id)}/activate`,
  );
  return data;
}

export async function suspendNhiIdentity(
  realmName: string,
  id: string,
): Promise<NhiIdentity> {
  const { data } = await apiClient.post<NhiIdentity>(
    `/realms/${encodeURIComponent(realmName)}/nhi/${id}/suspend`,
  );
  return data;
}

export async function reactivateNhiIdentity(
  realmName: string,
  id: string,
): Promise<NhiIdentity> {
  const { data } = await apiClient.post<NhiIdentity>(
    `/realms/${encodeURIComponent(realmName)}/nhi/${id}/reactivate`,
  );
  return data;
}

export async function decommissionNhiIdentity(
  realmName: string,
  id: string,
): Promise<NhiIdentity> {
  const { data } = await apiClient.post<NhiIdentity>(
    `/realms/${encodeURIComponent(realmName)}/nhi/${id}/decommission`,
  );
  return data;
}

// ── Credential API functions ──────────────────────────────────────────────────

export async function createNhiCredential(
  realmName: string,
  identityId: string,
  dto: CreateNhiCredentialDto,
): Promise<NhiCredential> {
  const { data } = await apiClient.post<NhiCredential>(
    `/realms/${encodeURIComponent(realmName)}/nhi/${identityId}/credentials`,
    dto,
  );
  return data;
}

export async function getNhiCredentials(
  realmName: string,
  identityId: string,
): Promise<NhiCredential[]> {
  const { data } = await apiClient.get<NhiCredential[]>(
    `/realms/${encodeURIComponent(realmName)}/nhi/${identityId}/credentials`,
  );
  return data;
}

export async function revokeNhiCredential(
  realmName: string,
  identityId: string,
  credentialId: string,
): Promise<void> {
  await apiClient.post(
    `/realms/${encodeURIComponent(realmName)}/nhi/${identityId}/credentials/${credentialId}/revoke`,
  );
}

export async function rotateNhiCredential(
  realmName: string,
  identityId: string,
  credentialId: string,
  dto: RotateNhiCredentialDto = {},
): Promise<{ newCredential: NhiCredential; oldCredential?: NhiCredential }> {
  const { data } = await apiClient.post<{
    newCredential: NhiCredential;
    oldCredential?: NhiCredential;
  }>(
    `/realms/${encodeURIComponent(realmName)}/nhi/${identityId}/credentials/${credentialId}/rotate`,
    dto,
  );
  return data;
}

// ── OAuth client (RFC 8705 NHI binding) ───────────────────────────────────────

/** The identity's OAuth client, or `null` when it has none. */
export async function getNhiOAuthClient(
  realmName: string,
  identityId: string,
): Promise<NhiOAuthClient | null> {
  try {
    const { data } = await apiClient.get<NhiOAuthClient>(
      `/realms/${encodeURIComponent(realmName)}/nhi/${identityId}/oauth-client`,
    );
    return data;
  } catch (err) {
    if ((err as { response?: { status?: number } }).response?.status === 404) {
      return null;
    }
    throw err;
  }
}

export async function createNhiOAuthClient(
  realmName: string,
  identityId: string,
  dto: { tokenEndpointAuthMethod?: NhiClientAuthMethod } = {},
): Promise<NhiOAuthClient> {
  const { data } = await apiClient.post<NhiOAuthClient>(
    `/realms/${encodeURIComponent(realmName)}/nhi/${identityId}/oauth-client`,
    dto,
  );
  return data;
}

export async function deleteNhiOAuthClient(
  realmName: string,
  identityId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/nhi/${identityId}/oauth-client`,
  );
}

// ── Certificate API functions ──────────────────────────────────────────────────

export async function setNhiCertificate(
  realmName: string,
  identityId: string,
  dto: SetCertificateDto,
): Promise<NhiIdentity> {
  const { data } = await apiClient.post<NhiIdentity>(
    `/realms/${encodeURIComponent(realmName)}/nhi/${identityId}/certificate`,
    dto,
  );
  return data;
}

export async function generateDeviceCertificate(
  realmName: string,
  dto: GenerateCertificateDto,
): Promise<DeviceCertificate> {
  const { data } = await apiClient.post(
    `/realms/${encodeURIComponent(realmName)}/nhi/device-certificates`,
    dto,
  );
  return data;
}

// ── Usage Statistics API functions ────────────────────────────────────────────

export async function getNhiUsageStats(
  realmName: string,
  identityId: string,
): Promise<NhiUsageStats> {
  const { data } = await apiClient.get<NhiUsageStats>(
    `/realms/${encodeURIComponent(realmName)}/nhi/${identityId}/stats`,
  );
  return data;
}

// ── Bulk Registration API functions ────────────────────────────────────────────

export async function bulkRegisterDevices(
  realmName: string,
  dto: BulkRegistrationDto,
): Promise<BulkRegistrationResponseDto> {
  const { data } = await apiClient.post<BulkRegistrationResponseDto>(
    `/realms/${encodeURIComponent(realmName)}/nhi/devices/bulk-register`,
    dto,
  );
  return data;
}

// ── Credential Policy API functions ───────────────────────────────────────────

export async function createNhiCredentialPolicy(
  realmName: string,
  dto: CreateNhiCredentialPolicyDto,
): Promise<NhiCredentialPolicy> {
  const { data } = await apiClient.post<NhiCredentialPolicy>(
    `/realms/${encodeURIComponent(realmName)}/nhi/credential-policies`,
    dto,
  );
  return data;
}

export async function getNhiCredentialPolicies(
  realmName: string,
): Promise<NhiCredentialPolicy[]> {
  const { data } = await apiClient.get<NhiCredentialPolicy[]>(
    `/realms/${encodeURIComponent(realmName)}/nhi/credential-policies`,
  );
  return data;
}

export async function getNhiCredentialPolicyById(
  realmName: string,
  policyId: string,
): Promise<NhiCredentialPolicy> {
  const { data } = await apiClient.get<NhiCredentialPolicy>(
    `/realms/${encodeURIComponent(realmName)}/nhi/credential-policies/${policyId}`,
  );
  return data;
}

export async function updateNhiCredentialPolicy(
  realmName: string,
  policyId: string,
  dto: UpdateNhiCredentialPolicyDto,
): Promise<NhiCredentialPolicy> {
  const { data } = await apiClient.put<NhiCredentialPolicy>(
    `/realms/${encodeURIComponent(realmName)}/nhi/credential-policies/${policyId}`,
    dto,
  );
  return data;
}

export async function deleteNhiCredentialPolicy(
  realmName: string,
  policyId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/nhi/credential-policies/${policyId}`,
  );
}

// ── Rotation Status API functions ─────────────────────────────────────────────

export async function getPolicyRotationStatus(
  realmName: string,
  policyId: string,
): Promise<
  Array<{
    identityId: string;
    name: string;
    credentialId: string;
    status: string;
  }>
> {
  const { data } = await apiClient.get(
    `/realms/${encodeURIComponent(realmName)}/nhi/credential-policies/${policyId}/rotation-status`,
  );
  return data;
}

export async function getRotationStatusSummary(realmName: string): Promise<{
  totalRequiringRotation: number;
  dueForRotation: number;
  mustRotate: number;
  autoRotateEnabled: number;
  policies: Array<{
    policyId: string;
    policyName: string;
    credentialType: NhiCredentialType;
    totalCredentials: number;
    credentialsRequiringRotation: number;
    dueForRotation: number;
    mustRotate: number;
  }>;
}> {
  const { data } = await apiClient.get(
    `/realms/${encodeURIComponent(realmName)}/nhi/rotation-status`,
  );
  return data;
}

// ── Audit Log API functions ───────────────────────────────────────────────────

export async function queryNhiAuditLogs(
  realmName: string,
  query?: AuditLogQuery,
): Promise<NhiAuditLog[]> {
  const params = new URLSearchParams();
  if (query?.nhiIdentityId) params.append('nhiIdentityId', query.nhiIdentityId);
  if (query?.action) params.append('action', query.action);
  if (query?.success !== undefined)
    params.append('success', String(query.success));
  if (query?.dateFrom) params.append('dateFrom', query.dateFrom);
  if (query?.dateTo) params.append('dateTo', query.dateTo);
  if (query?.first !== undefined) params.append('first', String(query.first));
  if (query?.max !== undefined) params.append('max', String(query.max));

  const { data } = await apiClient.get<NhiAuditLog[]>(
    `/realms/${encodeURIComponent(realmName)}/nhi/audit-logs?${params.toString()}`,
  );
  return data;
}

export async function clearNhiAuditLogs(
  realmName: string,
  nhiIdentityId?: string,
): Promise<void> {
  const params = nhiIdentityId ? `?nhiIdentityId=${nhiIdentityId}` : '';
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/nhi/audit-logs${params}`,
  );
}
