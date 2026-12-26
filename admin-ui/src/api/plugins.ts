import apiClient from './client';

export interface Plugin {
  name: string;
  version: string;
  description: string;
  enabled: boolean;
  author?: string;
  homepage?: string;
}

export async function getPlugins(): Promise<Plugin[]> {
  const { data } = await apiClient.get<Plugin[]>('/plugins');
  return data;
}

export async function getPlugin(name: string): Promise<Plugin> {
  const { data } = await apiClient.get<Plugin>(
    `/plugins/${encodeURIComponent(name)}`,
  );
  return data;
}

export type PluginConfig = Record<string, unknown>;

export async function getPluginConfig(name: string): Promise<PluginConfig> {
  const { data } = await apiClient.get<{ config: PluginConfig }>(
    `/plugins/${encodeURIComponent(name)}/config`,
  );
  return data.config;
}

export async function replacePluginConfig(
  name: string,
  config: PluginConfig,
): Promise<void> {
  await apiClient.put(`/plugins/${encodeURIComponent(name)}/config`, {
    config,
  });
}

export async function enablePlugin(name: string): Promise<Plugin> {
  const { data } = await apiClient.post<Plugin>(
    `/plugins/${encodeURIComponent(name)}/enable`,
  );
  return data;
}

export async function disablePlugin(name: string): Promise<Plugin> {
  const { data } = await apiClient.post<Plugin>(
    `/plugins/${encodeURIComponent(name)}/disable`,
  );
  return data;
}

export async function deletePlugin(name: string): Promise<void> {
  await apiClient.delete(`/plugins/${encodeURIComponent(name)}`);
}
