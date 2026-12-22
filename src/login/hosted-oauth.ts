import type { Request, Response } from 'express';
import type { Realm } from '@prisma/client';
import {
  loginFormParamKeys,
  UNMET_AUTHENTICATION_REQUIREMENTS,
} from '../authn-core/acr-enforcement.js';
import {
  pickOAuthParams,
  type AuthorizeParams,
} from '../authn-core/oauth-params.js';
import type { OAuthService } from '../oauth/oauth.service.js';
import {
  authorizationResponse,
  sendAuthorizationResponse,
} from '../oauth/authorization-response.js';
import { serverText } from '../theme/server-messages.js';
import type { ThemeRenderService } from '../theme/theme-render.service.js';

const OAUTH_COOKIE_MAX_LENGTH = 3800;
const MFA_RESTART_COOKIE = 'IDENPLANE_MFA_RESTART';

/** Only a still-registered callback may receive a failed MFA continuation. */
export async function validatedMfaRequest(
  realm: Realm,
  oauth: OAuthService,
  params?: Record<string, string>,
): Promise<Record<string, string> | null> {
  if (!params?.['client_id']) return null;
  const client = await oauth
    .validateAuthRequest(realm, params as unknown as AuthorizeParams)
    .catch(() => null);
  return client ? params : null;
}

export async function sendMfaFailure(
  realm: Realm,
  res: Response,
  theme: ThemeRenderService,
  oauth: OAuthService,
  params?: Record<string, string>,
): Promise<void> {
  const validated = await validatedMfaRequest(realm, oauth, params);
  if (!validated) return renderMfaFailure(realm, res, theme);
  sendAuthorizationResponse(
    res,
    realm,
    theme,
    authorizationResponse(
      validated['redirect_uri'],
      validated['response_mode'],
      { error: UNMET_AUTHENTICATION_REQUIREMENTS },
      validated['state'],
    ),
  );
}

export function renderMfaFailure(
  realm: Realm,
  res: Response,
  theme: ThemeRenderService,
): void {
  res.status(400);
  theme.render(res, realm, 'login', 'error', {
    pageTitle: serverText('pageTitleRequestError'),
    errorTitle: serverText('errorTitleCannotComplete'),
    errorMessage: serverText('msgStrongerSignInRequired'),
    backUrl: `/realms/${realm.name}/login`,
  });
}

export function verificationRequiredUrl(
  realmName: string,
  fields: Record<string, unknown>,
): string {
  const params = new URLSearchParams({
    required: '1',
    ...pickOAuthParams(fields, loginFormParamKeys()),
  });
  return `/realms/${realmName}/verify-email?${params}`;
}

export function encodeOAuthCookie(fields: Record<string, unknown>): string {
  const oauth = pickOAuthParams(fields, loginFormParamKeys());
  if (!oauth['client_id']) return '';
  const value = Buffer.from(new URLSearchParams(oauth).toString()).toString(
    'base64url',
  );
  return value.length <= OAUTH_COOKIE_MAX_LENGTH ? value : '';
}

export function decodeOAuthCookie(value: unknown): Record<string, string> {
  if (typeof value !== 'string' || value.length > OAUTH_COOKIE_MAX_LENGTH)
    return {};
  const params = new URLSearchParams(
    Buffer.from(value, 'base64url').toString(),
  );
  return pickOAuthParams(Object.fromEntries(params), loginFormParamKeys());
}

/** Keeps the authorization request available after the MFA challenge expires. */
export function rememberMfaRestart(
  realmName: string,
  oauth: Record<string, string>,
  res: Response,
): void {
  const value = encodeOAuthCookie(oauth);
  res.cookie(MFA_RESTART_COOKIE, value, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: `/realms/${realmName}/totp`,
    maxAge: value ? 20 * 60_000 : 0,
  });
}

export function mfaRestartParams(req: Request): Record<string, string> {
  return decodeOAuthCookie(req.cookies?.[MFA_RESTART_COOKIE]);
}
