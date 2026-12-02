import type { AuthorizationParams } from './types.js';

/**
 * Parameters the SDK sets itself on the authorization request. `extraParams`
 * may never set them: they carry the PKCE, CSRF and client binding of the
 * login (`scope` has its own option).
 */
export const PROTECTED_AUTHORIZATION_PARAMS: readonly string[] = [
  'client_id',
  'redirect_uri',
  'response_type',
  'state',
  'nonce',
  'code_challenge',
  'code_challenge_method',
  'scope',
];

function joinList(value: string | string[] | undefined): string | undefined {
  if (value === undefined) return undefined;
  const items = (Array.isArray(value) ? value : [value]).map((v) => v.trim()).filter((v) => v.length > 0);
  return items.length > 0 ? items.join(' ') : undefined;
}

/**
 * Throw if `extraParams` tries to set a parameter the SDK controls. Called
 * before anything is stored or the browser navigates.
 */
export function assertNoProtectedParams(extraParams: Record<string, string | undefined> | undefined): void {
  if (!extraParams) return;
  for (const key of Object.keys(extraParams)) {
    if (PROTECTED_AUTHORIZATION_PARAMS.includes(key)) {
      throw new Error(
        `Idenplane: extraParams cannot set "${key}"; the SDK sets it itself` +
          (key === 'scope' ? ' (use the scope option instead)' : '') +
          '.',
      );
    }
  }
}

/**
 * The browser's preferred languages (`navigator.languages`, else
 * `navigator.language`), or undefined outside a browser.
 */
export function browserLocales(): string[] | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const list = navigator.languages?.length ? [...navigator.languages] : navigator.language ? [navigator.language] : [];
  return list.length > 0 ? list : undefined;
}

/**
 * Add the optional authorization request parameters to `params`:
 * `extraParams` first, then the named options, which win over an
 * `extraParams` entry of the same name. Protected parameters are refused.
 */
export function applyAuthorizationParams(params: URLSearchParams, options: AuthorizationParams): void {
  assertNoProtectedParams(options.extraParams);
  for (const [key, value] of Object.entries(options.extraParams ?? {})) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  const named: Array<[string, string | undefined]> = [
    ['ui_locales', joinList(options.uiLocales)],
    ['login_hint', options.loginHint],
    ['prompt', options.prompt],
    ['acr_values', joinList(options.acrValues)],
    ['kc_idp_hint', options.idpHint],
  ];
  for (const [key, value] of named) {
    if (value !== undefined && value !== '') params.set(key, value);
  }
}
