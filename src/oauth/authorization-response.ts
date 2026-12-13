import type { Response } from 'express';
import type { Realm } from '@prisma/client';
import type { ThemeRenderService } from '../theme/theme-render.service.js';

export const RESPONSE_MODES = ['query', 'fragment', 'form_post'] as const;

export interface AuthorizationFormPost {
  url: string;
  fields: Record<string, string>;
}

export type AuthorizationResponse =
  | { redirectUrl: string; formPost?: never }
  | { redirectUrl?: never; formPost: AuthorizationFormPost };

export function authorizationResponse(
  redirectUri: string,
  mode: string | undefined,
  fields: Record<string, string>,
  state?: string,
): AuthorizationResponse {
  const url = new URL(redirectUri);
  if (state !== undefined) fields = { ...fields, state };

  if (mode === 'form_post') return { formPost: { url: url.href, fields } };
  if (mode === 'fragment') {
    url.hash = new URLSearchParams(fields).toString();
  } else {
    for (const [name, value] of Object.entries(fields)) {
      url.searchParams.set(name, value);
    }
  }
  return { redirectUrl: url.toString() };
}

export function sendAuthorizationResponse(
  res: Response,
  realm: Realm,
  theme: ThemeRenderService,
  result: AuthorizationResponse,
): void {
  if (result.formPost) {
    theme.renderAuthorizationForm(res, realm, result.formPost);
  } else {
    res.redirect(302, result.redirectUrl);
  }
}
