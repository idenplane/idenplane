import type {
  Auth0Connection,
  Auth0Organization,
  Auth0OrganizationMember,
} from './auth0-types.js';

export type OrganizationRole = 'owner' | 'admin' | 'member';

/** An Auth0 organization in Idenplane's terms. */
export interface Auth0OrganizationPlan {
  slug: string;
  name: string;
  displayName?: string;
  logoUrl?: string;
  primaryColor?: string;
  /** Auth0's `assign_membership_on_login` on an SSO connection. */
  autoAssignMembers: boolean;
  /** SSO connections, through the identity provider imported for each. */
  ssoConnections: Array<{ alias: string; type: 'oidc' | 'saml' }>;
  members: Array<{ userId: string; role: OrganizationRole }>;
  /** What was not carried over, for the migration report. */
  notes: string[];
}

/** Idenplane's organization slug rule (CreateOrganizationDto). */
const SLUG = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const MAX_NAME = 128;
const MAX_URL = 2048;

/**
 * The slug of an Auth0 organization `name` (lower case letters, digits,
 * `-` and `_`): `_` becomes `-`. Null when that is not a valid slug.
 */
export function auth0OrganizationSlug(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const slug = name.trim().toLowerCase().replaceAll('_', '-');
  return slug.length >= 2 && slug.length <= 64 && SLUG.test(slug) ? slug : null;
}

function httpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > MAX_URL) {
    return undefined;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

/** The organization role of an Auth0 member: the highest named one. */
function memberRole(
  member: Auth0OrganizationMember,
  unmapped: Set<string>,
): OrganizationRole {
  let role: OrganizationRole = 'member';
  for (const r of member.roles ?? []) {
    const name = typeof r === 'string' ? r : r?.name;
    if (typeof name !== 'string' || !name) continue;
    const lower = name.trim().toLowerCase();
    if (lower === 'owner') role = 'owner';
    else if (lower === 'admin') role = role === 'owner' ? role : 'admin';
    else if (lower !== 'member') unmapped.add(name);
  }
  return role;
}

/**
 * Plans the import of one Auth0 organization.
 *
 * - `name` becomes the slug (and the name), `display_name` the display
 *   name, `branding.logo_url` and `branding.colors.primary` the branding.
 * - Members become members, as `owner` or `admin` when they have an
 *   organization role of that name, else `member`; members whose user is
 *   not in the export are counted in a note.
 * - An enabled connection that was imported as an identity provider
 *   becomes an SSO connection through it (SAML for `samlp`, else OIDC).
 *   Database connections need nothing (members sign in with their
 *   password); passwordless and other connections are named in a note.
 * - `assign_membership_on_login` on an SSO connection turns on
 *   auto-assignment of members.
 *
 * Auth0 metadata, the page background colour and other organization roles
 * have no place here and are named in the notes. Null when the name is not
 * usable as a slug.
 */
export function planAuth0Organization(
  org: Auth0Organization,
  context: {
    connections: Auth0Connection[];
    /** Aliases of the realm's identity providers (after the import). */
    identityProviders: ReadonlySet<string>;
    /** Auth0 user_id → the Idenplane user (id, or the username in a dry run). */
    users: ReadonlyMap<string, string>;
  },
): Auth0OrganizationPlan | { skip: string } {
  const slug = auth0OrganizationSlug(org.name);
  if (!slug) {
    return {
      skip: `its name '${String(org.name)}' cannot be an organization slug (2 to 64 lower-case letters, digits and hyphens)`,
    };
  }
  const notes: string[] = [];
  const name = org.name.trim().slice(0, MAX_NAME);
  const displayName =
    typeof org.display_name === 'string' && org.display_name.trim()
      ? org.display_name.trim().slice(0, MAX_NAME)
      : undefined;

  const branding = org.branding ?? {};
  const logoUrl = httpUrl(branding.logo_url);
  if (branding.logo_url && !logoUrl) {
    notes.push('its logo URL is not an http(s) URL and was not imported');
  }
  const colors = branding.colors ?? {};
  const primary = colors['primary'];
  const primaryColor =
    typeof primary === 'string' && HEX_COLOR.test(primary)
      ? primary
      : undefined;
  if (primary && !primaryColor) {
    notes.push(`its primary colour '${String(primary)}' is not a hex colour`);
  }
  const otherColors = Object.keys(colors).filter((k) => k !== 'primary');
  if (otherColors.length) {
    notes.push(
      `branding colours other than the primary one (${otherColors.join(', ')}) have no organization setting here; use a realm theme`,
    );
  }
  const metadataKeys = Object.keys(org.metadata ?? {});
  if (metadataKeys.length) {
    notes.push(
      `its metadata (${metadataKeys.join(', ')}) was not imported: organizations have no metadata here`,
    );
  }

  const byId = new Map(
    context.connections.filter((c) => c.id).map((c) => [c.id!, c]),
  );
  const byName = new Map(context.connections.map((c) => [c.name, c]));
  const ssoConnections: Auth0OrganizationPlan['ssoConnections'] = [];
  const assign = new Set<boolean>();
  for (const enabled of org.enabled_connections ?? []) {
    const known =
      (enabled.connection_id ? byId.get(enabled.connection_id) : undefined) ??
      (enabled.connection?.name
        ? byName.get(enabled.connection.name)
        : undefined);
    const connName = enabled.connection?.name ?? known?.name;
    const strategy = enabled.connection?.strategy ?? known?.strategy;
    if (!connName) {
      notes.push(
        `enabled connection '${String(enabled.connection_id)}' is not in the export's connections`,
      );
      continue;
    }
    if (strategy === 'auth0') continue;
    if (!context.identityProviders.has(connName)) {
      notes.push(
        `connection '${connName}'${strategy ? ` (${strategy})` : ''} was not imported as an identity provider, so it is not an SSO connection of the organization`,
      );
      continue;
    }
    if (ssoConnections.some((c) => c.alias === connName)) continue;
    ssoConnections.push({
      alias: connName,
      type: strategy === 'samlp' ? 'saml' : 'oidc',
    });
    assign.add(enabled.assign_membership_on_login === true);
  }
  const autoAssignMembers = assign.has(true);
  if (assign.size > 1) {
    notes.push(
      'Auth0 added members on sign-in through some of its connections only; here that is one setting for the organization, and it is on',
    );
  }

  const unmapped = new Set<string>();
  const members: Auth0OrganizationPlan['members'] = [];
  const seen = new Set<string>();
  let missing = 0;
  for (const member of org.members ?? []) {
    const userId = member?.user_id ? context.users.get(member.user_id) : null;
    if (!userId) {
      missing++;
      continue;
    }
    if (seen.has(userId)) continue;
    seen.add(userId);
    members.push({ userId, role: memberRole(member, unmapped) });
  }
  if (missing) {
    notes.push(
      `${missing} member(s) whose user is not in this export (or was not imported) were not added`,
    );
  }
  if (unmapped.size) {
    notes.push(
      `organization roles other than owner and admin (${[...unmapped].sort().join(', ')}) were not imported; those members are plain members`,
    );
  }

  return {
    slug,
    name,
    displayName,
    logoUrl,
    primaryColor,
    autoAssignMembers,
    ssoConnections,
    members,
    notes,
  };
}
