import type {
  ContinuousRiskAction,
  ContinuousRiskSignal,
} from './continuous-risk-signals.js';

export const POLICY_SIGNALS = [
  'device_posture',
  'network_context',
  'behavioral_biometrics',
  'impossible_travel',
] as const;
export type PolicySignal = (typeof POLICY_SIGNALS)[number];

export type RiskCondition =
  | { signal: PolicySignal }
  | { all: RiskCondition[] }
  | { any: RiskCondition[] };

export const MAX_CONDITION_DEPTH = 5;
export const MAX_CONDITION_NODES = 32;

export function isPolicySignal(value: unknown): value is PolicySignal {
  return POLICY_SIGNALS.some((name) => name === value);
}

/** Validate persisted JSON too. A malformed branch invalidates the entire tree. */
export function conditionError(value: unknown): string | undefined {
  let nodes = 0;
  function visit(
    node: unknown,
    path: string,
    depth: number,
  ): string | undefined {
    if (depth > MAX_CONDITION_DEPTH) {
      return `${path} exceeds the maximum depth of ${MAX_CONDITION_DEPTH}`;
    }
    if (++nodes > MAX_CONDITION_NODES) {
      return `conditions may contain at most ${MAX_CONDITION_NODES} nodes`;
    }
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      return `${path} must be a condition object`;
    }
    const keys = Object.keys(node);
    const key = keys[0];
    if (keys.length !== 1 || !['all', 'any', 'signal'].includes(key)) {
      return `${path} must contain exactly one of all, any or signal`;
    }
    const child = (node as Record<string, unknown>)[key];
    if (key === 'signal') {
      return isPolicySignal(child)
        ? undefined
        : `${path}.signal must be one of ${POLICY_SIGNALS.join(', ')}`;
    }
    if (!Array.isArray(child) || child.length === 0) {
      return `${path}.${key} must be a non-empty array`;
    }
    for (let i = 0; i < child.length; i++) {
      const error = visit(child[i], `${path}.${key}[${i}]`, depth + 1);
      if (error) return error;
    }
  }
  return visit(value, 'conditions', 1);
}

export type ConditionResult =
  | { signal: PolicySignal; matched: boolean }
  | { operator: 'all' | 'any'; matched: boolean; children: ConditionResult[] };

export function triggeredSignals(
  signals: Pick<ContinuousRiskSignal, 'name' | 'triggered' | 'unknown'>[],
): Set<string> {
  return new Set(
    signals
      .filter((s) => s.triggered === true && s.unknown !== true)
      .map((s) => s.name),
  );
}

/** Return every branch for the test view, including siblings after a match. */
export function evaluateCondition(
  value: unknown,
  triggered: ReadonlySet<string>,
): ConditionResult | null {
  if (conditionError(value)) return null;

  function evaluate(node: RiskCondition): ConditionResult {
    if ('signal' in node) {
      return { signal: node.signal, matched: triggered.has(node.signal) };
    }
    const operator = 'all' in node ? 'all' : 'any';
    const children = ('all' in node ? node.all : node.any).map(evaluate);
    const matched =
      operator === 'all'
        ? children.every((child) => child.matched)
        : children.some((child) => child.matched);
    return { operator, matched, children };
  }
  return evaluate(value as RiskCondition);
}

// Weakest first. The policy, assessment response and event use different wire values.
const ACTIONS = [
  { policy: 'NO_ACTION', assessment: 'MONITOR', event: 'NO_ACTION' },
  { policy: 'NOTIFY', assessment: 'ALERT', event: 'NOTIFY' },
  { policy: 'STEP_UP', assessment: 'STEP_UP', event: 'STEP_UP_REQUIRED' },
  { policy: 'TERMINATE', assessment: 'TERMINATE', event: 'TERMINATE_SESSION' },
] as const;
export const POLICY_ACTIONS = ACTIONS.map(({ policy }) => policy);
export type PolicyAction = (typeof POLICY_ACTIONS)[number];

export function eventAction(action: ContinuousRiskAction) {
  return ACTIONS.find((entry) => entry.assessment === action)!.event;
}

/** A configured action is a floor. No policy can override a stricter decision. */
export function strongestAction(
  thresholdAction: ContinuousRiskAction,
  policies: { fired: boolean; action: string }[],
): ContinuousRiskAction {
  let severity = ACTIONS.findIndex(
    (entry) => entry.assessment === thresholdAction,
  );
  for (const policy of policies) {
    if (policy.fired) {
      const index = ACTIONS.findIndex(
        (entry) => entry.policy === policy.action,
      );
      severity = Math.max(severity, index);
    }
  }
  return ACTIONS[severity].assessment;
}
