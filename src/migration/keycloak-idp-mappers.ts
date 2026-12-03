import type { KeycloakIdentityProviderMapper } from './keycloak-types.js';
import { linearRegexProblem } from '../common/linear-regex.js';
import type {
  IdpMapperFields,
  IdpMapperSyncMode,
} from '../identity-providers/idp-mappers.js';

/**
 * Keycloak identity provider mappers as Idenplane ones (see
 * identity-providers/idp-mappers.ts), with a note for each one that is not
 * carried over.
 *
 * | Keycloak                                     | Idenplane                     |
 * | -------------------------------------------- | ----------------------------- |
 * | `oidc-role-idp-mapper` (Claim to Role)       | `role` (claim, value)         |
 * | `saml-role-idp-mapper` (Attribute to Role)   | `role` (attribute Name, value)|
 * | `oidc-hardcoded-role-idp-mapper`             | `role` without a claim        |
 * | `oidc-hardcoded-group-idp-mapper`            | `group` without a claim       |
 * | `oidc-advanced-role-idp-mapper`, `saml-advanced-role-idp-mapper`, `oidc-advanced-group-idp-mapper`, `saml-advanced-group-idp-mapper` | `role` / `group`, with one claim; "regex claim values" as `claimValueRegex` |
 * | `keycloak-oidc-role-to-role-idp-mapper`      | `role` on `realm_access.roles` (realm roles) |
 * | `oidc-user-attribute-idp-mapper`, `saml-user-attribute-idp-mapper` | `attribute` (firstName, lastName or a custom attribute) |
 *
 * The sync mode is the mapper's, or the provider's for `INHERIT`; Keycloak's
 * `LEGACY` and `IMPORT` are IMPORT (applied at the first sign-in only).
 */
export function keycloakIdpMappers(
  mappers: KeycloakIdentityProviderMapper[],
  options: {
    /** The provider's own `syncMode` (its `config.syncMode`). */
    providerSyncMode?: string;
    /** The provider is SAML: its email and name mappers are in samlConfig. */
    saml: boolean;
    /** The clientIds of the export's clients, to read `client.role`. */
    clientIds: ReadonlySet<string>;
  },
): { mappers: IdpMapperFields[]; notes: string[] } {
  const out: IdpMapperFields[] = [];
  const notes: string[] = [];
  const syncModeOf = (mode: string | undefined): IdpMapperSyncMode => {
    const m = !mode || mode === 'INHERIT' ? options.providerSyncMode : mode;
    return m === 'FORCE' ? 'FORCE' : 'IMPORT';
  };

  for (const mapper of mappers) {
    const c = mapper.config ?? {};
    const name = mapper.name ?? mapper.identityProviderMapper;
    const note = (why: string): void => {
      notes.push(`its mapper '${name}' was not imported: ${why}`);
    };
    const syncMode = syncModeOf(c['syncMode']);
    const role = (
      claim: string | null,
      claimValue: string | null,
      claimValueRegex = false,
    ) => {
      if (!c['role']) {
        note('it names no role.');
        return;
      }
      const ref = parseRole(c['role'], options.clientIds);
      out.push({
        name,
        mapperType: 'role',
        syncMode,
        claim,
        claimValue,
        ...(claimValueRegex ? { claimValueRegex } : {}),
        target: ref.role,
        targetClientId: ref.clientId,
      });
    };
    const group = (
      claim: string | null,
      claimValue: string | null,
      claimValueRegex = false,
    ) => {
      const target = groupName(c['group']);
      if (!target) {
        note('it names no group.');
        return;
      }
      out.push({
        name,
        mapperType: 'group',
        syncMode,
        claim,
        claimValue,
        ...(claimValueRegex ? { claimValueRegex } : {}),
        target,
      });
    };
    /** The single key/value of an advanced mapper, or null with a note. */
    const single = (listKey: string, regexKey: string) => {
      const regex = c[regexKey] === 'true';
      let list: unknown;
      try {
        list = JSON.parse(c[listKey] ?? '[]');
      } catch {
        list = null;
      }
      const entries = Array.isArray(list) ? (list as unknown[]) : [];
      const first = entries[0] as
        { key?: unknown; value?: unknown } | undefined;
      if (
        entries.length !== 1 ||
        typeof first?.key !== 'string' ||
        !first.key
      ) {
        note(
          'it requires several claims at once (or none); Idenplane mappers read one. Add one mapper per claim in the admin console if that fits.',
        );
        return null;
      }
      const value =
        typeof first.value === 'string' && first.value ? first.value : null;
      if (regex && value !== null) {
        // Keycloak matches the whole value (Pattern.matches), as Idenplane
        // does; a pattern using syntax Idenplane's linear-time engine does
        // not have (lookarounds, backreferences) is not carried over.
        const problem = linearRegexProblem(value);
        if (problem) {
          note(`its regular expression is not accepted: ${problem}.`);
          return null;
        }
      }
      return { claim: first.key, value, regex: regex && value !== null };
    };
    /** A SAML mapper's attribute Name; FriendlyName alone is not matched. */
    const samlAttribute = (): string | null => {
      if (c['attribute.name']) return c['attribute.name'];
      note(
        c['attribute.friendly.name']
          ? `it reads the attribute by FriendlyName ('${c['attribute.friendly.name']}'), and Idenplane matches attributes by Name.`
          : 'it names no attribute.',
      );
      return null;
    };
    const attribute = (claim: string | null) => {
      const target = c['user.attribute'];
      if (!claim || !target) {
        note('it names no claim or no user attribute.');
        return;
      }
      if (target === 'email' || target === 'username') {
        note(
          `Idenplane mappers do not change the ${target} (it comes from the provider's ${target === 'email' ? 'email claim' : 'username setting'}).`,
        );
        return;
      }
      out.push({
        name,
        mapperType: 'attribute',
        syncMode,
        claim,
        target,
      });
    };

    switch (mapper.identityProviderMapper) {
      case 'oidc-role-idp-mapper':
        if (!c['claim']) {
          note('it names no claim.');
          break;
        }
        role(c['claim'], c['claim.value'] || null);
        break;
      case 'saml-role-idp-mapper': {
        const a = samlAttribute();
        if (a) role(a, c['attribute.value'] || null);
        break;
      }
      case 'oidc-hardcoded-role-idp-mapper':
        role(null, null);
        break;
      case 'oidc-hardcoded-group-idp-mapper':
        group(null, null);
        break;
      case 'oidc-advanced-role-idp-mapper': {
        const s = single('claims', 'are.claim.values.regex');
        if (s) role(s.claim, s.value, s.regex);
        break;
      }
      case 'saml-advanced-role-idp-mapper': {
        const s = single('attributes', 'are.attribute.values.regex');
        if (s) role(s.claim, s.value, s.regex);
        break;
      }
      case 'oidc-advanced-group-idp-mapper': {
        const s = single('claims', 'are.claim.values.regex');
        if (s) group(s.claim, s.value, s.regex);
        break;
      }
      case 'saml-advanced-group-idp-mapper': {
        const s = single('attributes', 'are.attribute.values.regex');
        if (s) group(s.claim, s.value, s.regex);
        break;
      }
      case 'keycloak-oidc-role-to-role-idp-mapper': {
        const external = c['external.role'];
        if (!external || external.includes('.')) {
          note(
            'it maps a client role of the other Keycloak; only its realm roles (realm_access.roles) can be mapped.',
          );
          break;
        }
        role('realm_access.roles', external);
        break;
      }
      case 'oidc-user-attribute-idp-mapper':
        attribute(c['claim'] || null);
        break;
      case 'saml-user-attribute-idp-mapper': {
        // email, firstName and lastName of a SAML provider are its
        // samlConfig attribute names (see keycloakSamlConfig).
        if (
          options.saml &&
          ['email', 'firstName', 'lastName'].includes(c['user.attribute'] ?? '')
        ) {
          break;
        }
        const a = samlAttribute();
        if (a) attribute(a);
        break;
      }
      default:
        note(
          `Idenplane has no mapper of type '${mapper.identityProviderMapper}'.`,
        );
    }
  }
  return { mappers: out, notes };
}

/**
 * A Keycloak role reference: `role` (a realm role) or `client.role`, read as
 * Keycloak does (every dot is tried, left to right, as the end of a
 * clientId of the realm).
 */
export function parseRole(
  value: string,
  clientIds: ReadonlySet<string>,
): { role: string; clientId: string | null } {
  let dot = value.indexOf('.');
  while (dot > 0) {
    const clientId = value.slice(0, dot);
    if (clientIds.has(clientId)) {
      return { role: value.slice(dot + 1), clientId };
    }
    dot = value.indexOf('.', dot + 1);
  }
  return { role: value, clientId: null };
}

/** A Keycloak group path (`/parent/child`) as the group's name. */
function groupName(path: string | undefined): string | null {
  if (!path) return null;
  const parts = path.split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : null;
}
