import {
  conditionError,
  evaluateCondition,
  MAX_CONDITION_DEPTH,
  MAX_CONDITION_NODES,
  POLICY_SIGNALS,
  strongestAction,
  triggeredSignals,
  type RiskCondition,
} from './risk-policy-condition.js';

const leaf: RiskCondition = { signal: 'network_context' };
const triggered = new Set(['network_context']);

describe('continuous risk conditions', () => {
  it.each(POLICY_SIGNALS)('accepts the runtime signal %s', (signal) => {
    expect(conditionError({ signal })).toBeUndefined();
    expect(evaluateCondition({ signal }, new Set([signal]))?.matched).toBe(
      true,
    );
  });

  it.each([
    null,
    [],
    'signal',
    {},
    { signal: 3 },
    { signal: 'baseline_monitor' },
    { any: [] },
    { all: [] },
    { all: leaf },
    { any: [leaf, null] },
    { any: [leaf], all: [leaf] },
    { ...leaf, extra: true },
    { not: leaf },
    { any: [leaf, { signal: 'fake' }] },
  ])(
    'rejects malformed or unknown nodes without partially matching %j',
    (value) => {
      expect(conditionError(value)).toMatch(/^conditions/);
      expect(evaluateCondition(value, triggered)).toBeNull();
    },
  );

  it('reports a nested field including its index', () => {
    expect(
      conditionError({ all: [leaf, { any: [{ signal: 'wrong' }] }] }),
    ).toContain('conditions.all[1].any[0].signal');
  });

  it('bounds depth including the leaf and counts nodes across branches', () => {
    let tree: RiskCondition = leaf;
    for (let i = 1; i < MAX_CONDITION_DEPTH; i++) tree = { all: [tree] };
    expect(conditionError(tree)).toBeUndefined();
    expect(conditionError({ any: [tree] })).toContain('depth');
    const group = { all: Array(MAX_CONDITION_NODES - 3).fill(leaf) };
    expect(conditionError({ any: [group, leaf] })).toBeUndefined();
    expect(conditionError({ any: [group, leaf, leaf] })).toContain('nodes');
    expect(evaluateCondition({ all: [tree] }, triggered)).toBeNull();
  });

  it('evaluates every branch and treats missing, untriggered and unknown signals as false', () => {
    const active = triggeredSignals([
      { name: 'network_context', triggered: true },
      { name: 'device_posture', triggered: true, unknown: true },
      { name: 'behavioral_biometrics', triggered: false },
    ]);
    expect(
      evaluateCondition(
        {
          all: [
            { any: [leaf, { signal: 'device_posture' }] },
            { signal: 'behavioral_biometrics' },
            { signal: 'impossible_travel' },
          ],
        },
        active,
      ),
    ).toEqual({
      operator: 'all',
      matched: false,
      children: [
        {
          operator: 'any',
          matched: true,
          children: [
            { ...leaf, matched: true },
            { signal: 'device_posture', matched: false },
          ],
        },
        { signal: 'behavioral_biometrics', matched: false },
        { signal: 'impossible_travel', matched: false },
      ],
    });
  });

  it('never lets priority, a non-match or a weaker response override a stronger action', () => {
    const steps = [
      { fired: true, action: 'STEP_UP' },
      { fired: true, action: 'NOTIFY' },
    ];
    expect(
      strongestAction('MONITOR', [
        ...steps,
        { fired: false, action: 'TERMINATE' },
      ]),
    ).toBe('STEP_UP');
    expect(strongestAction('TERMINATE', steps)).toBe('TERMINATE');
    expect(
      strongestAction('ALERT', [
        { fired: true, action: 'TERMINATE' },
        ...steps,
      ]),
    ).toBe('TERMINATE');
  });
});
