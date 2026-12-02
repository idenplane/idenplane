import { BadRequestException } from '@nestjs/common';

/** At most this many `key:value` pairs in one `q`. */
export const MAX_ATTRIBUTE_FILTERS = 10;

/**
 * Parses the admin users list's `q` parameter, Keycloak's syntax: custom
 * attribute filters as space-separated `key:value` pairs, all of which must
 * match (`q=department:sales country:DE`). A value with spaces is quoted:
 * `team:"Platform Ops"`. The value is everything after the first colon, so
 * it may contain colons itself. An empty value (`key:`) is not allowed.
 */
export function parseAttributeQuery(
  q: string | undefined,
): Array<{ key: string; value: string }> {
  if (!q?.trim()) return [];
  const pairs: Array<{ key: string; value: string }> = [];
  // An unquoted value cannot start with a quote: `a:"b` is an unclosed one.
  const token = /\s*([^\s:"]+):(?:"([^"]*)"|([^\s"]\S*))\s*/y;
  let at = 0;
  const input = q.trim();
  while (at < input.length) {
    token.lastIndex = at;
    const m = token.exec(input);
    if (!m) {
      throw new BadRequestException(
        'q must be space-separated key:value pairs, e.g. q=department:sales (quote a value with spaces: team:"Platform Ops")',
      );
    }
    const value = m[2] ?? m[3] ?? '';
    if (value === '') {
      throw new BadRequestException(`q: attribute '${m[1]}' has no value`);
    }
    pairs.push({ key: m[1], value });
    at = token.lastIndex;
  }
  if (pairs.length > MAX_ATTRIBUTE_FILTERS) {
    throw new BadRequestException(
      `q: at most ${MAX_ATTRIBUTE_FILTERS} attribute filters`,
    );
  }
  return pairs;
}
