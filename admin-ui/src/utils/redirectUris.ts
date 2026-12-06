/**
 * Client-side mirror of the server's redirect URI rules
 * (src/common/redirect-uri.utils.ts, `redirectUriListProblem`).
 *
 * Since 0.11.0 a redirect URI must match a registered one exactly
 * (RFC 9700). A trailing `/*` wildcard is only honoured for a client with
 * the insecure, legacy `allowInsecureWildcardRedirectUris` opt-in, and a
 * fragment (`#`) is never allowed. The server enforces this too; the form
 * checks it first so the administrator sees why before saving.
 */

/** Splits a one-per-line textarea value into URIs. */
export function splitLines(value: string): string[] {
  return value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** True when an entry is a `/*` wildcard. */
export function isWildcardUri(uri: string): boolean {
  return uri.endsWith('/*');
}

/** Why a redirect URI is refused; the message is the `clients` key `redirectUris.<reason>`. */
export type RedirectUriProblemReason = 'fragment' | 'wildcardChar' | 'wildcard';

export interface RedirectUriProblem {
  uri: string;
  reason: RedirectUriProblemReason;
}

/** The problems with a list of redirect URIs, one per bad entry. */
export function redirectUriProblems(uris: string[], allowWildcard: boolean): RedirectUriProblem[] {
  const problems: RedirectUriProblem[] = [];
  for (const uri of uris) {
    if (uri.includes('#')) {
      problems.push({ uri, reason: 'fragment' });
      continue;
    }
    if (!uri.includes('*')) continue;
    const trailingOnly = isWildcardUri(uri) && uri.indexOf('*') === uri.length - 1;
    if (!trailingOnly) {
      problems.push({ uri, reason: 'wildcardChar' });
    } else if (!allowWildcard) {
      problems.push({ uri, reason: 'wildcard' });
    }
  }
  return problems;
}
