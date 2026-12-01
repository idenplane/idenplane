/**
 * Authorization decisions as applications and the token endpoint see them.
 *
 * The engine (policy-engine.ts) answers ALLOW or DENY, with DENY also when
 * no policy matched. A caller often needs to tell those apart (XACML's
 * NotApplicable): "a policy says no" is not the same as "no policy speaks
 * about this". These helpers turn an engine result into that three-valued
 * decision, and decide what a client's enforcement mode does with it.
 */

import type { PolicyEvaluationResult } from './policy-engine.js';

/** What a decision request gets back. */
export type AuthorizationDecision = 'PERMIT' | 'DENY' | 'NOT_APPLICABLE';

export interface DecisionOutcome {
  decision: AuthorizationDecision;
  /**
   * The ids of the policies that decided: the matching DENY policies for a
   * DENY, the matching ALLOW policies for a PERMIT, none for NOT_APPLICABLE.
   */
  policies: string[];
}

/**
 * The three-valued decision of an engine result (DENY-override): any
 * matching DENY (an indeterminate DENY matches, fail closed) is DENY, else
 * any matching ALLOW is PERMIT, else NOT_APPLICABLE.
 */
export function decisionOf(result: PolicyEvaluationResult): DecisionOutcome {
  const matched = result.matchedPolicies.filter((p) => p.matched);
  const denies = matched.filter((p) => p.effect === 'DENY');
  if (denies.length > 0) {
    return { decision: 'DENY', policies: denies.map((p) => p.policyId) };
  }
  const allows = matched.filter((p) => p.effect === 'ALLOW');
  if (allows.length > 0) {
    return { decision: 'PERMIT', policies: allows.map((p) => p.policyId) };
  }
  return { decision: 'NOT_APPLICABLE', policies: [] };
}

/** A client's `policyEnforcementMode` (the Prisma enum of the same name). */
export const POLICY_ENFORCEMENT_MODES = [
  'DISABLED',
  'PERMISSIVE',
  'ENFORCING',
] as const;

export type PolicyEnforcementModeValue =
  (typeof POLICY_ENFORCEMENT_MODES)[number];

/**
 * Whether a client with enforcement `mode` may get tokens for a user the
 * policies decided `decision` for:
 *
 * - DISABLED (or an unknown value, e.g. a client row cached before the
 *   column existed): policies are not consulted, always yes;
 * - PERMISSIVE: yes unless a policy denies;
 * - ENFORCING: only when a policy permits.
 */
export function enforcementAllows(
  mode: string | null | undefined,
  decision: AuthorizationDecision,
): boolean {
  switch (mode) {
    case 'PERMISSIVE':
      return decision !== 'DENY';
    case 'ENFORCING':
      return decision === 'PERMIT';
    default:
      return true;
  }
}

/** Whether `mode` asks for the policies to be evaluated at all. */
export function enforcementEnabled(mode: string | null | undefined): boolean {
  return mode === 'PERMISSIVE' || mode === 'ENFORCING';
}

/** The action a token-issuance evaluation carries. */
export const TOKEN_ISSUANCE_ACTION = 'token';
