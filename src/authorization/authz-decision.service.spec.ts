import {
  AuthzDecisionService,
  decisionRequest,
} from './authz-decision.service.js';
import { AuthorizationService } from './authorization.service.js';
import { AuthorizationController } from './authorization.controller.js';
import type { Realm } from '@prisma/client';
import type { DecisionSubject } from './subject-attributes.js';
import type { RawPolicy } from './policy-engine.js';

const subject: DecisionSubject = {
  userId: 'u1',
  username: 'alice',
  email: null,
  emailVerified: false,
  firstName: null,
  lastName: null,
  roles: ['viewer'],
  clientRoles: {},
  groups: [],
  groupPaths: [],
  organizations: [],
  organizationRoles: {},
  attributes: {},
};

function policy(overrides: Partial<RawPolicy>): RawPolicy {
  return {
    id: 'p',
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

describe('decisionRequest', () => {
  const now = new Date('2026-12-21T09:00:00Z');

  it('uses the server-built subject, whatever the question carries', () => {
    const question = {
      action: 'read',
      // Not part of a question's type; sent anyway, it must not leak in.
      subject: { roles: ['admin'] },
    } as unknown as Parameters<typeof decisionRequest>[1];
    const request = decisionRequest(subject, question, 'api', now);
    expect(request.subject).toBe(subject);
    expect(request.clientId).toBe('api');
  });

  it("defaults the environment's time to now and keeps the caller's ip and attributes", () => {
    const request = decisionRequest(
      subject,
      {
        action: 'read',
        environment: { ip: '203.0.113.7', attributes: { channel: 'web' } },
      },
      undefined,
      now,
    );
    expect(request.environment).toEqual({
      ip: '203.0.113.7',
      attributes: { channel: 'web' },
      time: '2026-12-21T09:00:00.000Z',
    });
    expect(request.resource).toEqual({});
  });
});

describe('AuthzDecisionService', () => {
  const policies = [
    policy({
      id: 'allow-admins',
      subjectConditions: [
        { field: 'subject.roles', operator: 'contains', value: 'admin' },
      ],
    }),
    policy({
      id: 'allow-viewers-read',
      subjectConditions: [
        { field: 'subject.roles', operator: 'contains', value: 'viewer' },
      ],
      actionConditions: [
        { field: 'action', operator: 'equals', value: 'read' },
      ],
    }),
    policy({
      id: 'api-only',
      clientId: 'other-api',
      effect: 'DENY',
    }),
  ];

  function make(forUser: jest.Mock) {
    const cache = {
      getCachedRealmConfig: jest.fn().mockResolvedValue(policies),
      cacheRealmConfig: jest.fn(),
    };
    const authorization = new AuthorizationService({} as any, cache as any);
    return new AuthzDecisionService(
      authorization,
      { forUser } as any,
      {} as any,
    );
  }

  it('answers each question in order for the user', async () => {
    const svc = make(jest.fn().mockResolvedValue(subject));
    const answer = await svc.decideForUser(
      { id: 'r', name: 'r' },
      'u1',
      [{ action: 'read' }, { action: 'delete' }],
      { clientId: 'my-api' },
    );
    expect(answer?.results).toEqual([
      { decision: 'PERMIT', policies: ['allow-viewers-read'] },
      { decision: 'NOT_APPLICABLE', policies: [] },
    ]);
  });

  it.each([
    ['read', 'PERMIT', 'Permitted by policy "p"'],
    ['delete', 'NOT_APPLICABLE', 'No matching policy'],
  ])('explains the admin decision for %s', async (action, decision, reason) => {
    const svc = make(jest.fn().mockResolvedValue(subject));
    jest.spyOn(svc, 'findUserId').mockResolvedValue('u1');
    const controller = new AuthorizationController(
      {} as AuthorizationService,
      svc,
    );
    const realm = { id: 'r', name: 'r' } as Realm;
    await expect(
      controller.decide(realm, { user: 'alice', action }),
    ).resolves.toMatchObject({
      decision,
      reason,
      subject,
    });
  });

  it("applies another client's scoped policies only to that client", async () => {
    const svc = make(jest.fn().mockResolvedValue(subject));
    const answer = await svc.decideForUser(
      { id: 'r', name: 'r' },
      'u1',
      [{ action: 'read' }],
      { clientId: 'other-api' },
    );
    expect(answer?.results[0]).toEqual({
      decision: 'DENY',
      policies: ['api-only'],
    });
  });

  it('is null when the realm has no such enabled user', async () => {
    const forUser = jest.fn().mockResolvedValue(null);
    const svc = make(forUser);
    await expect(
      svc.decideForUser({ id: 'r', name: 'r' }, 'u1', [{ action: 'read' }], {
        claims: { sub: 'u1' },
      }),
    ).resolves.toBeNull();
    expect(forUser).toHaveBeenCalledWith('r', 'u1', { sub: 'u1' });
  });
});
