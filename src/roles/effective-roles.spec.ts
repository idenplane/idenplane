import {
  MAX_COMPOSITE_DEPTH,
  compositeAncestorIds,
  compositeDescendantIds,
  expandCompositeRoles,
  loadEffectiveRoles,
  wouldCreateCycle,
} from './effective-roles.js';
import { loadUserGrants } from '../auth/user-grants.js';

/**
 * An in-memory stand-in for the tables role resolution reads, answering the
 * queries effective-roles.ts makes, and counting them.
 */
function fakeRoleDb(data: {
  roles: Array<{ id: string; name: string; client?: string }>;
  composites?: Array<[parent: string, child: string]>;
  userRoles?: Array<[user: string, role: string]>;
  groups?: Array<{ id: string; parentId?: string; roles?: string[] }>;
  memberships?: Array<[user: string, group: string]>;
}) {
  const view = (id: string) => {
    const r = data.roles.find((x) => x.id === id)!;
    return {
      id: r.id,
      name: r.name,
      clientId: r.client ? `db-${r.client}` : null,
      client: r.client ? { clientId: r.client } : null,
    };
  };
  const composites = data.composites ?? [];
  const queries: string[] = [];
  const db = {
    queries,
    roleComposite: {
      findMany: jest.fn(async ({ where }: any) => {
        queries.push('roleComposite');
        if (where.parentRoleId) {
          const ids: string[] = where.parentRoleId.in;
          return composites
            .filter(([p]) => ids.includes(p))
            .map(([, c]) => ({ childRole: view(c), childRoleId: c }));
        }
        const ids: string[] = where.childRoleId.in;
        return composites
          .filter(([, c]) => ids.includes(c))
          .map(([p]) => ({ parentRoleId: p }));
      }),
    },
    userRole: {
      findMany: jest.fn(async ({ where }: any) => {
        queries.push('userRole');
        return (data.userRoles ?? [])
          .filter(([u]) => u === where.userId)
          .map(([, r]) => ({ role: view(r) }));
      }),
    },
    userGroup: {
      findMany: jest.fn(async ({ where }: any) => {
        queries.push('userGroup');
        return (data.memberships ?? [])
          .filter(([u]) => u === where.userId)
          .map(([, g]) => ({ groupId: g }));
      }),
    },
    group: {
      findMany: jest.fn(async ({ where }: any) => {
        queries.push('group');
        return (data.groups ?? [])
          .filter((g) => where.id.in.includes(g.id))
          .map((g) => ({
            parentId: g.parentId ?? null,
            groupRoles: (g.roles ?? []).map((r) => ({ role: view(r) })),
          }));
      }),
    },
  };
  return db;
}

const names = (roles: Array<{ name: string; client: unknown }>) =>
  roles
    .map((r) =>
      r.client
        ? `${(r.client as { clientId: string }).clientId}/${r.name}`
        : r.name,
    )
    .sort();

describe('expandCompositeRoles', () => {
  const roles = [
    { id: 'admin', name: 'admin' },
    { id: 'editor', name: 'editor' },
    { id: 'viewer', name: 'viewer' },
    { id: 'billing-read', name: 'invoice:read', client: 'billing' },
    { id: 'other', name: 'other' },
  ];

  it('adds nested realm and client roles, each once', async () => {
    const db = fakeRoleDb({
      roles,
      composites: [
        ['admin', 'editor'],
        ['editor', 'viewer'],
        ['editor', 'billing-read'],
        ['admin', 'viewer'],
      ],
    });
    const { view } = { view: (id: string) => roles.find((r) => r.id === id)! };
    const out = await expandCompositeRoles(db as never, [
      { ...view('admin'), clientId: null, client: null },
    ]);

    expect(names(out)).toEqual([
      'admin',
      'billing/invoice:read',
      'editor',
      'viewer',
    ]);
    // One query per level, plus the one that finds the bottom.
    expect(db.queries).toEqual([
      'roleComposite',
      'roleComposite',
      'roleComposite',
    ]);
  });

  it('terminates on a cycle and includes each role of it once', async () => {
    const db = fakeRoleDb({
      roles,
      composites: [
        ['admin', 'editor'],
        ['editor', 'viewer'],
        ['viewer', 'admin'],
      ],
    });
    const out = await expandCompositeRoles(db as never, [
      { id: 'viewer', name: 'viewer', clientId: null, client: null },
    ]);

    expect(names(out)).toEqual(['admin', 'editor', 'viewer']);
  });

  it('makes no query for no roles', async () => {
    const db = fakeRoleDb({ roles });
    expect(await expandCompositeRoles(db as never, [])).toEqual([]);
    expect(db.queries).toEqual([]);
  });

  it(`stops after ${MAX_COMPOSITE_DEPTH} levels`, async () => {
    const chain = Array.from({ length: MAX_COMPOSITE_DEPTH + 5 }, (_, i) => ({
      id: `r${i}`,
      name: `r${i}`,
    }));
    const db = fakeRoleDb({
      roles: chain,
      composites: chain.slice(1).map((r, i) => [`r${i}`, r.id]),
    });
    const out = await expandCompositeRoles(db as never, [
      { id: 'r0', name: 'r0', clientId: null, client: null },
    ]);

    expect(out).toHaveLength(MAX_COMPOSITE_DEPTH + 1);
    expect(db.queries).toHaveLength(MAX_COMPOSITE_DEPTH);
  });
});

describe('compositeAncestorIds / compositeDescendantIds / wouldCreateCycle', () => {
  const roles = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id }));
  const db = () =>
    fakeRoleDb({
      roles,
      composites: [
        ['a', 'b'],
        ['b', 'c'],
        ['d', 'c'],
      ],
    });

  it('walks up and down the composite graph', async () => {
    expect(
      [...(await compositeAncestorIds(db() as never, ['c']))].sort(),
    ).toEqual(['a', 'b', 'c', 'd']);
    expect(
      [...(await compositeDescendantIds(db() as never, ['a']))].sort(),
    ).toEqual(['a', 'b', 'c']);
  });

  it('finds the cycle a new link would close', async () => {
    // c is inside a (through b): a inside c would be a cycle.
    expect(await wouldCreateCycle(db() as never, 'c', ['a'])).toBe(true);
    expect(await wouldCreateCycle(db() as never, 'a', ['a'])).toBe(true);
    // d and a are unrelated; c inside d already exists.
    expect(await wouldCreateCycle(db() as never, 'd', ['a'])).toBe(false);
    expect(await wouldCreateCycle(db() as never, 'a', ['d'])).toBe(false);
  });
});

describe('loadEffectiveRoles', () => {
  const roles = [
    { id: 'direct', name: 'direct' },
    { id: 'parent-role', name: 'parent-role' },
    { id: 'child-role', name: 'deploy', client: 'ci' },
    { id: 'bundle', name: 'bundle' },
    { id: 'in-bundle', name: 'in-bundle' },
    { id: 'in-bundle-client', name: 'report:read', client: 'reports' },
  ];

  it('combines direct roles, group roles (with ancestors) and composites', async () => {
    const db = fakeRoleDb({
      roles,
      userRoles: [['u1', 'direct']],
      groups: [
        { id: 'top', roles: ['parent-role'] },
        { id: 'team', parentId: 'top', roles: ['child-role', 'bundle'] },
      ],
      memberships: [['u1', 'team']],
      composites: [
        ['bundle', 'in-bundle'],
        ['in-bundle', 'in-bundle-client'],
      ],
    });

    const out = await loadEffectiveRoles(db as never, 'u1');

    expect(names(out)).toEqual([
      'bundle',
      'ci/deploy',
      'direct',
      'in-bundle',
      'parent-role',
      'reports/report:read',
    ]);
    // Group tree and composites level by level, not one query per row.
    expect(db.queries.filter((q) => q === 'group')).toHaveLength(2);
    expect(db.queries.filter((q) => q === 'roleComposite')).toHaveLength(3);
  });

  it('survives a group parent loop', async () => {
    const db = fakeRoleDb({
      roles,
      groups: [
        { id: 'g1', parentId: 'g2', roles: ['direct'] },
        { id: 'g2', parentId: 'g1', roles: ['bundle'] },
      ],
      memberships: [['u1', 'g1']],
    });
    expect(names(await loadEffectiveRoles(db as never, 'u1'))).toEqual([
      'bundle',
      'direct',
    ]);
  });
});

describe('loadUserGrants with composite roles', () => {
  it('puts contained roles in realm_access and resource_access form', async () => {
    const db = fakeRoleDb({
      roles: [
        { id: 'manager', name: 'manager' },
        { id: 'viewer', name: 'viewer' },
        { id: 'approve', name: 'invoice:approve', client: 'billing' },
        { id: 'read', name: 'invoice:read', client: 'billing' },
      ],
      userRoles: [['u1', 'manager']],
      // A client role can be composite too, and contain a realm role.
      composites: [
        ['manager', 'approve'],
        ['approve', 'read'],
        ['read', 'viewer'],
      ],
    });
    const attributes = { getOidcClaimsForUser: async () => ({ dept: 'ops' }) };

    const grants = await loadUserGrants(db as never, attributes, 'u1');

    expect(grants.realmRoles.sort()).toEqual(['manager', 'viewer']);
    expect(grants.resourceAccess).toEqual({
      billing: {
        roles: expect.arrayContaining(['invoice:approve', 'invoice:read']),
      },
    });
    expect(grants.resourceAccess['billing'].roles).toHaveLength(2);
    expect(grants.attributeClaims).toEqual({ dept: 'ops' });
  });
});
