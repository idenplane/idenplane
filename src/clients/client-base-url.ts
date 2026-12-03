/** The longest home URL a client may have. */
export const MAX_CLIENT_BASE_URL_LENGTH = 2048;

/**
 * Whether `value` may be a client's home URL (`baseUrl`): an absolute http
 * or https URL without credentials. The account console links to it, so
 * anything else (`javascript:`, `data:`, a relative path) is refused.
 */
export function isClientBaseUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_CLIENT_BASE_URL_LENGTH) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    !url.username &&
    !url.password &&
    !!url.hostname
  );
}
