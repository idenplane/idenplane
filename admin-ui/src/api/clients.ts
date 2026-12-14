import apiClient from './client';
import type { Client, User } from '../types';

export async function getClients(realmName: string): Promise<Client[]> {
  const { data } = await apiClient.get<Client[]>(
    `/realms/${encodeURIComponent(realmName)}/clients`,
  );
  return data;
}

export async function getClientById(
  realmName: string,
  id: string,
): Promise<Client> {
  const { data } = await apiClient.get<Client>(
    `/realms/${encodeURIComponent(realmName)}/clients/${encodeURIComponent(id)}`,
  );
  return data;
}

export async function createClient(
  realmName: string,
  client: Partial<Client>,
): Promise<Client> {
  const { data } = await apiClient.post<Client>(
    `/realms/${encodeURIComponent(realmName)}/clients`,
    client,
  );
  return data;
}

export async function updateClient(
  realmName: string,
  id: string,
  client: Partial<Client>,
): Promise<Client> {
  const { data } = await apiClient.put<Client>(
    `/realms/${encodeURIComponent(realmName)}/clients/${encodeURIComponent(id)}`,
    client,
  );
  return data;
}

export async function deleteClient(
  realmName: string,
  id: string,
): Promise<void> {
  await apiClient.delete(`/realms/${encodeURIComponent(realmName)}/clients/${encodeURIComponent(id)}`);
}

export async function regenerateSecret(
  realmName: string,
  id: string,
): Promise<{ clientSecret: string }> {
  const { data } = await apiClient.post<{ clientSecret: string }>(
    `/realms/${encodeURIComponent(realmName)}/clients/${encodeURIComponent(id)}/regenerate-secret`,
  );
  return data;
}

export async function getServiceAccountUser(
  realmName: string,
  clientId: string,
): Promise<User> {
  const { data } = await apiClient.get<User>(
    `/realms/${encodeURIComponent(realmName)}/clients/${encodeURIComponent(clientId)}/service-account-user`,
  );
  return data;
}
