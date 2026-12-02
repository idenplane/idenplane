import { BadRequestException } from '@nestjs/common';

/** At most this many `key:value` pairs in one `q`. */
export const MAX_ATTRIBUTE_FILTERS = 10;

const isSpace = (c: string) =>
  c === ' ' || c === '\t' || c === '\n' || c === '\r';

/**
 * Parses the admin users list's `q` parameter, Keycloak's syntax: custom
 * attribute filters as space-separated `key:value` pairs, all of which must
 * match (`q=department:sales country:DE`). A value with spaces is quoted:
 * `team:"Platform Ops"`. The value is everything after the first colon, so
 * it may contain colons itself. An empty value (`key:`) is not allowed.
 *
 * A single left-to-right scan (no regular expression), so its cost is
 * linear in the length of `q`.
 */
export function parseAttributeQuery(
  q: string | undefined,
): Array<{ key: string; value: string }> {
  if (!q?.trim()) return [];
  const malformed = () =>
    new BadRequestException(
      'q must be space-separated key:value pairs, e.g. q=department:sales (quote a value with spaces: team:"Platform Ops")',
    );
  const pairs: Array<{ key: string; value: string }> = [];
  const input = q;
  let at = 0;
  for (;;) {
    while (at < input.length && isSpace(input[at])) at++;
    if (at >= input.length) break;

    // The key: up to the first colon, no spaces or quotes.
    const keyStart = at;
    while (
      at < input.length &&
      input[at] !== ':' &&
      input[at] !== '"' &&
      !isSpace(input[at])
    ) {
      at++;
    }
    if (at === keyStart || input[at] !== ':') throw malformed();
    const key = input.slice(keyStart, at);
    at++; // the colon

    let value: string;
    if (input[at] === '"') {
      const close = input.indexOf('"', at + 1);
      if (close < 0) throw malformed();
      value = input.slice(at + 1, close);
      at = close + 1;
      if (at < input.length && !isSpace(input[at])) throw malformed();
    } else {
      const valueStart = at;
      while (at < input.length && !isSpace(input[at])) at++;
      value = input.slice(valueStart, at);
    }
    if (value === '') {
      throw new BadRequestException(`q: attribute '${key}' has no value`);
    }
    pairs.push({ key, value });
    if (pairs.length > MAX_ATTRIBUTE_FILTERS) {
      throw new BadRequestException(
        `q: at most ${MAX_ATTRIBUTE_FILTERS} attribute filters`,
      );
    }
  }
  return pairs;
}
