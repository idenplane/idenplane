/**
 * SCIM attribute mappings (`scim_attribute_mappings`): copy a SCIM User
 * attribute into a user field or a custom attribute when SCIM creates or
 * updates the user, as Okta's and Keycloak's SCIM attribute mappings do.
 *
 * A mapping names
 * - `scimAttribute`: a SCIM attribute path, as in a PATCH `path`:
 *   `title`, `name.middleName`, `phoneNumbers[type eq "mobile"].value`,
 *   `urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department`,
 *   or an attribute of another extension schema the client sends
 *   (`urn:ietf:params:scim:schemas:extension:acme:2.0:User:costCode`);
 * - `idenplaneAttribute`: `firstName`, `lastName`, `email`, `locale`, or
 *   `attributes.<name>` for the realm's custom attribute `<name>`.
 *
 * Only `User` mappings whose direction is `inbound` or `bidirectional` and
 * that are enabled apply. The value is read from the user as SCIM returns it
 * once the request is applied (the attributes Idenplane keeps: see
 * user-patch.ts), and, for another extension schema, from the request.
 * A multi-valued attribute without a filter gives its primary value, else
 * its first; a complex value without a sub-attribute gives its `value`.
 *
 * This module is pure; ScimUsersService loads the mappings and writes.
 */

import { scimBadRequest } from './scim-errors.js';
import {
  CORE_USER_URN,
  ENTERPRISE_USER_URN,
  matchesValueFilter,
  parsePatchPath,
  type ScimPatchPath,
} from './patch-request.js';
import type { NormalizedScimPatchOperation } from './types/scim.types.js';

export const SCIM_MAPPING_RESOURCE_TYPES = ['User'] as const;
export const SCIM_MAPPING_DIRECTIONS = [
  'inbound',
  'outbound',
  'bidirectional',
] as const;
/** Directions that apply when SCIM writes a user. */
export const INBOUND_DIRECTIONS = ['inbound', 'bidirectional'];

/** User fields a mapping may set besides custom attributes. */
export const SCIM_MAPPING_USER_FIELDS = [
  'firstName',
  'lastName',
  'email',
  'locale',
] as const;
export type ScimMappingUserField = (typeof SCIM_MAPPING_USER_FIELDS)[number];

/** `idenplaneAttribute` prefix naming a custom attribute. */
export const CUSTOM_ATTRIBUTE_TARGET_PREFIX = 'attributes.';

/** Longest `scimAttribute` and `idenplaneAttribute`. */
export const MAX_SCIM_MAPPING_PATH_LENGTH = 256;
/** Longest value a mapping copies. */
export const MAX_SCIM_MAPPED_VALUE_LENGTH = 2048;

/** Attributes a mapping cannot read: write-only or set by the server. */
const UNMAPPABLE = new Set(['password', 'id', 'meta', 'groups']);

export type ScimMappingTarget =
  | { kind: 'field'; field: ScimMappingUserField }
  | { kind: 'attribute'; name: string };

/** A stored mapping, parsed. */
export interface ActiveScimMapping {
  id: string;
  scimAttribute: string;
  source: ScimPatchPath;
  target: ScimMappingTarget;
}

/** The target an `idenplaneAttribute` names, or null when it names none. */
export function parseMappingTarget(target: string): ScimMappingTarget | null {
  if ((SCIM_MAPPING_USER_FIELDS as readonly string[]).includes(target)) {
    return { kind: 'field', field: target as ScimMappingUserField };
  }
  if (target.startsWith(CUSTOM_ATTRIBUTE_TARGET_PREFIX)) {
    const name = target.slice(CUSTOM_ATTRIBUTE_TARGET_PREFIX.length);
    if (name.trim() !== '' && name === name.trim()) {
      return { kind: 'attribute', name };
    }
  }
  return null;
}

/** The SCIM attribute path a mapping reads, or why it cannot read it. */
export function parseMappingSource(
  path: string,
): { ok: true; source: ScimPatchPath } | { ok: false; error: string } {
  if (path.length > MAX_SCIM_MAPPING_PATH_LENGTH) {
    return {
      ok: false,
      error: `scimAttribute must be at most ${MAX_SCIM_MAPPING_PATH_LENGTH} characters`,
    };
  }
  let source: ScimPatchPath;
  try {
    source = parsePatchPath(path.trim());
  } catch {
    return {
      ok: false,
      error: `scimAttribute "${path}" is not a SCIM attribute path`,
    };
  }
  if (source.schema !== undefined && !source.schema.startsWith('urn:')) {
    return {
      ok: false,
      error: `scimAttribute "${path}" is not a SCIM attribute path`,
    };
  }
  const core = source.schema === undefined || source.schema === CORE_USER_URN;
  if (core && UNMAPPABLE.has(source.attribute)) {
    return {
      ok: false,
      error: `scimAttribute "${path}" cannot be mapped (write-only or set by the server)`,
    };
  }
  return { ok: true, source };
}

/**
 * Every problem with a mapping's settings (shape only: whether the custom
 * attribute exists is checked against the realm by the caller).
 */
export function scimMappingProblems(input: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const resourceType = input['resourceType'];
  if (resourceType !== 'User') {
    problems.push(
      'resourceType must be User: a SCIM Group has no attributes to map (displayName and members are always applied)',
    );
  }
  const direction = input['direction'] ?? 'inbound';
  if (!(SCIM_MAPPING_DIRECTIONS as readonly unknown[]).includes(direction)) {
    problems.push(
      `direction must be one of ${SCIM_MAPPING_DIRECTIONS.join(', ')}`,
    );
  }
  const enabled = input['enabled'];
  if (enabled !== undefined && typeof enabled !== 'boolean') {
    problems.push('enabled must be a boolean');
  }
  const scimAttribute = input['scimAttribute'];
  if (typeof scimAttribute !== 'string' || scimAttribute.trim() === '') {
    problems.push('scimAttribute is required');
  } else {
    const parsed = parseMappingSource(scimAttribute);
    if (!parsed.ok) problems.push(parsed.error);
  }
  const target = input['idenplaneAttribute'];
  if (typeof target !== 'string' || target.trim() === '') {
    problems.push('idenplaneAttribute is required');
  } else if (target.length > MAX_SCIM_MAPPING_PATH_LENGTH) {
    problems.push(
      `idenplaneAttribute must be at most ${MAX_SCIM_MAPPING_PATH_LENGTH} characters`,
    );
  } else if (!parseMappingTarget(target)) {
    problems.push(
      `idenplaneAttribute must be one of ${SCIM_MAPPING_USER_FIELDS.join(', ')}, or ${CUSTOM_ATTRIBUTE_TARGET_PREFIX}<custom attribute name>`,
    );
  }
  return problems;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The value of `key` in `object`, matching the name case-insensitively. */
function caseInsensitive(
  object: Record<string, unknown>,
  key: string,
): unknown {
  if (Object.hasOwn(object, key)) return object[key];
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(object)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function lowerKeys(
  item: Record<string, unknown>,
): Record<string, string | boolean | null | undefined> {
  const out: Record<string, string | boolean | null | undefined> = {};
  for (const [k, v] of Object.entries(item)) {
    if (typeof v === 'string' || typeof v === 'boolean' || v === null) {
      out[k.toLowerCase()] = v;
    } else if (typeof v === 'number') {
      out[k.toLowerCase()] = String(v);
    }
  }
  return out;
}

function scalar(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value === ''
      ? undefined
      : value.slice(0, MAX_SCIM_MAPPED_VALUE_LENGTH);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return undefined;
}

/**
 * The value at `path` in a SCIM resource, as a string, or undefined when it
 * has none. Attribute names compare case-insensitively (RFC 7643 §2.1).
 */
export function resolveScimPath(
  resource: Record<string, unknown>,
  path: ScimPatchPath,
): string | undefined {
  let container: unknown = resource;
  if (path.schema !== undefined && path.schema !== CORE_USER_URN) {
    container = caseInsensitive(resource, path.schema);
  }
  if (!isPlainObject(container)) return undefined;
  let value = caseInsensitive(container, path.attribute);

  if (Array.isArray(value)) {
    const items = value.filter(
      (v) => isPlainObject(v) || scalar(v) !== undefined,
    );
    if (path.filter) {
      const filter = path.filter;
      value = items.find(
        (v) => isPlainObject(v) && matchesValueFilter(filter, lowerKeys(v)),
      );
    } else {
      value =
        items.find(
          (v) =>
            isPlainObject(v) &&
            (v['primary'] === true ||
              (typeof v['primary'] === 'string' &&
                v['primary'].toLowerCase() === 'true')),
        ) ?? items[0];
    }
  } else if (path.filter) {
    return undefined;
  }

  if (isPlainObject(value)) {
    return scalar(caseInsensitive(value, path.subAttribute ?? 'value'));
  }
  if (path.subAttribute !== undefined) return undefined;
  return scalar(value);
}

/** Extension schemas (other than core and enterprise) the mappings read. */
export function mappedExtensionSchemas(
  mappings: readonly ActiveScimMapping[],
): Set<string> {
  const urns = new Set<string>();
  for (const m of mappings) {
    const schema = m.source.schema;
    if (
      schema !== undefined &&
      schema !== CORE_USER_URN &&
      schema !== ENTERPRISE_USER_URN
    ) {
      urns.add(schema);
    }
  }
  return urns;
}

/**
 * The values a PATCH sets in mapped extension schemas, by lowercased schema
 * URN: an object of attribute → value (null: removed), or null when the
 * whole extension was removed.
 */
export type ExtensionChanges = Map<string, Record<string, unknown> | null>;

/**
 * Takes the operations on mapped extension schemas out of a PATCH: the
 * schema itself (`path: "urn:…:User"`), one of its attributes
 * (`path: "urn:…:User:costCode"`), or its key in a path-less value. Idenplane
 * stores nothing of these schemas, so the rest of the PATCH engine would
 * refuse them; here they only feed the mappings.
 */
export function takeExtensionOperations(
  operations: NormalizedScimPatchOperation[],
  urns: ReadonlySet<string>,
): { operations: NormalizedScimPatchOperation[]; extension: ExtensionChanges } {
  const extension: ExtensionChanges = new Map();
  if (urns.size === 0) return { operations, extension };

  const setWhole = (urn: string, op: string, value: unknown) => {
    if (op === 'remove') {
      extension.set(urn, null);
      return;
    }
    if (!isPlainObject(value)) {
      throw scimBadRequest(
        'invalidValue',
        `The extension ${urn} must be an object`,
      );
    }
    const current = extension.get(urn) ?? {};
    for (const [k, v] of Object.entries(value)) {
      current[k.toLowerCase()] = v;
    }
    extension.set(urn, current);
  };

  const rest: NormalizedScimPatchOperation[] = [];
  for (const operation of operations) {
    const { op, path, value } = operation;
    if (path === undefined) {
      if (!isPlainObject(value)) {
        rest.push(operation);
        continue;
      }
      const remaining: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(value)) {
        if (urns.has(key.toLowerCase())) setWhole(key.toLowerCase(), op, val);
        else remaining[key] = val;
      }
      if (Object.keys(remaining).length > 0) {
        rest.push({ ...operation, value: remaining });
      }
      continue;
    }
    const lower = path.toLowerCase();
    if (urns.has(lower)) {
      setWhole(lower, op, value);
      continue;
    }
    if (!lower.startsWith('urn:')) {
      rest.push(operation);
      continue;
    }
    const parsed = parsePatchPath(path);
    if (parsed.schema === undefined || !urns.has(parsed.schema)) {
      rest.push(operation);
      continue;
    }
    if (parsed.filter) {
      throw scimBadRequest(
        'invalidPath',
        'A filter is not supported in a path of this extension',
      );
    }
    const current = extension.get(parsed.schema) ?? {};
    if (op === 'remove') {
      current[parsed.attribute] = null;
    } else if (parsed.subAttribute !== undefined) {
      const prior = current[parsed.attribute];
      current[parsed.attribute] = {
        ...(isPlainObject(prior) ? prior : {}),
        [parsed.subAttribute]: value,
      };
    } else {
      current[parsed.attribute] = value;
    }
    extension.set(parsed.schema, current);
  }
  return { operations: rest, extension };
}

/**
 * What each mapping gives for this request: a string, `null` (the
 * attribute has no value), or `undefined` (the request says nothing about
 * it: a PATCH that does not touch the extension schema it reads).
 *
 * - `resource`: the user as SCIM returns it after the request;
 * - `body`: a POST or PUT body, for extension schemas;
 * - `extension`: a PATCH's changes to extension schemas.
 */
export function mappedValues(
  mappings: readonly ActiveScimMapping[],
  source: {
    resource: Record<string, unknown>;
    body?: Record<string, unknown>;
    extension?: ExtensionChanges;
  },
): Array<{ mapping: ActiveScimMapping; value: string | null | undefined }> {
  const extensions = mappedExtensionSchemas(mappings);
  return mappings.map((mapping) => {
    const schema = mapping.source.schema;
    if (schema !== undefined && extensions.has(schema)) {
      if (source.body) {
        return {
          mapping,
          value: resolveScimPath(source.body, mapping.source) ?? null,
        };
      }
      if (!source.extension?.has(schema)) return { mapping, value: undefined };
      const changes = source.extension.get(schema);
      if (changes === null || changes === undefined) {
        return { mapping, value: null };
      }
      if (!Object.hasOwn(changes, mapping.source.attribute)) {
        return { mapping, value: undefined };
      }
      return {
        mapping,
        value: resolveScimPath({ [schema]: changes }, mapping.source) ?? null,
      };
    }
    return {
      mapping,
      value: resolveScimPath(source.resource, mapping.source) ?? null,
    };
  });
}
