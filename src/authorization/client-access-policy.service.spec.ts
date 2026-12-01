import { ClientAccessPolicyService } from './client-access-policy.service.js';
import type { DecisionOutcome } from './policy-enforcement.js';

describe('ClientAccessPolicyService', () => {
  const realm = { id: 'realm-1', name: 'acme' };

  function make(outcome: DecisionOutcome | null) {
    const decisions = {
      decideForUser: jest
        .fn()
        .mockResolvedValue(
          outcome ? { subject: {}, results: [outcome] } : null,
        ),
    };
    const events = { recordLoginEvent: jest.fn() };
    const svc = new ClientAccessPolicyService(decisions as any, events as any);
    return { svc, decisions, events };
  }

  const permit: DecisionOutcome = { decision: 'PERMIT', policies: ['p1'] };
  const deny: DecisionOutcome = { decision: 'DENY', policies: ['p2'] };
  const none: DecisionOutcome = { decision: 'NOT_APPLICABLE', policies: [] };

  it('does not evaluate anything for a client with DISABLED (the default)', async () => {
    const { svc, decisions, events } = make(deny);
    for (const mode of ['DISABLED', undefined]) {
      const result = await svc.check(
        realm,
        { clientId: 'app', policyEnforcementMode: mode },
        'u1',
        'token',
      );
      expect(result.allowed).toBe(true);
    }
    expect(decisions.decideForUser).not.toHaveBeenCalled();
    expect(events.recordLoginEvent).not.toHaveBeenCalled();
  });

  it('asks about action token on the client, as that client', async () => {
    const { svc, decisions } = make(permit);
    await svc.check(
      realm,
      { clientId: 'app', policyEnforcementMode: 'ENFORCING' },
      'u1',
      'token',
    );
    expect(decisions.decideForUser).toHaveBeenCalledWith(
      realm,
      'u1',
      [{ action: 'token', resource: { type: 'client', id: 'app' } }],
      { clientId: 'app' },
    );
  });

  it.each([
    ['PERMISSIVE', permit, true],
    ['PERMISSIVE', none, true],
    ['PERMISSIVE', deny, false],
    ['ENFORCING', permit, true],
    ['ENFORCING', none, false],
    ['ENFORCING', deny, false],
  ] as const)('%s with %j: allowed %s', async (mode, outcome, allowed) => {
    const { svc, events } = make(outcome);
    const result = await svc.check(
      realm,
      { clientId: 'app', policyEnforcementMode: mode },
      'u1',
      'authorize',
    );
    expect(result).toEqual({ allowed, ...outcome });
    if (allowed) {
      expect(events.recordLoginEvent).not.toHaveBeenCalled();
    } else {
      expect(events.recordLoginEvent).toHaveBeenCalledWith({
        realmId: 'realm-1',
        userId: 'u1',
        type: 'AUTHZ_DENIED',
        clientId: 'app',
        error: 'access_denied',
        details: {
          via: 'authorize',
          mode,
          decision: outcome.decision,
          policies: outcome.policies,
        },
      });
    }
  });

  it('refuses when the realm has no such enabled user, in either mode', async () => {
    const { svc } = make(null);
    for (const mode of ['PERMISSIVE', 'ENFORCING']) {
      const result = await svc.check(
        realm,
        { clientId: 'app', policyEnforcementMode: mode },
        'u1',
        'token',
      );
      expect(result.allowed).toBe(false);
    }
  });
});
