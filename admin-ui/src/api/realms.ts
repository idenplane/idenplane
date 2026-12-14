import apiClient from './client';
import type { Realm, SigningAlgorithm } from '../types';

export async function getAllRealms(): Promise<Realm[]> {
  const { data } = await apiClient.get<Realm[]>('/realms');
  return data;
}

export async function getRealmByName(name: string): Promise<Realm> {
  const { data } = await apiClient.get<Realm>(`/realms/${encodeURIComponent(name)}`);
  return data;
}

export async function createRealm(
  realm: Partial<Realm>,
): Promise<Realm> {
  const { data } = await apiClient.post<Realm>('/realms', realm);
  return data;
}

export async function updateRealm(
  name: string,
  realm: Partial<Realm>,
): Promise<Realm> {
  const { data } = await apiClient.put<Realm>(`/realms/${encodeURIComponent(name)}`, realm);
  return data;
}

export async function deleteRealm(name: string): Promise<void> {
  await apiClient.delete(`/realms/${encodeURIComponent(name)}`);
}

export async function exportRealm(
  name: string,
  options?: { includeUsers?: boolean; includeSecrets?: boolean },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams();
  if (options?.includeUsers) params.set('includeUsers', 'true');
  if (options?.includeSecrets) params.set('includeSecrets', 'true');
  const { data } = await apiClient.get(`/realms/${encodeURIComponent(name)}/export?${params.toString()}`);
  return data;
}

/**
 * The export with users' password hashes and authenticator seeds, encrypted
 * with `passphrase`. A POST, so the passphrase never goes in a URL.
 */
export async function exportRealmWithCredentials(
  name: string,
  options: { includeSecrets?: boolean; passphrase: string },
): Promise<Record<string, unknown>> {
  const { data } = await apiClient.post(`/realms/${encodeURIComponent(name)}/export`, {
    includeUsers: true,
    includeSecrets: options.includeSecrets === true,
    includeCredentials: true,
    passphrase: options.passphrase,
  });
  return data;
}

/** True when an export file carries encrypted credentials (needs a passphrase). */
export function hasEncryptedCredentials(payload: Record<string, unknown>): boolean {
  const credentials = payload['credentials'];
  return (
    typeof credentials === 'object' &&
    credentials !== null &&
    (credentials as Record<string, unknown>)['format'] === 'idenplane-credentials'
  );
}

export async function importRealm(
  payload: Record<string, unknown>,
  options?: { overwrite?: boolean; passphrase?: string },
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams();
  if (options?.overwrite) params.set('overwrite', 'true');
  const { data } = await apiClient.post(`/realms/import?${params.toString()}`, payload, {
    headers: options?.passphrase ? { 'X-Credentials-Passphrase': options.passphrase } : undefined,
  });
  return data;
}

export interface ThemeInfo {
  name: string;
  displayName: string;
  description: string;
  /**
   * Problems found when the server loaded the theme's templates, e.g. a
   * login.hbs that ignores passkeyOnly. Warnings only: the theme works.
   */
  warnings?: string[];
  colors: {
    primaryColor: string;
    backgroundColor: string;
    cardColor: string;
    textColor: string;
    labelColor: string;
    inputBorderColor: string;
    inputBgColor: string;
    mutedColor: string;
  };
}

export async function getThemes(): Promise<ThemeInfo[]> {
  const { data } = await apiClient.get<ThemeInfo[]>('/realms/themes');
  return data;
}

/**
 * Sends the realm's test email to `to`. Rejects when it was not sent: 400
 * (bad address, email not configured) or 502 (the provider refused it or
 * could not be reached), with the reason in the response's `message`.
 */
export async function sendTestEmail(
  name: string,
  to: string,
): Promise<{ success: true; message: string }> {
  const { data } = await apiClient.post<{ success: true; message: string }>(
    `/realms/${encodeURIComponent(name)}/email/test`,
    { to },
  );
  return data;
}

/**
 * Sends a test message to the realm's own sender address. Rejects, like
 * {@link sendTestEmail}, when it was not sent.
 */
export async function testRealmSmtp(
  name: string,
): Promise<{ success: true }> {
  const { data } = await apiClient.post<{ success: true }>(
    `/realms/${encodeURIComponent(name)}/smtp/test`,
  );
  return data;
}

/** A realm's published signing key (no key material; the public keys are in its JWKS). */
export interface SigningKey {
  kid: string;
  /** RS256 (RSA), ES256 (EC P-256) or EdDSA (Ed25519). */
  algorithm: string;
  createdAt: string;
  /** The key that signs with its algorithm: each algorithm has its own current key. SAML uses the RS256 one. */
  current: boolean;
  /** current: signs; previous: replaced, still verifies; next: published by the schedule, signs from activatesAt. */
  status?: 'current' | 'previous' | 'next';
  /** When the key starts (or started) signing; null if from its creation. */
  activatesAt?: string | null;
  /** When the rotation schedule retires a previous key; null if nothing will. */
  retiresAt?: string | null;
}

export async function getSigningKeys(name: string): Promise<SigningKey[]> {
  const { data } = await apiClient.get<SigningKey[]>(`/realms/${encodeURIComponent(name)}/keys`);
  return data;
}

/** A realm's scheduled signing key rotation and what it does next. */
export interface SigningKeyRotation {
  rotationDays: number;
  prePublishHours: number;
  retainDays: number;
  /** The retention that applies: the setting, or the minimum the realm's lifetimes need. */
  effectiveRetainDays: number;
  nextPublishAt: string | null;
  nextActivationAt: string | null;
  retiresAt: Record<string, string | null>;
}

export async function getSigningKeyRotation(name: string): Promise<SigningKeyRotation> {
  const { data } = await apiClient.get<SigningKeyRotation>(`/realms/${encodeURIComponent(name)}/keys/rotation`);
  return data;
}

/**
 * Adds a new current signing key of `algorithm` (default RS256; the first
 * key of an algorithm the realm has none of). The previous keys of that
 * algorithm stay published until retired; with `retirePrevious` they are
 * retired at once (everyone signs in again).
 */
export async function rotateSigningKey(
  name: string,
  options?: { retirePrevious?: boolean; algorithm?: SigningAlgorithm },
): Promise<{ current: string; retired: string[]; keys: SigningKey[] }> {
  const { data } = await apiClient.post(`/realms/${encodeURIComponent(name)}/keys/rotate`, {
    retirePrevious: options?.retirePrevious === true,
    algorithm: options?.algorithm ?? 'RS256',
  });
  return data;
}

/** Retires (deletes) a key that no longer signs. */
export async function retireSigningKey(
  name: string,
  kid: string,
): Promise<{ retired: string; keys: SigningKey[] }> {
  const { data } = await apiClient.delete(`/realms/${encodeURIComponent(name)}/keys/${encodeURIComponent(kid)}`);
  return data;
}
