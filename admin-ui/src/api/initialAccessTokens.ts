import apiClient from './client';

/** An initial access token for dynamic client registration (never the token itself). */
export interface InitialAccessToken {
  id: string;
  /** Creation time, seconds since the epoch (Keycloak's field). */
  timestamp: number;
  /** Lifetime in seconds (Keycloak's field). */
  expiration: number;
  count: number;
  remainingCount: number;
  expiresAt: string;
  createdAt: string;
  createdBy: string | null;
  expired: boolean;
}

/** The create response: the only time the token is shown. */
export interface CreatedInitialAccessToken extends InitialAccessToken {
  token: string;
}

export interface CreateInitialAccessTokenDto {
  /** Seconds the token can be used for (60 to 2592000). */
  expiration?: number;
  /** How many clients it can register (1 to 1000). */
  count?: number;
}

export async function getInitialAccessTokens(
  realmName: string,
): Promise<InitialAccessToken[]> {
  const { data } = await apiClient.get<InitialAccessToken[]>(
    `/realms/${realmName}/clients-initial-access`,
  );
  return data;
}

export async function createInitialAccessToken(
  realmName: string,
  dto: CreateInitialAccessTokenDto,
): Promise<CreatedInitialAccessToken> {
  const { data } = await apiClient.post<CreatedInitialAccessToken>(
    `/realms/${realmName}/clients-initial-access`,
    dto,
  );
  return data;
}

export async function deleteInitialAccessToken(
  realmName: string,
  id: string,
): Promise<void> {
  await apiClient.delete(`/realms/${realmName}/clients-initial-access/${id}`);
}
