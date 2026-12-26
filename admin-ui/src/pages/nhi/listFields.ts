/** Split a comma/newline separated string into a trimmed, de-empted list. */
export function toList(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}
