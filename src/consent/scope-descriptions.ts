import { serverText } from '../theme/server-messages.js';

/**
 * What a consent screen says a scope lets the application do (the code
 * flow's consent page and the device confirmation page). A scope without an
 * entry is shown by its name.
 */
export const SCOPE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  openid: serverText('scopeOpenid'),
  profile: serverText('scopeProfile'),
  email: serverText('scopeEmail'),
  roles: serverText('scopeRoles'),
};

/** The descriptions of `scopes`, in order, for a consent screen. */
export function describeScopes(
  scopes: readonly string[],
  extra: Readonly<Record<string, string>> = {},
): string[] {
  return scopes.map(
    (scope) => extra[scope] ?? SCOPE_DESCRIPTIONS[scope] ?? scope,
  );
}
