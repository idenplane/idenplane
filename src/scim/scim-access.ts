import { ScimException } from './scim-errors.js';
import { SCIM_SCHEMAS } from './types/scim.types.js';
import type { ScimGroup, ScimRealmRef, ScimUser } from './types/scim.types.js';

export const SCIM_SCOPES = [
  'users:read',
  'users:write',
  'groups:read',
  'groups:write',
] as const;

export type ScimScope = (typeof SCIM_SCOPES)[number];

// Before 1.7 a token created without a scope choice stored these two values,
// and nothing was enforced. They keep the full access of their resource, so
// an upgrade does not stop provisioning for tokens the admin never restricted.
const LEGACY_SCOPES: Record<string, readonly ScimScope[]> = {
  'urn:scim:schemas:core:1.0:Users': ['users:read', 'users:write'],
  'urn:scim:schemas:core:1.0:Groups': ['groups:read', 'groups:write'],
};

/** The permissions a stored scope list grants. Unknown values grant nothing. */
export function effectiveScimScopes(stored: unknown): string[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((scope: unknown): readonly string[] =>
    typeof scope !== 'string'
      ? []
      : Object.hasOwn(LEGACY_SCOPES, scope)
        ? LEGACY_SCOPES[scope]
        : [scope],
  );
}
export type ScimAction = ScimScope | 'createUser';

export function requiredScope(action: ScimAction): ScimScope {
  return action === 'createUser' ? 'users:write' : action;
}

/** Shared by the resource endpoints and each operation inside /Bulk. */
export function requireScimAccess(realm: ScimRealmRef, action: ScimAction) {
  const scope = requiredScope(action);
  if (!realm.scopes.includes(scope)) {
    throw new ScimException(403, undefined, `SCIM token requires ${scope}`);
  }
  if (action === 'createUser' && !realm.scimUserAutocreate) {
    throw new ScimException(403, undefined, 'SCIM user creation is disabled');
  }
  if (scope.startsWith('groups:') && !realm.scimGroupSyncEnabled) {
    throw new ScimException(403, undefined, 'SCIM group sync is disabled');
  }
}

export function canReadGroups(realm: ScimRealmRef): boolean {
  return realm.scimGroupSyncEnabled && realm.scopes.includes('groups:read');
}

export type ScimWriteResult = Pick<
  ScimUser | ScimGroup,
  'schemas' | 'id' | 'meta'
>;

/** A write-only token must not be able to read a profile with a PATCH. */
export function scimWriteResult(
  realm: ScimRealmRef,
  resource: ScimUser | ScimGroup,
): ScimWriteResult {
  const { schemas, id, meta } = resource;
  // The serializers always emit the core schema first, even for projections.
  if (schemas[0] === SCIM_SCHEMAS.USER && realm.scopes.includes('users:read')) {
    return resource;
  }
  if (schemas[0] === SCIM_SCHEMAS.GROUP && canReadGroups(realm)) {
    return resource;
  }
  return { schemas: schemas.slice(0, 1), id, meta };
}
