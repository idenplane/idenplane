/** Only a same-origin path within the console may be used after sign-in. */
export function consoleReturnPath(value: unknown): string {
  if (typeof value !== 'string' || !/^\/console(?:[/?#]|$)/.test(value)) return '/console';
  const path = value.split(/[?#]/, 1)[0];
  if (
    path.includes('//') ||
    path.includes('\\') ||
    Array.from(path).some((character) => character.charCodeAt(0) <= 0x20)
  ) return '/console';
  const origin = 'https://console.invalid';
  const url = new URL(value, origin);
  if (
    url.origin !== origin ||
    (url.pathname !== '/console' && !url.pathname.startsWith('/console/')) ||
    /^\/console\/login(?:\/|$)/.test(url.pathname)
  ) {
    return '/console';
  }
  return url.pathname + url.search + url.hash;
}

export function loginPath(returnTo: string): string {
  return `/console/login?${new URLSearchParams({ returnTo: consoleReturnPath(returnTo) })}`;
}
