import { BadRequestException } from '@nestjs/common';
import {
  BrokerMappersService,
  BrokeredEmailTakenException,
  BrokeredProfileNotSavedException,
} from './broker-mappers.service.js';
import { LdapOperationError } from '../user-federation/ldap.client.js';
import { serverText } from '../theme/server-messages.js';

/**
 * The runner against a small in-memory realm: roles, groups, custom
 * attributes, the user's assignments and the mapper grants. Role, group and
 * attribute changes go through (fakes of) RolesService, GroupsService and
 * CustomAttributesService, as in the application.
 */
function world(realmName = 'acme') {
  const realm = { id: 'realm-1', name: realmName };
  const roles = [
    { id: 'r-dev', name: 'developer', clientId: null as string | null },
    { id: 'r-ops', name: 'operator', clientId: null as string | null },
    { id: 'r-app', name: 'editor', clientId: 'c-app' },
    { id: 'r-super', name: 'super-admin', clientId: null as string | null },
    { id: 'r-lead', name: 'lead', clientId: null as string | null },
  ];
  // A composite role: lead contains operator and super-admin.
  const composites: Record<string, string[]> = {
    'r-lead': ['r-ops', 'r-super'],
  };
  const clients = [{ id: 'c-app', clientId: 'my-app' }];
  const groups = [
    { id: 'g-eng', name: 'engineering', parentId: null, roles: [] as string[] },
    { id: 'g-adm', name: 'admins', parentId: null, roles: ['super-admin'] },
    { id: 'g-leads', name: 'leads', parentId: null, roles: ['lead'] },
  ];
  const customAttributes = [
    {
      id: 'a-dept',
      name: 'department',
      displayName: 'Department',
      type: 'text',
      required: false,
      options: null as string[] | null,
    },
    {
      id: 'a-level',
      name: 'level',
      displayName: 'Level',
      type: 'select',
      required: false,
      options: ['junior', 'senior'],
    },
  ];
  let mappers: Record<string, unknown>[] = [];
  const state = {
    userRoles: new Set<string>(),
    userGroups: new Set<string>(),
    attributes: new Map<string, string>(),
    user: {
      username: 'amira',
      email: 'old@example.test',
      firstName: 'Old',
      lastName: 'Name',
      // 'fed-w': a WRITABLE LDAP provider; 'fed-ro': a READ_ONLY one.
      federationLink: null,
      federationExternalId: null,
    } as Record<string, string | null>,
    grants: [] as {
      id: string;
      mapperId: string;
      userId: string;
      targetId: string;
    }[],
  };
  let nextGrant = 1;

  const prisma = {
    identityProviderMapper: {
      findMany: jest.fn(async () => mappers),
    },
    realm: { findUnique: jest.fn(async () => realm) },
    client: {
      findUnique: jest.fn(async ({ where }: any) => {
        const c = clients.find(
          (x) => x.clientId === where.realmId_clientId.clientId,
        );
        return c ? { id: c.id } : null;
      }),
    },
    role: {
      findFirst: jest.fn(async ({ where }: any) => {
        const r = roles.find(
          (x) => x.name === where.name && x.clientId === where.clientId,
        );
        return r ? { id: r.id, name: r.name } : null;
      }),
    },
    group: {
      findFirst: jest.fn(async ({ where }: any) => {
        const g = groups.find((x) => x.name === where.name);
        return g ? { id: g.id } : null;
      }),
      findUnique: jest.fn(async ({ where }: any) => {
        const g = groups.find((x) => x.id === where.id);
        return g
          ? {
              parentId: g.parentId,
              groupRoles: g.roles.map((name) => ({
                role: { ...roles.find((r) => r.name === name)!, client: null },
              })),
            }
          : null;
      }),
    },
    roleComposite: {
      findMany: jest.fn(async ({ where }: any) =>
        (where.parentRoleId.in as string[]).flatMap((id) =>
          (composites[id] ?? []).map((childId) => ({
            childRole: {
              ...roles.find((r) => r.id === childId)!,
              client: null,
            },
          })),
        ),
      ),
    },
    customAttribute: {
      findFirst: jest.fn(async ({ where }: any) => {
        return customAttributes.find((a) => a.name === where.name) ?? null;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        customAttributes.filter((a) => where.id.in.includes(a.id)),
      ),
    },
    userRole: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.userRoles.has(where.roleId) ? { id: 'ur' } : null,
      ),
    },
    userGroup: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.userGroups.has(where.groupId) ? { id: 'ug' } : null,
      ),
    },
    userAttribute: {
      deleteMany: jest.fn(async ({ where }: any) => {
        const a = customAttributes.find((x) => x.id === where.attributeId)!;
        state.attributes.delete(a.name);
        return { count: 1 };
      }),
      findMany: jest.fn(async ({ where }: any) =>
        customAttributes
          .filter(
            (a) =>
              where.attributeId.in.includes(a.id) &&
              state.attributes.has(a.name),
          )
          .map((a) => ({
            attributeId: a.id,
            value: state.attributes.get(a.name),
          })),
      ),
    },
    user: {
      findUnique: jest.fn(async () => ({ id: 'user-1', ...state.user })),
      update: jest.fn(async ({ data }: any) => {
        Object.assign(state.user, data);
        return state.user;
      }),
    },
    identityProviderMapperGrant: {
      findMany: jest.fn(async ({ where }: any) =>
        state.grants.filter(
          (g) =>
            g.userId === where.userId && where.targetId.in.includes(g.targetId),
        ),
      ),
      findFirst: jest.fn(async ({ where }: any) => {
        return (
          state.grants.find(
            (g) => g.userId === where.userId && g.targetId === where.targetId,
          ) ?? null
        );
      }),
      findUnique: jest.fn(async ({ where }: any) => {
        const k = where.mapperId_userId_targetId;
        return (
          state.grants.find(
            (g) =>
              g.mapperId === k.mapperId &&
              g.userId === k.userId &&
              g.targetId === k.targetId,
          ) ?? null
        );
      }),
      upsert: jest.fn(async ({ create }: any) => {
        const exists = state.grants.find(
          (g) =>
            g.mapperId === create.mapperId &&
            g.userId === create.userId &&
            g.targetId === create.targetId,
        );
        if (!exists) state.grants.push({ id: `gr-${nextGrant++}`, ...create });
      }),
      delete: jest.fn(async ({ where }: any) => {
        state.grants = state.grants.filter((g) => g.id !== where.id);
      }),
    },
  };

  const roleIds = (names: string[], clientUuid: string | null) =>
    roles
      .filter((r) => names.includes(r.name) && r.clientId === clientUuid)
      .map((r) => r.id);
  const rolesService = {
    assignRealmRoles: jest.fn(async (_r, _u, names: string[]) => {
      roleIds(names, null).forEach((id) => state.userRoles.add(id));
    }),
    removeUserRealmRoles: jest.fn(async (_r, _u, names: string[]) => {
      roleIds(names, null).forEach((id) => state.userRoles.delete(id));
    }),
    assignClientRoles: jest.fn(async (_r, _u, _c, names: string[]) => {
      roleIds(names, 'c-app').forEach((id) => state.userRoles.add(id));
    }),
    removeUserClientRoles: jest.fn(async (_r, _u, _c, names: string[]) => {
      roleIds(names, 'c-app').forEach((id) => state.userRoles.delete(id));
    }),
  };
  const groupsService = {
    addUserToGroup: jest.fn(async (_r, _u, groupId: string) => {
      state.userGroups.add(groupId);
    }),
    removeUserFromGroup: jest.fn(async (_r, _u, groupId: string) => {
      state.userGroups.delete(groupId);
    }),
  };
  const attributesService = {
    setUserAttributes: jest.fn(
      async (_r, _u, values: Record<string, string>) => {
        for (const [k, v] of Object.entries(values)) {
          if (v === 'not-allowed') {
            throw new BadRequestException(`Attribute '${k}' is invalid`);
          }
          state.attributes.set(k, v);
        }
      },
    ),
  };

  // LdapWriteService: the user's provider is WRITABLE when linked to
  // 'fed-w'; writeProfile records what it is asked to write.
  const ldapWrite = {
    writableProvider: jest.fn(async (u: { federationLink: string | null }) =>
      u.federationLink === 'fed-w' ? { id: 'fed-w' } : null,
    ),
    writeProfile: jest.fn(async () => true),
  };

  const service = new BrokerMappersService(
    prisma as any,
    rolesService as any,
    groupsService as any,
    attributesService as any,
    ldapWrite as any,
  );
  const idp = { id: 'idp-1', alias: 'entra', realmId: 'realm-1' };
  let n = 0;
  const setMappers = (list: Record<string, unknown>[]) => {
    mappers = list.map((m) => ({
      id: `m-${++n}`,
      syncMode: 'FORCE',
      claim: null,
      claimValue: null,
      targetClientId: null,
      ...m,
    }));
  };
  const signIn = (
    claims: Record<string, unknown>,
    firstLogin = false,
    synced?: Record<string, string>,
  ) => service.apply(idp, claims, 'user-1', firstLogin, synced);
  return {
    state,
    prisma,
    ldapWrite,
    rolesService,
    groupsService,
    attributesService,
    setMappers,
    signIn,
  };
}

const roleMapper = {
  name: 'eng-dev',
  mapperType: 'role',
  claim: 'groups',
  claimValue: 'engineering',
  target: 'developer',
};

describe('BrokerMappersService', () => {
  it('does nothing (one query) for a provider without mappers', async () => {
    const w = world();
    w.setMappers([]);
    await w.signIn({ groups: ['engineering'] });
    expect(w.prisma.realm.findUnique).not.toHaveBeenCalled();
    expect(w.rolesService.assignRealmRoles).not.toHaveBeenCalled();
  });

  describe('role mappers', () => {
    it('FORCE: grants the role while the claim matches and takes it back when it stops', async () => {
      const w = world();
      w.setMappers([roleMapper]);

      await w.signIn({ groups: ['engineering', 'sales'] }, true);
      expect(w.state.userRoles.has('r-dev')).toBe(true);
      expect(w.rolesService.assignRealmRoles).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'realm-1' }),
        'user-1',
        ['developer'],
      );
      expect(w.state.grants).toHaveLength(1);

      // Still in the group at the next sign-in: nothing changes.
      await w.signIn({ groups: ['engineering'] });
      expect(w.state.userRoles.has('r-dev')).toBe(true);
      expect(w.rolesService.assignRealmRoles).toHaveBeenCalledTimes(1);

      // Removed from the group at the provider: the role goes too.
      await w.signIn({ groups: ['sales'] });
      expect(w.state.userRoles.has('r-dev')).toBe(false);
      expect(w.rolesService.removeUserRealmRoles).toHaveBeenCalledWith(
        expect.anything(),
        'user-1',
        ['developer'],
      );
      expect(w.state.grants).toHaveLength(0);

      // The claim missing altogether counts as not matching.
      await w.signIn({ groups: ['engineering'] });
      await w.signIn({});
      expect(w.state.userRoles.has('r-dev')).toBe(false);
    });

    it('FORCE never takes back a role an admin assigned', async () => {
      const w = world();
      w.setMappers([roleMapper]);
      w.state.userRoles.add('r-dev'); // assigned by an admin

      await w.signIn({ groups: ['engineering'] }, true);
      expect(w.rolesService.assignRealmRoles).not.toHaveBeenCalled();
      expect(w.state.grants).toHaveLength(0);

      await w.signIn({ groups: [] });
      expect(w.state.userRoles.has('r-dev')).toBe(true);
      expect(w.rolesService.removeUserRealmRoles).not.toHaveBeenCalled();
    });

    it('IMPORT: applied at the first sign-in only, never taken back', async () => {
      const w = world();
      w.setMappers([{ ...roleMapper, syncMode: 'IMPORT' }]);

      // A later sign-in of an account linked before the mapper existed.
      await w.signIn({ groups: ['engineering'] });
      expect(w.state.userRoles.has('r-dev')).toBe(false);

      await w.signIn({ groups: ['engineering'] }, true);
      expect(w.state.userRoles.has('r-dev')).toBe(true);

      await w.signIn({ groups: [] });
      expect(w.state.userRoles.has('r-dev')).toBe(true);
      expect(w.rolesService.removeUserRealmRoles).not.toHaveBeenCalled();
    });

    it('keeps a role another mapper still gives', async () => {
      const w = world();
      w.setMappers([
        roleMapper,
        {
          name: 'oncall-dev',
          mapperType: 'role',
          claim: 'roles',
          claimValue: 'oncall',
          target: 'developer',
        },
      ]);

      await w.signIn({ groups: ['engineering'], roles: ['oncall'] }, true);
      expect(w.state.userRoles.has('r-dev')).toBe(true);
      // Both mappers hold it.
      expect(w.state.grants).toHaveLength(2);

      await w.signIn({ groups: [], roles: ['oncall'] });
      expect(w.state.userRoles.has('r-dev')).toBe(true);

      await w.signIn({ groups: [], roles: [] });
      expect(w.state.userRoles.has('r-dev')).toBe(false);
    });

    it('a mapper without a claim (hardcoded) grants at every sign-in', async () => {
      const w = world();
      w.setMappers([
        { name: 'everyone', mapperType: 'role', target: 'operator' },
      ]);
      await w.signIn({});
      expect(w.state.userRoles.has('r-ops')).toBe(true);
    });

    it('a mapper without a value applies when the claim has any value', async () => {
      const w = world();
      w.setMappers([
        {
          name: 'tiered',
          mapperType: 'role',
          claim: 'tier',
          target: 'operator',
        },
      ]);
      await w.signIn({ tier: 'gold' });
      expect(w.state.userRoles.has('r-ops')).toBe(true);
      await w.signIn({ tier: '' });
      expect(w.state.userRoles.has('r-ops')).toBe(false);
    });

    it('grants and takes back a client role through RolesService', async () => {
      const w = world();
      w.setMappers([
        {
          ...roleMapper,
          target: 'editor',
          targetClientId: 'my-app',
        },
      ]);
      await w.signIn({ groups: ['engineering'] });
      expect(w.rolesService.assignClientRoles).toHaveBeenCalledWith(
        expect.anything(),
        'user-1',
        'my-app',
        ['editor'],
      );
      expect(w.state.userRoles.has('r-app')).toBe(true);

      await w.signIn({ groups: [] });
      expect(w.rolesService.removeUserClientRoles).toHaveBeenCalledWith(
        expect.anything(),
        'user-1',
        'my-app',
        ['editor'],
      );
      expect(w.state.userRoles.has('r-app')).toBe(false);
    });

    it('only ever grants the configured role, whatever the claim says', async () => {
      const w = world();
      w.setMappers([{ ...roleMapper, claimValue: null }]);
      await w.signIn({ groups: ['super-admin', 'operator'] });
      expect([...w.state.userRoles]).toEqual(['r-dev']);
    });

    it('skips a mapper whose role no longer exists, and signs the user in', async () => {
      const w = world();
      w.setMappers([
        { ...roleMapper, target: 'deleted-role' },
        { name: 'z', mapperType: 'role', target: 'operator' },
      ]);
      await expect(
        w.signIn({ groups: ['engineering'] }),
      ).resolves.toBeUndefined();
      expect(w.state.userRoles.has('r-ops')).toBe(true);
    });
  });

  describe('admin console access', () => {
    it('never grants an admin role in the master realm', async () => {
      const w = world('master');
      w.setMappers([
        { name: 'boss', mapperType: 'role', target: 'super-admin' },
      ]);
      await w.signIn({});
      expect(w.state.userRoles.size).toBe(0);
      expect(w.rolesService.assignRealmRoles).not.toHaveBeenCalled();
    });

    it('never adds a master-realm user to a group that carries an admin role', async () => {
      const w = world('master');
      w.setMappers([{ name: 'adm', mapperType: 'group', target: 'admins' }]);
      await w.signIn({});
      expect(w.state.userGroups.size).toBe(0);
    });

    it('never grants, in the master realm, a role or a group whose composite roles contain an admin role', async () => {
      const w = world('master');
      w.setMappers([
        { name: 'lead', mapperType: 'role', target: 'lead' },
        { name: 'leads', mapperType: 'group', target: 'leads' },
      ]);
      await w.signIn({});
      expect(w.state.userRoles.size).toBe(0);
      expect(w.state.userGroups.size).toBe(0);
      expect(w.rolesService.assignRealmRoles).not.toHaveBeenCalled();
    });

    it('grants such a composite role and group outside the master realm', async () => {
      const w = world('acme');
      w.setMappers([
        { name: 'lead', mapperType: 'role', target: 'lead' },
        { name: 'leads', mapperType: 'group', target: 'leads' },
      ]);
      await w.signIn({});
      expect(w.state.userRoles.has('r-lead')).toBe(true);
      expect(w.state.userGroups.has('g-leads')).toBe(true);
    });

    it('a realm role named like an admin role is an ordinary role elsewhere', async () => {
      const w = world('acme');
      w.setMappers([
        { name: 'boss', mapperType: 'role', target: 'super-admin' },
      ]);
      await w.signIn({});
      expect(w.state.userRoles.has('r-super')).toBe(true);
    });
  });

  describe('group mappers', () => {
    it('FORCE: joins the group and leaves it when the claim stops matching', async () => {
      const w = world();
      w.setMappers([
        {
          name: 'eng',
          mapperType: 'group',
          claim: 'groups',
          claimValue: 'engineering',
          target: 'engineering',
        },
      ]);
      await w.signIn({ groups: ['engineering'] }, true);
      expect(w.groupsService.addUserToGroup).toHaveBeenCalledWith(
        expect.anything(),
        'user-1',
        'g-eng',
      );
      expect(w.state.userGroups.has('g-eng')).toBe(true);

      await w.signIn({ groups: ['sales'] });
      expect(w.groupsService.removeUserFromGroup).toHaveBeenCalledWith(
        expect.anything(),
        'user-1',
        'g-eng',
      );
      expect(w.state.userGroups.has('g-eng')).toBe(false);
    });

    it('IMPORT: joins at the first sign-in and stays', async () => {
      const w = world();
      w.setMappers([
        {
          name: 'eng',
          mapperType: 'group',
          syncMode: 'IMPORT',
          claim: 'groups',
          claimValue: 'engineering',
          target: 'engineering',
        },
      ]);
      await w.signIn({ groups: ['engineering'] }, true);
      await w.signIn({ groups: [] });
      expect(w.state.userGroups.has('g-eng')).toBe(true);
    });

    it('never removes a membership an admin made', async () => {
      const w = world();
      w.state.userGroups.add('g-eng');
      w.setMappers([
        {
          name: 'eng',
          mapperType: 'group',
          claim: 'groups',
          claimValue: 'engineering',
          target: 'engineering',
        },
      ]);
      await w.signIn({ groups: [] });
      expect(w.state.userGroups.has('g-eng')).toBe(true);
    });
  });

  describe('attribute mappers', () => {
    const deptMapper = {
      name: 'dept',
      mapperType: 'attribute',
      claim: 'department',
      target: 'department',
    };

    it('FORCE: copies the value at every sign-in, and removes it when the claim is gone', async () => {
      const w = world();
      w.setMappers([deptMapper]);
      await w.signIn({ department: ['R&D', 'Ops'] }, true);
      expect(w.attributesService.setUserAttributes).toHaveBeenCalledWith(
        expect.anything(),
        'user-1',
        { department: 'R&D' },
        { writeLdap: false },
      );
      expect(w.state.attributes.get('department')).toBe('R&D');

      await w.signIn({ department: 'Sales' });
      expect(w.state.attributes.get('department')).toBe('Sales');

      await w.signIn({});
      expect(w.state.attributes.has('department')).toBe(false);
    });

    it('IMPORT: copies at the first sign-in only', async () => {
      const w = world();
      w.setMappers([{ ...deptMapper, syncMode: 'IMPORT' }]);
      await w.signIn({ department: 'R&D' }, true);
      await w.signIn({ department: 'Sales' });
      await w.signIn({});
      expect(w.state.attributes.get('department')).toBe('R&D');
    });

    it('FORCE leaves a value it never set', async () => {
      const w = world();
      w.state.attributes.set('department', 'Set by admin');
      w.setMappers([deptMapper]);
      await w.signIn({});
      expect(w.state.attributes.get('department')).toBe('Set by admin');
    });

    it('fills firstName and lastName', async () => {
      const w = world();
      w.setMappers([
        {
          name: 'fn',
          mapperType: 'attribute',
          claim: 'givenname',
          target: 'firstName',
        },
        {
          name: 'ln',
          mapperType: 'attribute',
          claim: 'surname',
          target: 'lastName',
        },
      ]);
      await w.signIn({ givenname: 'Amira', surname: 'Hassan' }, true);
      expect(w.state.user).toMatchObject({
        firstName: 'Amira',
        lastName: 'Hassan',
      });

      await w.signIn({ givenname: 'Amira' });
      expect(w.state.user).toMatchObject({
        firstName: 'Amira',
        lastName: null,
      });
    });

    it('a value the attribute refuses is skipped; the sign-in goes on', async () => {
      const w = world();
      w.setMappers([deptMapper]);
      await expect(
        w.signIn({ department: 'not-allowed' }),
      ).resolves.toBeUndefined();
      expect(w.state.attributes.has('department')).toBe(false);
      expect(w.state.grants).toHaveLength(0);
    });

    it('skips a mapper whose attribute does not exist', async () => {
      const w = world();
      w.setMappers([{ ...deptMapper, target: 'cost-center' }]);
      await w.signIn({ department: 'R&D' });
      expect(w.attributesService.setUserAttributes).not.toHaveBeenCalled();
    });
  });

  describe('syncUserProfile values', () => {
    it('are saved even for a provider without mappers', async () => {
      const w = world();
      w.setMappers([]);
      await w.signIn({}, false, { email: 'new@example.test' });
      expect(w.state.user.email).toBe('new@example.test');
    });

    it('a mapper on the same field wins over them', async () => {
      const w = world();
      w.setMappers([
        {
          name: 'fn',
          mapperType: 'attribute',
          claim: 'givenname',
          target: 'firstName',
        },
      ]);
      await w.signIn({ givenname: 'Mapped' }, false, { firstName: 'Synced' });
      expect(w.state.user.firstName).toBe('Mapped');
    });
  });

  describe('LDAP write-back (user of a WRITABLE provider)', () => {
    const mappers = [
      roleMapper,
      {
        name: 'dept',
        mapperType: 'attribute',
        claim: 'department',
        target: 'department',
      },
      {
        name: 'fn',
        mapperType: 'attribute',
        claim: 'givenname',
        target: 'firstName',
      },
      {
        name: 'level',
        mapperType: 'attribute',
        claim: 'level',
        target: 'level',
      },
      {
        name: 'ln',
        mapperType: 'attribute',
        claim: 'surname',
        target: 'lastName',
      },
    ];
    const linked = (federationLink = 'fed-w') => {
      const w = world();
      w.state.user.federationLink = federationLink;
      w.setMappers(mappers);
      return w;
    };

    it('writes the changed values in one modify, before saving them', async () => {
      const w = linked();
      await w.signIn(
        {
          groups: ['engineering'],
          department: 'R&D',
          givenname: 'Amira',
          surname: 'Name',
        },
        false,
        { email: 'new@example.test', firstName: 'Synced', lastName: 'Name' },
      );
      // Only what changes: lastName stays 'Name'; the mapper's firstName
      // wins over the synced one.
      expect(w.ldapWrite.writeProfile).toHaveBeenCalledTimes(1);
      expect(w.ldapWrite.writeProfile).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'user-1', federationLink: 'fed-w' }),
        {
          fields: { email: 'new@example.test', firstName: 'Amira' },
          custom: { department: 'R&D' },
        },
      );
      const written =
        w.ldapWrite.writeProfile.mock.invocationCallOrder[0] ?? Infinity;
      expect(written).toBeLessThan(
        Math.min(
          ...w.prisma.user.update.mock.invocationCallOrder,
          ...w.attributesService.setUserAttributes.mock.invocationCallOrder,
          ...w.rolesService.assignRealmRoles.mock.invocationCallOrder,
        ),
      );
      expect(w.state.user).toMatchObject({
        email: 'new@example.test',
        firstName: 'Amira',
        lastName: 'Name',
      });
      expect(w.state.attributes.get('department')).toBe('R&D');
      // Not written a second time by CustomAttributesService.
      expect(w.attributesService.setUserAttributes).toHaveBeenCalledWith(
        expect.anything(),
        'user-1',
        { department: 'R&D' },
        { writeLdap: false },
      );
    });

    it('does not reach the directory when nothing changes', async () => {
      const w = linked();
      const claims = { department: 'R&D', givenname: 'Amira', surname: 'Lee' };
      await w.signIn(claims, true, { email: 'old@example.test' });
      expect(w.ldapWrite.writeProfile).toHaveBeenCalledTimes(1);
      w.ldapWrite.writeProfile.mockClear();
      await w.signIn(claims, false, { email: 'old@example.test' });
      expect(w.ldapWrite.writeProfile).not.toHaveBeenCalled();
    });

    it('clears a value a FORCE mapper gave when its claim is gone, not one an admin set', async () => {
      const w = linked();
      await w.signIn({ department: 'R&D', surname: 'Lee' });
      w.ldapWrite.writeProfile.mockClear();
      await w.signIn({});
      expect(w.ldapWrite.writeProfile).toHaveBeenCalledWith(expect.anything(), {
        fields: { lastName: null },
        custom: { department: null },
      });
      expect(w.state.user.lastName).toBeNull();
      expect(w.state.attributes.has('department')).toBe(false);

      // A value no mapper gave stays, in LDAP too.
      const admin = linked();
      admin.state.attributes.set('department', 'Set by admin');
      await admin.signIn({});
      expect(admin.ldapWrite.writeProfile).not.toHaveBeenCalled();
      expect(admin.state.attributes.get('department')).toBe('Set by admin');
    });

    it('does not send a value the attribute refuses', async () => {
      const w = linked();
      await w.signIn({ level: 'principal', givenname: 'Amira' });
      expect(w.ldapWrite.writeProfile).toHaveBeenCalledWith(expect.anything(), {
        fields: { firstName: 'Amira' },
        custom: {},
      });
    });

    it('fails the sign-in and changes nothing when the directory refuses', async () => {
      const w = linked();
      w.ldapWrite.writeProfile.mockRejectedValueOnce(
        new LdapOperationError('write', 'object class violation', 65),
      );
      const err = await w
        .signIn(
          { groups: ['engineering'], department: 'R&D', givenname: 'Amira' },
          false,
          { email: 'new@example.test' },
        )
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BrokeredProfileNotSavedException);
      expect((err as BrokeredProfileNotSavedException).getStatus()).toBe(502);
      expect((err as Error).message).toBe(
        serverText('msgDirectoryUpdateFailed'),
      );
      expect(w.state.user).toMatchObject({
        email: 'old@example.test',
        firstName: 'Old',
      });
      expect(w.state.attributes.size).toBe(0);
      expect(w.state.userRoles.size).toBe(0);
      expect(w.state.grants).toHaveLength(0);
    });

    it('refuses an email another user of the realm has, before writing to the directory', async () => {
      const w = linked();
      // The first user lookup is the email's owner: another user.
      w.prisma.user.findUnique.mockResolvedValueOnce({ id: 'user-2' } as never);
      const err = await w
        .signIn({ department: 'R&D', givenname: 'Amira' }, false, {
          email: 'taken@example.test',
        })
        .catch((e: unknown) => e);
      expect(w.prisma.user.findUnique).toHaveBeenCalledWith({
        where: {
          realmId_email: { realmId: 'realm-1', email: 'taken@example.test' },
        },
        select: { id: true },
      });
      // A BrokeredProfileNotSavedException: the sign-in fails as when the
      // directory refuses, and the sign-in page shows its message.
      expect(err).toBeInstanceOf(BrokeredEmailTakenException);
      expect(err).toBeInstanceOf(BrokeredProfileNotSavedException);
      expect((err as BrokeredEmailTakenException).getStatus()).toBe(409);
      expect((err as Error).message).toBe(serverText('msgEmailChangeTaken'));
      expect(w.ldapWrite.writeProfile).not.toHaveBeenCalled();
      expect(w.prisma.user.update).not.toHaveBeenCalled();
      expect(w.state.user).toMatchObject({
        email: 'old@example.test',
        firstName: 'Old',
      });
      expect(w.state.attributes.size).toBe(0);
    });

    it('accepts the email the user already has', async () => {
      const w = linked();
      await w.signIn({ givenname: 'Amira' }, false, {
        email: 'old@example.test',
      });
      expect(w.ldapWrite.writeProfile).toHaveBeenCalledWith(expect.anything(), {
        fields: { firstName: 'Amira' },
        custom: {},
      });
    });

    it('leaves the directory alone for READ_ONLY and local users', async () => {
      for (const link of ['fed-ro', null]) {
        const w = world();
        w.state.user.federationLink = link;
        w.setMappers(mappers);
        await w.signIn({ department: 'R&D', givenname: 'Amira' }, false, {
          email: 'new@example.test',
        });
        expect(w.ldapWrite.writeProfile).not.toHaveBeenCalled();
        expect(w.state.user).toMatchObject({
          email: 'new@example.test',
          firstName: 'Amira',
        });
        expect(w.state.attributes.get('department')).toBe('R&D');
      }
    });
  });

  it('skips a stored mapper that no longer passes the checks', async () => {
    const w = world();
    w.setMappers([
      { name: 'bad', mapperType: 'script', target: 'developer' },
      roleMapper,
    ]);
    await w.signIn({ groups: ['engineering'] });
    expect([...w.state.userRoles]).toEqual(['r-dev']);
  });
});
