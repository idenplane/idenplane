/**
 * Identity provider mappers (Keycloak's "identity provider mappers"): what a
 * sign-in through an identity provider grants or copies, from the claims
 * (OIDC: the verified ID token and the userinfo answer) or the attributes
 * (SAML) the provider sends.
 *
 * - `role`: the realm role `target`, or the client role `target` of the
 *   client `targetClientId`;
 * - `group`: membership of the group named `target`;
 * - `attribute`: the claim's first value into `firstName`, `lastName` or
 *   the custom attribute named `target`.
 *
 * A role or group mapper applies when `claim` has the value `claimValue`
 * (or contains it, for a list), when it has any value (`claimValue` unset),
 * or at every sign-in (`claim` unset: a "hardcoded" mapper).
 *
 * With `claimValueRegex`, `claimValue` is a regular expression a value
 * must match in full (as Keycloak's advanced mappers' "regex claim values"):
 * a role or group mapper applies when one of the claim's values matches, an
 * attribute mapper copies the first value that matches. Patterns run on
 * common/linear-regex.ts, an engine whose time is linear in the value, so a
 * claim cannot stall a sign-in (ReDoS) whatever the pattern; they are at
 * most 256 characters, and only the first 100 values of a
 * claim, of at most 2048 characters each, are tested.
 *
 * Sync modes: `FORCE` (the default) applies the mapper at every sign-in and
 * takes back what it gave once it no longer applies, so a user removed from
 * a group at the provider loses the role here at their next sign-in.
 * `IMPORT` applies it at the first sign-in through the provider only (the
 * sign-in that creates or links the account) and never takes anything back.
 *
 * A mapper only ever grants the role or group the admin configured: the
 * claim's values are compared, never used as role or group names.
 */

import {
  compileLinearRegex,
  linearRegexProblem,
} from '../common/linear-regex.js';

export const IDP_MAPPER_TYPES = ['role', 'group', 'attribute'] as const;
export type IdpMapperType = (typeof IDP_MAPPER_TYPES)[number];

export const IDP_MAPPER_SYNC_MODES = ['FORCE', 'IMPORT'] as const;
export type IdpMapperSyncMode = (typeof IDP_MAPPER_SYNC_MODES)[number];

/** The sync mode of a mapper created without one. */
export const DEFAULT_IDP_MAPPER_SYNC_MODE: IdpMapperSyncMode = 'FORCE';

/** User fields an `attribute` mapper may fill besides custom attributes. */
export const IDP_MAPPER_PROFILE_FIELDS = ['firstName', 'lastName'] as const;
export type IdpMapperProfileField = (typeof IDP_MAPPER_PROFILE_FIELDS)[number];

export function isProfileField(name: string): name is IdpMapperProfileField {
  return (IDP_MAPPER_PROFILE_FIELDS as readonly string[]).includes(name);
}

/** Longest mapper name, target and client id. */
export const MAX_MAPPER_NAME_LENGTH = 255;
/** Longest claim name or value (SAML attribute names are URIs). */
export const MAX_MAPPER_CLAIM_LENGTH = 1024;
/** Longest value an `attribute` mapper copies. */
export const MAX_MAPPED_VALUE_LENGTH = 1024;
/** The most values of one claim compared. */
const MAX_CLAIM_VALUES = 1000;
/** The most values of one claim tested against a pattern. */
export const MAX_REGEX_CLAIM_VALUES = 100;
/** Longer values never match a pattern. */
export const MAX_REGEX_SUBJECT_LENGTH = 2048;

/** The settings of a mapper, as stored and as the admin API takes them. */
export interface IdpMapperFields {
  name: string;
  mapperType: string;
  syncMode?: string | null;
  claim?: string | null;
  claimValue?: string | null;
  claimValueRegex?: boolean | null;
  target: string;
  targetClientId?: string | null;
}

/** A mapper's settings, checked and normalized. */
export interface IdpMapperSettings {
  name: string;
  mapperType: IdpMapperType;
  syncMode: IdpMapperSyncMode;
  claim: string | null;
  claimValue: string | null;
  claimValueRegex: boolean;
  target: string;
  targetClientId: string | null;
}

const blank = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

function optionalString(
  value: unknown,
  label: string,
  max: number,
  problems: string[],
): string | null {
  if (blank(value)) return null;
  if (typeof value !== 'string') {
    problems.push(`${label} must be a string`);
    return null;
  }
  if (value.length > max) {
    problems.push(`${label} must be at most ${max} characters`);
  }
  return value.trim();
}

/**
 * Checks a mapper's settings (shape only: whether the role, group or
 * attribute exists is checked against the realm by the caller) and returns
 * them normalized, or every problem found.
 */
export function checkIdpMapper(
  input: Record<string, unknown>,
): { ok: true; mapper: IdpMapperSettings } | { ok: false; errors: string[] } {
  const problems: string[] = [];
  const name = optionalString(
    input['name'],
    'name',
    MAX_MAPPER_NAME_LENGTH,
    problems,
  );
  if (!name) problems.push('name is required');

  const mapperType = input['mapperType'];
  if (!(IDP_MAPPER_TYPES as readonly unknown[]).includes(mapperType)) {
    problems.push(`mapperType must be one of ${IDP_MAPPER_TYPES.join(', ')}`);
  }
  const rawMode = blank(input['syncMode'])
    ? DEFAULT_IDP_MAPPER_SYNC_MODE
    : input['syncMode'];
  if (!(IDP_MAPPER_SYNC_MODES as readonly unknown[]).includes(rawMode)) {
    problems.push(
      `syncMode must be one of ${IDP_MAPPER_SYNC_MODES.join(', ')}`,
    );
  }
  const claim = optionalString(
    input['claim'],
    'claim',
    MAX_MAPPER_CLAIM_LENGTH,
    problems,
  );
  const claimValue = optionalString(
    input['claimValue'],
    'claimValue',
    MAX_MAPPER_CLAIM_LENGTH,
    problems,
  );
  const target = optionalString(
    input['target'],
    'target',
    MAX_MAPPER_NAME_LENGTH,
    problems,
  );
  if (!target) problems.push('target is required');
  const targetClientId = optionalString(
    input['targetClientId'],
    'targetClientId',
    MAX_MAPPER_NAME_LENGTH,
    problems,
  );

  const rawRegex = input['claimValueRegex'];
  if (
    rawRegex !== undefined &&
    rawRegex !== null &&
    typeof rawRegex !== 'boolean'
  ) {
    problems.push('claimValueRegex must be a boolean');
  }
  const claimValueRegex = rawRegex === true;

  if (claimValue !== null && claim === null) {
    problems.push('claimValue needs a claim');
  }
  if (claimValueRegex) {
    if (claimValue === null) {
      problems.push('claimValueRegex needs a claimValue (the pattern)');
    } else {
      const problem = linearRegexProblem(claimValue);
      if (problem) problems.push(`claimValue: ${problem}`);
    }
  }
  if (mapperType === 'group' && targetClientId !== null) {
    problems.push('targetClientId is for role mappers only');
  }
  if (mapperType === 'attribute') {
    if (claim === null) problems.push('an attribute mapper needs a claim');
    if (claimValue !== null && !claimValueRegex) {
      problems.push(
        'an attribute mapper takes a claimValue only as a pattern (claimValueRegex)',
      );
    }
    if (targetClientId !== null) {
      problems.push('targetClientId is for role mappers only');
    }
  }

  if (problems.length > 0) return { ok: false, errors: problems };
  return {
    ok: true,
    mapper: {
      name: name!,
      mapperType: mapperType as IdpMapperType,
      syncMode: rawMode as IdpMapperSyncMode,
      claim,
      claimValue,
      claimValueRegex,
      target: target!,
      targetClientId,
    },
  };
}

/** A claim value as strings: scalars as they are, a list's scalars. */
function scalarStrings(value: unknown): string[] {
  if (typeof value === 'string') return value.length > 0 ? [value] : [];
  if (typeof value === 'number' || typeof value === 'boolean') {
    return [String(value)];
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_CLAIM_VALUES)
      .flatMap((v) =>
        typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
          ? scalarStrings(v)
          : [],
      );
  }
  return [];
}

/**
 * The values of the claim `name`: the claim of that exact name (a SAML
 * attribute's Name, `groups`, `http://schemas.microsoft.com/...`), else,
 * for a dotted name, the nested claim it points to (`realm_access.roles`).
 * Objects are not values.
 */
export function claimValues(
  claims: Record<string, unknown> | undefined,
  name: string,
): string[] {
  if (!claims) return [];
  if (Object.prototype.hasOwnProperty.call(claims, name)) {
    return scalarStrings(claims[name]);
  }
  if (!name.includes('.')) return [];
  let current: unknown = claims;
  for (const part of name.split('.')) {
    if (
      typeof current !== 'object' ||
      current === null ||
      Array.isArray(current) ||
      !Object.prototype.hasOwnProperty.call(current, part)
    ) {
      return [];
    }
    current = (current as Record<string, unknown>)[part];
  }
  return scalarStrings(current);
}

/**
 * A test for whole values against an accepted pattern, or null when the
 * pattern is refused (a mapper stored before it was checked): such a mapper
 * matches nothing.
 */
function fullMatcher(pattern: string): ((value: string) => boolean) | null {
  const compiled = compileLinearRegex(pattern);
  if (!compiled.ok) return null;
  return (value) =>
    value.length <= MAX_REGEX_SUBJECT_LENGTH && compiled.test(value);
}

/** The claim's values that match the mapper's claimValue. */
function matchingValues(
  mapper: Pick<IdpMapperSettings, 'claimValue'> & {
    claimValueRegex?: boolean | null;
  },
  values: string[],
): string[] {
  if (mapper.claimValue === null) return values;
  if (!mapper.claimValueRegex) {
    return values.filter((v) => v === mapper.claimValue);
  }
  const matches = fullMatcher(mapper.claimValue);
  return matches ? values.slice(0, MAX_REGEX_CLAIM_VALUES).filter(matches) : [];
}

/** Whether a role or group mapper applies to these claims. */
export function mapperApplies(
  mapper: Pick<IdpMapperSettings, 'claim' | 'claimValue'> & {
    claimValueRegex?: boolean | null;
  },
  claims: Record<string, unknown> | undefined,
): boolean {
  if (mapper.claim === null) return true;
  return matchingValues(mapper, claimValues(claims, mapper.claim)).length > 0;
}

/** The value an attribute mapper copies, or undefined when there is none. */
export function mappedValue(
  mapper: Pick<IdpMapperSettings, 'claim'> & {
    claimValue?: string | null;
    claimValueRegex?: boolean | null;
  },
  claims: Record<string, unknown> | undefined,
): string | undefined {
  if (mapper.claim === null) return undefined;
  const value = matchingValues(
    { ...mapper, claimValue: mapper.claimValue ?? null },
    claimValues(claims, mapper.claim),
  )[0];
  return value === undefined
    ? undefined
    : value.slice(0, MAX_MAPPED_VALUE_LENGTH);
}
