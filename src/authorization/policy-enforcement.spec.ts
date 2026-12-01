import { evaluatePolicies, type RawPolicy } from './policy-engine.js';
import {
  decisionOf,
  enforcementAllows,
  enforcementEnabled,
} from './policy-enforcement.js';

function policy(overrides: Partial<RawPolicy>): RawPolicy {
  return {
    id: overrides.name ?? 'p',
    name: 'p',
    enabled: true,
    effect: 'ALLOW',
    priority: 0,
    logic: 'AND',
    clientId: null,
    subjectConditions: null,
    resourceConditions: null,
    actionConditions: null,
    environmentConditions: null,
    ...overrides,
  };
}

const editors = policy({
  id: 'allow-editors',
  name: 'allow-editors',
  subjectConditions: [
    { field: 'subject.roles', operator: 'contains', value: 'editor' },
  ],
});
const noSecret = policy({
  id: 'deny-secret',
  name: 'deny-secret',
  effect: 'DENY',
  resourceConditions: [
    {
      field: 'resource.attributes.classification',
      operator: 'equals',
      value: 'secret',
    },
  ],
});

function decide(roles: string[], classification?: string) {
  return decisionOf(
    evaluatePolicies([editors, noSecret], {
      subject: { roles },
      resource: { attributes: { classification } },
      action: 'read',
    }),
  );
}

describe('decisionOf', () => {
  it('is PERMIT with the matching ALLOW policies', () => {
    expect(decide(['editor'])).toEqual({
      decision: 'PERMIT',
      policies: ['allow-editors'],
    });
  });

  it('is DENY with the matching DENY policies, whatever ALLOW matched', () => {
    expect(decide(['editor'], 'secret')).toEqual({
      decision: 'DENY',
      policies: ['deny-secret'],
    });
  });

  it('is NOT_APPLICABLE when no policy matched (the engine says DENY)', () => {
    const evaluation = evaluatePolicies([editors], {
      subject: { roles: ['viewer'] },
      resource: {},
      action: 'read',
    });
    expect(evaluation.decision).toBe('DENY');
    expect(decisionOf(evaluation)).toEqual({
      decision: 'NOT_APPLICABLE',
      policies: [],
    });
  });

  it('is DENY for a DENY that cannot be evaluated (fail closed)', () => {
    const broken = policy({
      id: 'broken',
      effect: 'DENY',
      subjectConditions: [{ field: 'subject.roles', operator: 'contain' }],
    });
    const result = decisionOf(
      evaluatePolicies([broken], { subject: {}, resource: {}, action: 'x' }),
    );
    expect(result).toEqual({ decision: 'DENY', policies: ['broken'] });
  });
});

describe('enforcementAllows', () => {
  it.each([
    ['DISABLED', 'DENY', true],
    ['DISABLED', 'NOT_APPLICABLE', true],
    ['PERMISSIVE', 'PERMIT', true],
    ['PERMISSIVE', 'NOT_APPLICABLE', true],
    ['PERMISSIVE', 'DENY', false],
    ['ENFORCING', 'PERMIT', true],
    ['ENFORCING', 'NOT_APPLICABLE', false],
    ['ENFORCING', 'DENY', false],
  ] as const)('%s with %s: %s', (mode, decision, expected) => {
    expect(enforcementAllows(mode, decision)).toBe(expected);
  });

  it('treats a missing or unknown mode as DISABLED', () => {
    expect(enforcementAllows(undefined, 'DENY')).toBe(true);
    expect(enforcementAllows('enforcing', 'DENY')).toBe(true);
    expect(enforcementEnabled(undefined)).toBe(false);
    expect(enforcementEnabled('DISABLED')).toBe(false);
    expect(enforcementEnabled('PERMISSIVE')).toBe(true);
    expect(enforcementEnabled('ENFORCING')).toBe(true);
  });
});
