/**
 * Where a protocol mapper's claims go: Keycloak's per-mapper switches, kept
 * in the mapper's `config` under Keycloak's names (see the server's
 * protocol-mapper.executor.ts).
 */
import type { TranslationKey } from '../i18n';

/** A key of the `client-scopes` namespace (the only area that shows mappers). */
export type ScopeKey = TranslationKey<'client-scopes'>;

export type MapperTarget = 'access' | 'id' | 'userinfo';

export const MAPPER_TARGETS: ReadonlyArray<{
  target: MapperTarget;
  key: string;
  /** The checkbox label, translated by the component. */
  labelKey: ScopeKey;
}> = [
  { target: 'access', key: 'access.token.claim', labelKey: 'mappers.targets.access' },
  { target: 'id', key: 'id.token.claim', labelKey: 'mappers.targets.id' },
  { target: 'userinfo', key: 'userinfo.token.claim', labelKey: 'mappers.targets.userinfo' },
];

export type MapperTargets = Record<MapperTarget, boolean>;

/** A new mapper goes to all three, as the admin API defaults it. */
export const NEW_MAPPER_TARGETS: MapperTargets = {
  access: true,
  id: true,
  userinfo: true,
};

const TARGET_KEYS: ReadonlySet<string> = new Set(MAPPER_TARGETS.map((t) => t.key));

/** A switch as stored: a boolean or the string Keycloak exports. */
function flag(value: unknown): boolean | undefined {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return undefined;
}

/**
 * The targets a stored mapper's config gives, read as the server reads it:
 * without a switch, the access token only (a mapper from before the
 * switches), and a missing userinfo switch follows the ID token's.
 */
export function mapperTargetsOf(config: Record<string, unknown> | null | undefined): MapperTargets {
  const c = config ?? {};
  const id = flag(c['id.token.claim']) ?? false;
  return {
    access: flag(c['access.token.claim']) ?? true,
    id,
    userinfo: flag(c['userinfo.token.claim']) ?? id,
  };
}

/** The config without the three switches (what the JSON field edits). */
export function configWithoutTargets(
  config: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(config ?? {}).filter(([key]) => !TARGET_KEYS.has(key)));
}

/**
 * `rest` with the three switches set from `targets`, as the strings Keycloak
 * stores. The checkboxes win over any switch typed into `rest`.
 */
export function configWithTargets(
  rest: Record<string, unknown>,
  targets: MapperTargets,
): Record<string, unknown> {
  const config: Record<string, unknown> = configWithoutTargets(rest);
  for (const { target, key } of MAPPER_TARGETS) {
    config[key] = targets[target] ? 'true' : 'false';
  }
  return config;
}

/**
 * "Access, ID, UserInfo" for the targets that are on, or "None", in the
 * language of `t` (the `client-scopes` translator); `list` joins the names.
 */
export function describeTargets(
  targets: MapperTargets,
  t: (key: ScopeKey) => string,
  list: (items: string[]) => string = (items) => items.join(', '),
): string {
  const names: string[] = [];
  if (targets.access) names.push(t('mappers.targetNames.access'));
  if (targets.id) names.push(t('mappers.targetNames.id'));
  if (targets.userinfo) names.push(t('mappers.targetNames.userinfo'));
  return names.length ? list(names) : t('mappers.targetNames.none');
}
