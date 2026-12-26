import type { Client, ConsentCategory, Prisma, Realm } from '@prisma/client';
import type { OAuthService } from '../oauth/oauth.service.js';
import type { ConsentService } from './consent.service.js';
import { splitScopes } from '../scopes/scope-names.js';
import {
  baseScopeName,
  ORGANIZATION_SCOPE,
} from '../scopes/organization-scope.js';

export interface GrantMetadata {
  categoryKeys?: string[];
  policyVersions?: Record<string, string | null>;
  policyIds?: Record<string, string | null>;
  declinedCategories?: Record<
    string,
    {
      version: string | null;
      policyId: string | null;
      scopes?: string[];
      /** Granted since this refusal through another category. */
      clearedScopes?: string[];
    }
  >;
  acceptedAt?: string;
}

export async function latestDecision(
  db: Prisma.TransactionClient,
  userId: string,
  clientId: string,
  includePolicyVersion = true,
) {
  // Read the last action, even if it revoked the grant or cleared every
  // decline. Filtering the history by its JSON would revive old decisions.
  const [entry] = await db.userConsentHistory.findMany({
    where: { userId, clientId },
    select: {
      action: true,
      metadata: true,
      ...(includePolicyVersion && { policyVersion: true }),
    },
    orderBy: { createdAt: 'desc' },
    take: 1,
  });
  if (!entry || entry.action === 'revoked') return null;
  return { ...entry, metadata: entry.metadata as GrantMetadata | null };
}

type ScopeCategory = Pick<
  ConsentCategory,
  'id' | 'key' | 'scopes' | 'enabled' | 'required' | 'configurableByUser'
>;
type Declines = NonNullable<GrantMetadata['declinedCategories']>;
type ScopeRules = {
  excluded: Set<string>;
  required: Set<string>;
  conflicts?: Set<string>;
  clearedAliases?: Set<string>;
};

function requiredScopes(categories: ScopeCategory[]) {
  const required = new Set(['openid']);
  for (const c of categories) {
    if (c.enabled !== false && (c.required || c.configurableByUser === false))
      for (const scope of categoryScopes(c)) required.add(scope);
  }
  return required;
}

/** Retain disabled decisions, but enforce only live mappings. The scopes in
 * history describe the form the user saw. */
export function activeDeclines(
  categories: ScopeCategory[],
  saved: Declines = {},
  approved: string[] = [],
) {
  const declines: Declines = {};
  const excluded = new Set<string>();
  const required = requiredScopes(categories);
  const conflicts = new Set<string>();
  let clearedAliases: Set<string> | undefined;
  for (const category of categories) {
    if (!Object.hasOwn(saved, category.id)) continue;
    const decision = saved[category.id];
    const names = categoryScopes(category);
    const cleared = new Set(decision.clearedScopes);
    // Another category may have granted just part of this older refusal.
    for (const scope of approved) {
      if (
        names.includes(scope) ||
        names.includes(baseScopeName(scope)) ||
        decision.scopes?.includes(scope)
      )
        cleared.add(scope);
    }
    const remaining = names.filter((s) => !matchesScope(cleared, s));
    if (!remaining.length) continue;
    declines[category.id] = cleared.size
      ? { ...decision, scopes: remaining, clearedScopes: [...cleared] }
      : decision;
    if (category.enabled === false) continue;
    // An approval of organization:acme lifts a broader refusal only for
    // that alias, and only if every matching refusal has been cleared.
    if (remaining.includes(ORGANIZATION_SCOPE)) {
      if (!clearedAliases) {
        clearedAliases = cleared;
      } else {
        for (const alias of clearedAliases) {
          if (!cleared.has(alias)) clearedAliases.delete(alias);
        }
      }
    }
    // A newly required scope can need confirmation once at authorization.
    // It must never be stripped from a grant, even before the next form.
    for (const scope of remaining) {
      if (matchesScope(required, scope)) conflicts.add(scope);
      else excluded.add(scope);
    }
  }
  return {
    declines,
    excluded,
    required,
    conflicts,
    ...(clearedAliases?.size && { clearedAliases }),
  };
}

/** Read once, including when device approval also writes consent history. */
export async function activeDecision(
  db: Prisma.TransactionClient,
  realmId: string,
  userId: string,
  clientId: string,
  includePolicyVersion = true,
  approved?: string[],
) {
  const entry = await latestDecision(
    db,
    userId,
    clientId,
    includePolicyVersion,
  );
  const saved = entry?.metadata?.declinedCategories;
  const ids = Object.keys(saved ?? {});
  if (!entry || !ids.length)
    return {
      entry,
      excluded: new Set<string>(),
      required: new Set<string>(),
      conflicts: new Set<string>(),
    };
  const categories = await db.consentCategory.findMany({
    where: {
      realmId,
      OR: [
        { id: { in: ids } },
        { enabled: true, required: true },
        { enabled: true, configurableByUser: false },
      ],
    },
    select: {
      id: true,
      key: true,
      scopes: true,
      enabled: true,
      required: true,
      configurableByUser: true,
    },
  });
  const { declines, ...rules } = activeDeclines(categories, saved, approved);
  return {
    entry: {
      ...entry,
      metadata: { ...entry.metadata, declinedCategories: declines },
    },
    ...rules,
  };
}

export function matchesScope(names: Set<string>, scope: string) {
  return names.has(scope) || names.has(baseScopeName(scope));
}

function matchesRefusal(rules: ScopeRules, scope: string) {
  return (
    rules.excluded.has(scope) ||
    (rules.excluded.has(baseScopeName(scope)) &&
      !rules.clearedAliases?.has(scope))
  );
}

export function isDeclined(rules: ScopeRules, scope: string) {
  return matchesRefusal(rules, scope) && !matchesScope(rules.required, scope);
}

/** A stored grant can predate a refusal or a new default assignment. */
export async function withoutDeclinedScopes(
  db: Prisma.TransactionClient,
  realmId: string,
  userId: string,
  clientId: string,
  scopes: string[],
) {
  if (!scopes.length) return scopes;
  const decision = await activeDecision(db, realmId, userId, clientId, false);
  return decision.excluded.size
    ? scopes.filter((scope) => !isDeclined(decision, scope))
    : scopes;
}

export function categoryScopes(category: { scopes: string[]; key: string }) {
  const scopes = category.scopes.length ? category.scopes : [category.key];
  return [...new Set(scopes.map(baseScopeName))];
}

/** The plain scope list on 1.6.1 consent forms, before client defaults. */
export function requestedConsentScopes(params: Record<string, string>) {
  return (params['scope'] ?? 'openid').split(' ').filter(Boolean);
}

/** Both fresh sign-in and SSO must check that the saved choice still works
 * for this request before deciding to skip the interactive consent form. */
export async function checkRememberedConsent(
  consent: ConsentService,
  oauth: OAuthService,
  request: {
    realm: Realm;
    client: Client;
    userId: string;
    params: Record<string, string>;
    resolved?: string;
    force: boolean;
    declines?: ScopeRules;
  },
) {
  const { realm, client, userId, params, resolved, force } = request;
  const requested = requestedConsentScopes(params);
  const effective = [...new Set([...requested, ...splitScopes(resolved)])];
  let approved: string[] | null = null;
  if (request.declines) {
    // A client without mandatory consent can request additional permissions.
    // Only an actual conflict with a required permission needs a new choice.
    const rules = request.declines;
    const needsConsent = effective.some(
      (s) =>
        (rules.conflicts && matchesScope(rules.conflicts, s)) ||
        (matchesRefusal(rules, s) && matchesScope(rules.required, s)),
    );
    if (!needsConsent)
      approved = effective.filter((s) => !isDeclined(rules, s));
  } else if (!force) {
    approved = await consent.consentedScopes(
      userId,
      client.id,
      requested,
      realm.id,
      effective,
    );
  }
  if (approved && approved.length < effective.length) {
    // The full request passed the target check. A refusal may have removed
    // the only qualifying scope for a resource or a mapped audience.
    const narrowed = await oauth.checkTargets(realm, client, params, approved);
    if (
      narrowed.error === 'invalid_target' ||
      narrowed.error === 'access_denied'
    )
      return { effective, approved: null };
    if (narrowed.error === undefined && narrowed.scope === '')
      return { effective, approved: [] };
  }
  return { effective, approved };
}

export function enabledCategories(
  db: Prisma.TransactionClient,
  realmId: string,
) {
  return db.consentCategory.findMany({
    where: { realmId, enabled: true },
    orderBy: [{ order: 'asc' }, { id: 'asc' }],
    include: {
      policies: {
        where: { isActive: true },
        orderBy: [
          { publishedAt: { sort: 'desc', nulls: 'last' } },
          { id: 'desc' },
        ],
        take: 1,
      },
    },
  });
}

type Category = Awaited<ReturnType<typeof enabledCategories>>[number];

export function consentChoices(
  categories: Category[],
  scopes: string[],
  connector = false,
) {
  const required = requiredScopes(categories);
  return categories.flatMap((category) => {
    const names = categoryScopes(category);
    const matches = scopes.filter(
      (scope) => names.includes(scope) || names.includes(baseScopeName(scope)),
    );
    if (!matches.length) return [];
    const policy = category.policies[0];
    return [
      {
        id: category.id,
        key: category.key,
        name: category.displayName,
        description: category.description,
        scopes: matches,
        dataTypes: matches.join(', '),
        showInAccountPortal: category.showInAccountPortal,
        required: connector || matches.some((s) => matchesScope(required, s)),
        version: policy?.version ?? null,
        policyId: policy?.id ?? null,
        content: policy?.content ?? null,
        publishedAt: policy?.publishedAt ?? null,
      },
    ];
  });
}

export type Choices = ReturnType<typeof consentChoices>;

/** A scope shared only by optional categories needs all their approvals. */
export function consentDecision(
  scopes: string[],
  choices: Choices,
  input: unknown,
) {
  const selected =
    input === undefined ? [] : Array.isArray(input) ? input : [input];
  if (
    selected.some(
      (id) => typeof id !== 'string' || !choices.some((c) => c.id === id),
    )
  )
    return null;
  const declined = choices.filter(
    (c) => !c.required && !selected.includes(c.id),
  );
  const excluded = new Set(declined.flatMap((c) => c.scopes));
  return { scopes: scopes.filter((scope) => !excluded.has(scope)), declined };
}

export function portalChoices(choices: Choices) {
  return choices
    .filter((c) => c.showInAccountPortal)
    .map((c) => ({
      id: c.id,
      name: c.name,
      scopes: c.scopes.join(', '),
      removable: !c.required,
    }));
}
