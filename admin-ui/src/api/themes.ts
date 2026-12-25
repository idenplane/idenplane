import apiClient from './client';
import type {
  Theme,
  ThemeVersion,
  ThemeStyles,
  ThemeComponent,
  ThemeAssets,
  ThemeSettings,
} from '../types/theme';

export interface CreateThemePayload {
  name: string;
  description?: string;
  themeType: 'login' | 'account' | 'email' | 'full';
  styles?: ThemeStyles;
  components?: ThemeComponent[];
  assets?: Partial<ThemeAssets>;
  settings?: Partial<ThemeSettings>;
}

export interface UpdateThemePayload {
  description?: string;
  styles?: Partial<ThemeStyles>;
  components?: ThemeComponent[];
  assets?: Partial<ThemeAssets>;
  settings?: Partial<ThemeSettings>;
}

export interface ThemeListParams {
  themeType?: 'login' | 'account' | 'email' | 'full';
  status?: 'draft' | 'published' | 'archived';
  isActive?: boolean;
}

export async function getThemes(
  realmName: string,
  params?: ThemeListParams,
): Promise<Theme[]> {
  const searchParams = new URLSearchParams();
  if (params?.themeType) searchParams.set('themeType', params.themeType);
  if (params?.status) searchParams.set('status', params.status);
  if (params?.isActive !== undefined)
    searchParams.set('isActive', String(params.isActive));

  const queryString = searchParams.toString();
  const { data } = await apiClient.get<Theme[]>(
    `/realms/${encodeURIComponent(realmName)}/themes${queryString ? `?${queryString}` : ''}`,
  );
  return data;
}

export async function getThemeById(
  realmName: string,
  id: string,
): Promise<Theme> {
  const { data } = await apiClient.get<Theme>(
    `/realms/${encodeURIComponent(realmName)}/themes/${id}`,
  );
  return data;
}

export async function createTheme(
  realmName: string,
  payload: CreateThemePayload,
): Promise<Theme> {
  const { data } = await apiClient.post<Theme>(
    `/realms/${encodeURIComponent(realmName)}/themes`,
    payload,
  );
  return data;
}

export async function updateTheme(
  realmName: string,
  id: string,
  payload: UpdateThemePayload,
): Promise<Theme> {
  const { data } = await apiClient.put<Theme>(
    `/realms/${encodeURIComponent(realmName)}/themes/${id}`,
    payload,
  );
  return data;
}

export async function deleteTheme(
  realmName: string,
  id: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/themes/${id}`,
  );
}

export async function publishTheme(
  realmName: string,
  id: string,
): Promise<Theme> {
  const { data } = await apiClient.post<Theme>(
    `/realms/${encodeURIComponent(realmName)}/themes/${id}/publish`,
  );
  return data;
}

export async function getThemeVersions(
  realmName: string,
  id: string,
): Promise<ThemeVersion[]> {
  const { data } = await apiClient.get<ThemeVersion[]>(
    `/realms/${encodeURIComponent(realmName)}/themes/${id}/versions`,
  );
  return data;
}

export async function rollbackTheme(
  realmName: string,
  id: string,
  version: number,
): Promise<Theme> {
  const { data } = await apiClient.post<Theme>(
    `/realms/${encodeURIComponent(realmName)}/themes/${id}/restore/${version}`,
  );
  return data;
}

export interface RenderPreviewParams {
  styles?: ThemeStyles;
  components?: ThemeComponent[];
  assets?: Partial<ThemeAssets>;
  settings?: Partial<ThemeSettings>;
}

export interface RenderPreviewResponse {
  html: string;
}

export async function renderThemePreview(
  realmName: string,
  params: RenderPreviewParams,
): Promise<RenderPreviewResponse> {
  const { data } = await apiClient.post<RenderPreviewResponse>(
    `/realms/${encodeURIComponent(realmName)}/themes/preview`,
    params,
  );
  return data;
}
