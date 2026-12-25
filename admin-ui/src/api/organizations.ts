import apiClient from './client';

export interface Organization {
  id: string;
  realmId: string;
  slug: string;
  name: string;
  displayName: string | null;
  description: string | null;
  enabled: boolean;
  logoUrl: string | null;
  primaryColor: string | null;
  requireMfa: boolean;
  verifiedDomains?: string[];
  /** Home-realm discovery: send addresses in a verified domain to the SSO connection. */
  ssoRedirectByEmailDomain?: boolean;
  /** Add users with a verified address in a verified domain (or via the SSO connection). */
  autoAssignMembers?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OrgMember {
  id: string;
  organizationId: string;
  userId: string;
  role: 'owner' | 'admin' | 'member';
  joinedAt: string;
}

export interface OrgMemberWithUser extends OrgMember {
  user: {
    id: string;
    username: string;
    email: string | null;
    firstName: string | null;
    lastName: string | null;
  } | null;
}

export interface OrgInvitation {
  id: string;
  organizationId: string;
  email: string;
  role: 'owner' | 'admin' | 'member';
  expiresAt: string | null;
  acceptedAt: string | null;
  createdAt: string;
}

export async function getOrganizations(
  realmName: string,
): Promise<Organization[]> {
  const { data } = await apiClient.get<Organization[]>(
    `/realms/${encodeURIComponent(realmName)}/organizations`,
  );
  return data;
}

export async function getOrganization(
  realmName: string,
  slug: string,
): Promise<Organization> {
  const { data } = await apiClient.get<Organization>(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}`,
  );
  return data;
}

export async function createOrganization(
  realmName: string,
  payload: {
    slug: string;
    name: string;
    displayName?: string;
    description?: string;
    enabled?: boolean;
    logoUrl?: string;
    primaryColor?: string;
    requireMfa?: boolean;
  },
): Promise<Organization> {
  const { data } = await apiClient.post<Organization>(
    `/realms/${encodeURIComponent(realmName)}/organizations`,
    payload,
  );
  return data;
}

export async function updateOrganization(
  realmName: string,
  slug: string,
  payload: {
    name?: string;
    displayName?: string | null;
    description?: string | null;
    enabled?: boolean;
    logoUrl?: string | null;
    primaryColor?: string | null;
    requireMfa?: boolean;
    ssoRedirectByEmailDomain?: boolean;
    autoAssignMembers?: boolean;
  },
): Promise<Organization> {
  const { data } = await apiClient.put<Organization>(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}`,
    payload,
  );
  return data;
}

export async function deleteOrganization(
  realmName: string,
  slug: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}`,
  );
}

export async function getOrgMembers(
  realmName: string,
  slug: string,
): Promise<OrgMemberWithUser[]> {
  const { data } = await apiClient.get<OrgMemberWithUser[]>(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}/members`,
  );
  return data;
}

export async function addOrgMember(
  realmName: string,
  slug: string,
  payload: { userId: string; role?: 'owner' | 'admin' | 'member' },
): Promise<OrgMember> {
  const { data } = await apiClient.post<OrgMember>(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}/members`,
    payload,
  );
  return data;
}

export async function updateOrgMember(
  realmName: string,
  slug: string,
  userId: string,
  payload: { role: 'owner' | 'admin' | 'member' },
): Promise<OrgMember> {
  const { data } = await apiClient.put<OrgMember>(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}/members/${userId}`,
    payload,
  );
  return data;
}

export async function removeOrgMember(
  realmName: string,
  slug: string,
  userId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}/members/${userId}`,
  );
}

export async function getOrgInvitations(
  realmName: string,
  slug: string,
): Promise<OrgInvitation[]> {
  const { data } = await apiClient.get<OrgInvitation[]>(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}/invitations`,
  );
  return data;
}

/**
 * The create call returns the invitation token and its accept link, once;
 * the token is stored only hashed. `emailSent`: the link was emailed to the
 * invited address (false when the realm has no email set up).
 */
export interface CreatedOrgInvitation {
  id: string;
  token: string;
  acceptUrl: string;
  expiresAt: string;
  emailSent: boolean;
}

export async function createOrgInvitation(
  realmName: string,
  slug: string,
  payload: { email: string; role?: 'owner' | 'admin' | 'member' },
): Promise<CreatedOrgInvitation> {
  const { data } = await apiClient.post<CreatedOrgInvitation>(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}/invitations`,
    payload,
  );
  return data;
}

export interface DomainChallenge {
  domain: string;
  txtRecord: string;
  txtValue: string;
}

function domainVerificationPath(realmName: string, slug: string) {
  return `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}/verify-domain`;
}

export async function initiateDomainVerification(
  realmName: string,
  slug: string,
  domain: string,
) {
  const { data } = await apiClient.post<DomainChallenge>(
    `${domainVerificationPath(realmName, slug)}/initiate`,
    { domain },
  );
  return data;
}

export async function verifyDomain(
  realmName: string,
  slug: string,
  domain: string,
) {
  const { data } = await apiClient.post<{
    domain: string;
    verified: boolean;
    alreadyVerified?: boolean;
  }>(domainVerificationPath(realmName, slug), { domain });
  return data;
}

export interface OrgSsoConnection {
  id: string;
  organizationId: string;
  type: 'oidc' | 'saml';
  name: string;
  enabled: boolean;
  managedIdentityProvider?: boolean;
  /** The realm identity provider the connection signs in through. */
  identityProviderAlias: string | null;
  createdAt: string;
  updatedAt: string;
}

export async function getOrgSsoConnections(
  realmName: string,
  slug: string,
): Promise<OrgSsoConnection[]> {
  const { data } = await apiClient.get<OrgSsoConnection[]>(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}/sso-connections`,
  );
  return data;
}

export async function createOrgSsoConnection(
  realmName: string,
  slug: string,
  payload: {
    type: 'oidc' | 'saml';
    name: string;
    enabled?: boolean;
    config: Record<string, unknown>;
    identityProviderAlias?: string;
  },
): Promise<OrgSsoConnection> {
  const { data } = await apiClient.post<OrgSsoConnection>(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}/sso-connections`,
    payload,
  );
  return data;
}

export async function updateOrgSsoConnection(
  realmName: string,
  slug: string,
  connectionId: string,
  payload: {
    name?: string;
    enabled?: boolean;
    identityProviderAlias?: string | null;
  },
): Promise<OrgSsoConnection> {
  const { data } = await apiClient.put<OrgSsoConnection>(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}/sso-connections/${connectionId}`,
    payload,
  );
  return data;
}

export async function deleteOrgSsoConnection(
  realmName: string,
  slug: string,
  connectionId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}/sso-connections/${connectionId}`,
  );
}

/** Revokes an invitation that has not been accepted: its link stops working. */
export async function revokeOrgInvitation(
  realmName: string,
  slug: string,
  invitationId: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/organizations/${encodeURIComponent(slug)}/invitations/${invitationId}`,
  );
}
