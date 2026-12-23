import { Injectable, Logger } from '@nestjs/common';
import type { ProtocolMapper } from '@prisma/client';
import { CERTIFICATE_BINDING_CLAIMS } from '../client-auth/client-certificate-resolver.js';
import {
  ORGANIZATION_CLAIM,
  ORGANIZATION_MAPPER_TYPE,
  organizationClaimValue,
  type OrganizationClaimSource,
} from './organization-scope.js';
import {
  GROUP_MEMBERSHIP_MAPPER_TYPE,
  groupsClaimName,
  groupsClaimValue,
  type GroupClaimSource,
} from './group-membership-claim.js';

/**
 * Where a mapper's claims go. Keycloak's per-mapper switches, under its
 * names, in the mapper's `config`:
 *
 * - `access.token.claim`: the access token;
 * - `id.token.claim`: the ID token;
 * - `userinfo.token.claim`: the UserInfo response;
 * - `introspection.token.claim`: the token introspection response. Only the
 *   group membership mapper adds its claim there; introspection otherwise
 *   reports a fixed set of the access token's claims. As in Keycloak, a
 *   mapper without the switch goes there.
 */
export type MapperTarget = 'access' | 'id' | 'userinfo' | 'introspection';

export const MAPPER_TARGET_CONFIG_KEYS = {
  access: 'access.token.claim',
  id: 'id.token.claim',
  userinfo: 'userinfo.token.claim',
  introspection: 'introspection.token.claim',
} as const satisfies Record<MapperTarget, string>;

/**
 * What a mapper created through the admin API gets for a switch it leaves
 * out: all three on, as the Keycloak admin console creates a mapper. A
 * missing `introspection.token.claim` reads as on (see {@link mapperAppliesTo}).
 */
export const DEFAULT_MAPPER_TARGETS: Readonly<Record<string, string>> = {
  [MAPPER_TARGET_CONFIG_KEYS.access]: 'true',
  [MAPPER_TARGET_CONFIG_KEYS.id]: 'true',
  [MAPPER_TARGET_CONFIG_KEYS.userinfo]: 'true',
};

/** A switch as stored: Keycloak exports strings, the admin API may get booleans. */
function flag(value: unknown): boolean | undefined {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return undefined;
}

/**
 * Whether a mapper's claims go to `target`. A stored mapper without a
 * switch keeps what every mapper did before 0.18.0: the access token only.
 * As in Keycloak, a missing `userinfo.token.claim` follows `id.token.claim`,
 * and a missing `introspection.token.claim` is on.
 */
export function mapperAppliesTo(
  mapper: Pick<ProtocolMapper, 'config'>,
  target: MapperTarget,
): boolean {
  const config = (mapper.config ?? {}) as Record<string, unknown>;
  const id = flag(config[MAPPER_TARGET_CONFIG_KEYS.id]) ?? false;
  switch (target) {
    case 'access':
      return flag(config[MAPPER_TARGET_CONFIG_KEYS.access]) ?? true;
    case 'introspection':
      return flag(config[MAPPER_TARGET_CONFIG_KEYS.introspection]) ?? true;
    case 'id':
      return id;
    case 'userinfo':
      return flag(config[MAPPER_TARGET_CONFIG_KEYS.userinfo]) ?? id;
  }
}

/**
 * Claims only the server sets, in any token or UserInfo response: a mapper
 * that names one of them is ignored for it, so a configured claim cannot
 * make a token speak for another user, audience, session or request.
 */
export const RESERVED_CLAIMS: ReadonlySet<string> = new Set([
  'iss',
  'sub',
  'aud',
  'azp',
  'scope',
  'typ',
  'sid',
  'acr',
  'amr',
  'exp',
  'iat',
  'nbf',
  'jti',
  'cnf',
  ...CERTIFICATE_BINDING_CLAIMS,
  'auth_time',
  'nonce',
  'at_hash',
  'c_hash',
  's_hash',
]);

/** `claims` without the {@link RESERVED_CLAIMS}. */
export function withoutReservedClaims(
  claims: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(claims).filter(([name]) => !RESERVED_CLAIMS.has(name)),
  );
}

/** Keycloak's audience mapper (`oidc-audience-mapper`). */
export const AUDIENCE_MAPPER_TYPE = 'oidc-audience-mapper';
export const REALM_ROLE_MAPPER_TYPE = 'oidc-usermodel-realm-role-mapper';
export const ACR_AMR_MAPPER_TYPE = 'oidc-acr-amr-mapper';

/** Types the admin API accepts, including the server-managed claims. */
export const PROTOCOL_MAPPER_TYPES = [
  'oidc-usermodel-attribute-mapper',
  'oidc-hardcoded-claim-mapper',
  'oidc-role-list-mapper',
  REALM_ROLE_MAPPER_TYPE,
  AUDIENCE_MAPPER_TYPE,
  'oidc-full-name-mapper',
  ORGANIZATION_MAPPER_TYPE,
  GROUP_MEMBERSHIP_MAPPER_TYPE,
  ACR_AMR_MAPPER_TYPE,
] as const;

export const USER_MODEL_ATTRIBUTES = [
  'username',
  'email',
  'emailVerified',
  'firstName',
  'lastName',
] as const;

/**
 * The audiences the audience mappers among `mappers` add to the access
 * token, in order and without repeats: each mapper's
 * `included.client.audience` (a client_id) and `included.custom.audience`
 * (any string, such as an API's URI), as in Keycloak. Only mappers that go
 * to the access token count.
 *
 * `aud` is a claim only the server sets: the server reads these from the
 * mapper configuration itself, so no other mapper (a hardcoded claim named
 * `aud`, say) and no enrichment plugin can change a token's audience.
 */
export function accessTokenAudiences(
  mappers: Pick<ProtocolMapper, 'mapperType' | 'config'>[],
): string[] {
  const audiences: string[] = [];
  for (const mapper of mappers) {
    if (mapper.mapperType !== AUDIENCE_MAPPER_TYPE) continue;
    if (!mapperAppliesTo(mapper, 'access')) continue;
    const config = (mapper.config ?? {}) as Record<string, unknown>;
    for (const key of [
      'included.client.audience',
      'included.custom.audience',
    ]) {
      const value = config[key];
      if (typeof value !== 'string') continue;
      const audience = value.trim();
      if (audience && !audiences.includes(audience)) audiences.push(audience);
    }
  }
  return audiences;
}

/** Names the token or response in a failed mapper's log line; no user data. */
export interface MapperLogContext {
  realm: string;
  clientId?: string;
}

export interface MapperContext {
  userId: string;
  username: string;
  email: string | null;
  emailVerified: boolean;
  firstName: string | null;
  lastName: string | null;
  realmRoles: string[];
  resourceAccess: Record<string, { roles: string[] }>;
  /** Client credentials omit empty role claims, including mapped lists. */
  omitEmptyRoles?: boolean;
  /**
   * The user's organizations for the `organization` claim, loaded only
   * when an organization mapper runs (see {@link hasOrganizationMapper}).
   */
  organizations?: OrganizationClaimSource[];
  /**
   * The groups the user is a direct member of, for the groups claim,
   * loaded only when a group membership mapper runs (see
   * {@link hasGroupMembershipMapper}).
   */
  groups?: GroupClaimSource[];
}

/** Standard role claims, whether granted by the roles scope or a mapper. */
export function nestedRoleClaims(context: MapperContext) {
  const { realmRoles, resourceAccess, omitEmptyRoles } = context;
  return {
    ...(!omitEmptyRoles || realmRoles.length > 0
      ? { realm_access: { roles: realmRoles } }
      : {}),
    ...(!omitEmptyRoles || Object.keys(resourceAccess).length > 0
      ? { resource_access: resourceAccess }
      : {}),
  };
}

/** Whether any of `mappers` writes the `organization` claim. */
export function hasOrganizationMapper(
  mappers: Pick<ProtocolMapper, 'mapperType'>[],
): boolean {
  return mappers.some((m) => m.mapperType === ORGANIZATION_MAPPER_TYPE);
}

/** Whether any of `mappers` writes a groups claim. */
export function hasGroupMembershipMapper(
  mappers: Pick<ProtocolMapper, 'mapperType'>[],
): boolean {
  return mappers.some((m) => m.mapperType === GROUP_MEMBERSHIP_MAPPER_TYPE);
}

@Injectable()
export class ProtocolMapperExecutor {
  private readonly logger = new Logger(ProtocolMapperExecutor.name);

  /**
   * Runs the mappers that apply to `target` into `payload`. A mapper that
   * throws is left out (whatever it had written is discarded) and logged as
   * a warning; the others still run, so one broken mapper does not fail the
   * sign-in.
   */
  executeMappers(
    mappers: ProtocolMapper[],
    context: MapperContext,
    payload: Record<string, unknown>,
    target: MapperTarget = 'access',
    log?: MapperLogContext,
  ): Record<string, unknown> {
    for (const mapper of mappers) {
      if (!mapperAppliesTo(mapper, target)) continue;
      const scratch = structuredClone(payload);
      try {
        this.executeMapper(mapper, context, scratch);
      } catch (err) {
        // The mapper, the output and where it failed: never claim values,
        // the user, or the error message (it may quote either).
        this.logger.warn(
          `Protocol mapper '${mapper.name}' (${mapper.mapperType}) failed ` +
            `for the ${target} claims of client '${log?.clientId ?? 'unknown'}' ` +
            `in realm '${log?.realm ?? 'unknown'}'; its claims were left out ` +
            `(${err instanceof Error ? err.name : typeof err})`,
        );
        continue;
      }
      Object.assign(payload, scratch);
    }
    return payload;
  }

  private executeMapper(
    mapper: ProtocolMapper,
    context: MapperContext,
    payload: Record<string, unknown>,
  ): void {
    const config = mapper.config as Record<string, unknown>;

    switch (mapper.mapperType) {
      case 'oidc-usermodel-attribute-mapper':
        this.executeUserModelAttributeMapper(config, context, payload);
        break;
      case 'oidc-hardcoded-claim-mapper':
        this.executeHardcodedClaimMapper(config, payload);
        break;
      case 'oidc-role-list-mapper':
      case REALM_ROLE_MAPPER_TYPE:
        this.executeRoleListMapper(mapper, context, payload);
        break;
      case AUDIENCE_MAPPER_TYPE:
        this.executeAudienceMapper(config, payload);
        break;
      case 'oidc-full-name-mapper':
        this.executeFullNameMapper(config, context, payload);
        break;
      case ORGANIZATION_MAPPER_TYPE:
        this.executeOrganizationMembershipMapper(config, context, payload);
        break;
      case GROUP_MEMBERSHIP_MAPPER_TYPE:
        this.executeGroupMembershipMapper(config, context, payload);
        break;
      default:
        break;
    }
  }

  private executeUserModelAttributeMapper(
    config: Record<string, unknown>,
    context: MapperContext,
    payload: Record<string, unknown>,
  ): void {
    const userAttribute = config['user.attribute'] as string | undefined;
    const claimName = config['claim.name'] as string | undefined;
    if (!userAttribute || !claimName) return;

    const field = USER_MODEL_ATTRIBUTES.find((name) => name === userAttribute);
    if (!field) return;
    const value = context[field];
    if (value !== undefined && value !== null) {
      payload[claimName] = value;
    }
  }

  private executeHardcodedClaimMapper(
    config: Record<string, unknown>,
    payload: Record<string, unknown>,
  ): void {
    const claimName = config['claim.name'] as string | undefined;
    const claimValue = config['claim.value'] as string | undefined;
    if (!claimName || claimValue === undefined) return;
    payload[claimName] = claimValue;
  }

  private executeRoleListMapper(
    mapper: ProtocolMapper,
    context: MapperContext,
    payload: Record<string, unknown>,
  ): void {
    const config = mapper.config as Record<string, unknown>;
    const claimName = config['claim.name'];
    if (
      mapper.mapperType === 'oidc-role-list-mapper' &&
      (claimName ?? 'realm_access') === 'realm_access'
    ) {
      Object.assign(payload, nestedRoleClaims(context));
    } else if (
      typeof claimName === 'string' &&
      claimName.trim() &&
      (!context.omitEmptyRoles || context.realmRoles.length > 0)
    ) {
      // As for attribute and group mappers, dots are part of the key.
      payload[claimName] = context.realmRoles;
    }
  }

  private executeAudienceMapper(
    config: Record<string, unknown>,
    payload: Record<string, unknown>,
  ): void {
    const audience = config['included.client.audience'] as string | undefined;
    if (!audience) return;
    const existing = payload['aud'];
    if (Array.isArray(existing)) {
      (existing as string[]).push(audience);
    } else if (typeof existing === 'string') {
      payload['aud'] = [existing, audience];
    } else {
      payload['aud'] = audience;
    }
  }

  /**
   * Keycloak's organization membership mapper: the organizations in
   * `context.organizations`, as a list of aliases or, with
   * `addOrganizationId`, an object keyed by alias. Nothing when there are
   * none, so a user outside any organization gets no claim.
   */
  private executeOrganizationMembershipMapper(
    config: Record<string, unknown>,
    context: MapperContext,
    payload: Record<string, unknown>,
  ): void {
    const value = organizationClaimValue(context.organizations ?? [], config);
    if (value === undefined) return;
    const claimName =
      typeof config['claim.name'] === 'string' && config['claim.name']
        ? config['claim.name']
        : ORGANIZATION_CLAIM;
    payload[claimName] = value;
  }

  /**
   * Keycloak's group membership mapper: the groups in `context.groups`
   * (direct memberships only, as in Keycloak), by name or, with
   * `full.path`, by path. Nothing when there are none.
   */
  private executeGroupMembershipMapper(
    config: Record<string, unknown>,
    context: MapperContext,
    payload: Record<string, unknown>,
  ): void {
    const value = groupsClaimValue(context.groups ?? [], config);
    if (value === undefined) return;
    payload[groupsClaimName(config)] = value;
  }

  private executeFullNameMapper(
    _config: Record<string, unknown>,
    context: MapperContext,
    payload: Record<string, unknown>,
  ): void {
    const name =
      context.firstName && context.lastName
        ? `${context.firstName} ${context.lastName}`
        : (context.firstName ?? context.lastName ?? undefined);
    if (name) {
      payload['name'] = name;
    }
  }
}
