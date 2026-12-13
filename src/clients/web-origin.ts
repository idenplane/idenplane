/** A bare origin, with the trailing slash removed and the host canonicalized. */
export function normalizeWebOrigin(value: unknown): string | null {
  if (value === '+') return value;
  if (
    typeof value !== 'string' ||
    !/^[a-z][a-z0-9+.-]*:\/\/(?:[^\s/\\?#@:[\]]+|\[[a-f0-9:.]+\])(?::[0-9]+)?\/?$/i.test(
      value,
    )
  ) {
    return null;
  }
  const url = URL.parse(value);
  if (!url?.hostname) return null;
  return `${url.protocol}//${url.host}`;
}
