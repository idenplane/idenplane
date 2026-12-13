import type { Request, Response } from 'express';
import { loginFormParamKeys } from '../authn-core/acr-enforcement.js';
import { pickOAuthParams } from '../authn-core/oauth-params.js';

const OAUTH_COOKIE_MAX_LENGTH = 3800;
const MFA_RESTART_COOKIE = 'IDENPLANE_MFA_RESTART';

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
