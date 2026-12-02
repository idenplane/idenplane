/**
 * What a SAML service provider gets in the assertion's AttributeStatement
 * besides the NameID (the provider's `attributeStatements` setting):
 *
 * ```json
 * {
 *   "includeDefaults": true,
 *   "roles": { "name": "Role", "clientId": "my-app" },
 *   "groups": { "name": "groups", "fullPath": false },
 *   "attributes": [
 *     { "name": "department", "source": "user-attribute", "value": "department" },
 *     { "name": "tenant", "source": "static", "value": "acme" }
 *   ]
 * }
 * ```
 *
 * - `includeDefaults` (default true): the five attributes every provider
 *   has always had: `email`, `firstName`, `lastName`, `username`, `uid`.
 * - `roles`: one attribute named `name` with a value per realm role of the
 *   user (direct, through groups and composites, as in tokens), and per
 *   role of the client `clientId` when one is named. Left out when the
 *   user has none.
 * - `groups`: one attribute named `name` with a value per group the user is
 *   a member of: its name, or its path (`/parent/child`) with `fullPath`.
 * - `attributes`: a fixed value (`static`), or the value of a user field
 *   (`email`, `firstName`, `lastName`, `username`, `id`) or of a custom
 *   attribute of the realm (`user-attribute`; left out when the user has
 *   none).
 *
 * Every attribute may set `nameFormat` (`basic`, the default, `uri` or
 * `unspecified`). `{}` (every provider created before 0.22.0) gives the five
 * defaults only, as before.
 */

export const NAME_FORMATS = {
  basic: 'urn:oasis:names:tc:SAML:2.0:attrname-format:basic',
  uri: 'urn:oasis:names:tc:SAML:2.0:attrname-format:uri',
  unspecified: 'urn:oasis:names:tc:SAML:2.0:attrname-format:unspecified',
} as const;
export type NameFormat = keyof typeof NAME_FORMATS;

export const ATTRIBUTE_SOURCES = ['static', 'user-attribute'] as const;
export type AttributeSource = (typeof ATTRIBUTE_SOURCES)[number];

/** User fields a `user-attribute` attribute may name besides custom attributes. */
export const USER_FIELDS = [
  'email',
  'firstName',
  'lastName',
  'username',
  'id',
] as const;
export type UserField = (typeof USER_FIELDS)[number];

/** The names of the five attributes sent by default. */
export const DEFAULT_ATTRIBUTE_NAMES = [
  'email',
  'firstName',
  'lastName',
  'username',
  'uid',
] as const;

export const MAX_ATTRIBUTES = 50;
const MAX_NAME_LENGTH = 1024;
const MAX_VALUE_LENGTH = 1024;
const MAX_CLIENT_ID_LENGTH = 255;

export interface ListAttribute {
  name: string;
  nameFormat: NameFormat;
}

export interface SamlAttributeStatements {
  includeDefaults: boolean;
  roles: (ListAttribute & { clientId: string | null }) | null;
  groups: (ListAttribute & { fullPath: boolean }) | null;
  attributes: (ListAttribute & { source: AttributeSource; value: string })[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function isUserField(name: string): name is UserField {
  return (USER_FIELDS as readonly string[]).includes(name);
}

/**
 * Checks a provider's `attributeStatements` and returns it normalized, or
 * every problem. Whether a custom attribute exists is the caller's check.
 */
export function checkAttributeStatements(
  value: unknown,
):
  | { ok: true; config: SamlAttributeStatements }
  | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const config: SamlAttributeStatements = {
    includeDefaults: true,
    roles: null,
    groups: null,
    attributes: [],
  };
  if (value === undefined || value === null) return { ok: true, config };
  if (!isRecord(value)) {
    return { ok: false, errors: ['attributeStatements must be an object'] };
  }
  const known = ['includeDefaults', 'roles', 'groups', 'attributes'];
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) {
      errors.push(`attributeStatements.${key} is not a known setting`);
    }
  }

  if (value['includeDefaults'] !== undefined) {
    if (typeof value['includeDefaults'] !== 'boolean') {
      errors.push('attributeStatements.includeDefaults must be a boolean');
    } else {
      config.includeDefaults = value['includeDefaults'];
    }
  }

  const base = (
    item: Record<string, unknown>,
    path: string,
    keys: string[],
  ): ListAttribute | null => {
    for (const key of Object.keys(item)) {
      if (!['name', 'nameFormat', ...keys].includes(key)) {
        errors.push(`${path}.${key} is not a known setting`);
      }
    }
    const name = item['name'];
    if (typeof name !== 'string' || !name.trim()) {
      errors.push(`${path}.name is required`);
      return null;
    }
    if (name.length > MAX_NAME_LENGTH) {
      errors.push(`${path}.name must be at most ${MAX_NAME_LENGTH} characters`);
    }
    const format = item['nameFormat'] ?? 'basic';
    if (typeof format !== 'string' || !(format in NAME_FORMATS)) {
      errors.push(
        `${path}.nameFormat must be one of ${Object.keys(NAME_FORMATS).join(', ')}`,
      );
      return null;
    }
    return { name: name.trim(), nameFormat: format as NameFormat };
  };

  const roles = value['roles'];
  if (roles !== undefined && roles !== null) {
    if (!isRecord(roles)) {
      errors.push('attributeStatements.roles must be an object');
    } else {
      const b = base(roles, 'attributeStatements.roles', ['clientId']);
      const clientId = roles['clientId'];
      if (
        clientId !== undefined &&
        clientId !== null &&
        (typeof clientId !== 'string' || clientId.length > MAX_CLIENT_ID_LENGTH)
      ) {
        errors.push(
          `attributeStatements.roles.clientId must be a string of at most ${MAX_CLIENT_ID_LENGTH} characters`,
        );
      } else if (b) {
        config.roles = {
          ...b,
          clientId:
            typeof clientId === 'string' && clientId.trim()
              ? clientId.trim()
              : null,
        };
      }
    }
  }

  const groups = value['groups'];
  if (groups !== undefined && groups !== null) {
    if (!isRecord(groups)) {
      errors.push('attributeStatements.groups must be an object');
    } else {
      const b = base(groups, 'attributeStatements.groups', ['fullPath']);
      const fullPath = groups['fullPath'] ?? false;
      if (typeof fullPath !== 'boolean') {
        errors.push('attributeStatements.groups.fullPath must be a boolean');
      } else if (b) {
        config.groups = { ...b, fullPath };
      }
    }
  }

  const attributes = value['attributes'];
  if (attributes !== undefined && attributes !== null) {
    if (!Array.isArray(attributes)) {
      errors.push('attributeStatements.attributes must be an array');
    } else if (attributes.length > MAX_ATTRIBUTES) {
      errors.push(
        `attributeStatements.attributes can have at most ${MAX_ATTRIBUTES} entries`,
      );
    } else {
      attributes.forEach((item: unknown, i) => {
        const path = `attributeStatements.attributes[${i}]`;
        if (!isRecord(item)) {
          errors.push(`${path} must be an object`);
          return;
        }
        const b = base(item, path, ['source', 'value']);
        const source = item['source'];
        if (!(ATTRIBUTE_SOURCES as readonly unknown[]).includes(source)) {
          errors.push(
            `${path}.source must be one of ${ATTRIBUTE_SOURCES.join(', ')}`,
          );
          return;
        }
        const v = item['value'];
        if (typeof v !== 'string' || !v.trim()) {
          errors.push(`${path}.value is required`);
          return;
        }
        if (v.length > MAX_VALUE_LENGTH) {
          errors.push(
            `${path}.value must be at most ${MAX_VALUE_LENGTH} characters`,
          );
          return;
        }
        if (b) {
          config.attributes.push({
            ...b,
            source: source as AttributeSource,
            value: source === 'static' ? v : v.trim(),
          });
        }
      });
    }
  }

  // One Attribute element per name: a second one would be ambiguous.
  const names = [
    ...(config.includeDefaults ? DEFAULT_ATTRIBUTE_NAMES : []),
    ...(config.roles ? [config.roles.name] : []),
    ...(config.groups ? [config.groups.name] : []),
    ...config.attributes.map((a) => a.name),
  ];
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) {
      errors.push(`attribute name '${name}' is used more than once`);
    }
    seen.add(name);
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, config };
}

/**
 * A stored setting as the IdP reads it. A value that no longer passes the
 * check (edited in the database) gives the defaults only.
 */
export function readAttributeStatements(
  value: unknown,
): SamlAttributeStatements {
  const checked = checkAttributeStatements(value);
  return checked.ok
    ? checked.config
    : { includeDefaults: true, roles: null, groups: null, attributes: [] };
}

/** The custom attribute names a setting reads. */
export function customAttributeNames(
  config: SamlAttributeStatements,
): string[] {
  return config.attributes
    .filter((a) => a.source === 'user-attribute' && !isUserField(a.value))
    .map((a) => a.value);
}
