import { dump } from 'js-yaml';

/** First lines of docs/docs/api/openapi.yaml. */
export const OPENAPI_YAML_HEADER = [
  '# Generated from the application by `npm run openapi:generate`: do not edit',
  '# by hand. CI fails when this file differs from what the code generates.',
  '',
].join('\n');

const TOP_LEVEL_ORDER = [
  'openapi',
  'info',
  'servers',
  'tags',
  'security',
  'paths',
  'components',
];

/**
 * The document as YAML: the top-level sections in the usual order, and below
 * them keys in the order the application builds them (the
 * order of modules and routes, which does not vary between runs), no anchors
 * or aliases, and no line folding, so a change in one description changes
 * only its own lines.
 */
export function openApiYaml(document: object): string {
  // The description first, then the paths, then the schemas they refer to.
  const ordered: Record<string, unknown> = {};
  for (const key of TOP_LEVEL_ORDER) {
    if (key in document)
      ordered[key] = (document as Record<string, unknown>)[key];
  }
  Object.assign(ordered, document);
  return (
    OPENAPI_YAML_HEADER +
    dump(ordered, {
      noRefs: true,
      lineWidth: -1,
      skipInvalid: true,
      sortKeys: false,
    })
  );
}

/** The first line (1-based) where two texts differ, or 0 when they are equal. */
export function firstDifferentLine(a: string, b: string): number {
  if (a === b) return 0;
  const left = a.split('\n');
  const right = b.split('\n');
  const n = Math.max(left.length, right.length);
  for (let i = 0; i < n; i++) {
    if (left[i] !== right[i]) return i + 1;
  }
  return n;
}
