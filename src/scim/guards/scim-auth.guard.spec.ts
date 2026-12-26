import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SCIM_SCOPES, scimWriteResult } from '../scim-access.js';
import { ScimController } from '../scim.controller.js';
import { SCIM_SCHEMAS } from '../types/scim.types.js';
import { ScimAuthGuard } from './scim-auth.guard.js';

const realm = {
  id: 'r1',
  name: 'acme',
  scimEnabled: true,
  scimUserAutocreate: true,
  scimGroupSyncEnabled: true,
};

function setup(
  scopes: readonly string[],
  settings: Partial<typeof realm> = {},
  token = {},
) {
  const request = {
    params: { realmName: realm.name },
    headers: { authorization: 'Bearer test-scim-token' },
  };
  const tokens = {
    findUnique: jest.fn().mockResolvedValue({
      id: 'token-id',
      realmId: realm.id,
      enabled: true,
      scopes,
      ...token,
    }),
    update: jest.fn(),
  };
  const guard = new ScimAuthGuard(
    {
      realm: {
        findUnique: jest.fn().mockResolvedValue({ ...realm, ...settings }),
      },
      scimProvisioningToken: tokens,
    } as never,
    new Reflector(),
  );
  const check = (handler: keyof ScimController) =>
    guard.canActivate({
      getHandler: () => ScimController.prototype[handler],
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext);
  return { check, request, tokens };
}

describe('SCIM provisioning access', () => {
  it.each([
    ['getUsers', 'users:read'],
    ['getUserById', 'users:read'],
    ['searchUsers', 'users:read'],
    ['createUser', 'users:write'],
    ['updateUser', 'users:write'],
    ['patchUser', 'users:write'],
    ['deleteUser', 'users:write'],
    ['getGroups', 'groups:read'],
    ['getGroupById', 'groups:read'],
    ['searchGroups', 'groups:read'],
    ['createGroup', 'groups:write'],
    ['updateGroup', 'groups:write'],
    ['patchGroup', 'groups:write'],
    ['deleteGroup', 'groups:write'],
  ] as const)('%s requires exactly %s', async (handler, scope) => {
    const denied = setup(SCIM_SCOPES.filter((s) => s !== scope));
    await expect(denied.check(handler)).rejects.toMatchObject({ status: 403 });
    expect(denied.tokens.update).not.toHaveBeenCalled();
    await expect(setup([scope]).check(handler)).resolves.toBe(true);
  });

  it.each([
    { scopes: [] },
    { scopes: ['*', 'users:*', 'Users:read'] },
    { scopes: ['urn:scim:schemas:core:1.0:users', 'urn:other:Users'] },
  ])('never upgrades stored scopes $scopes', async ({ scopes }) => {
    const { check } = setup(scopes);
    for (const handler of [
      'getUsers',
      'getGroups',
      'createUser',
      'createGroup',
    ] as const) {
      await expect(check(handler)).rejects.toMatchObject({ status: 403 });
    }
  });

  it('keeps the access of the pre-1.7 default scopes, per resource', async () => {
    const both = setup([
      'urn:scim:schemas:core:1.0:Users',
      'urn:scim:schemas:core:1.0:Groups',
    ]);
    for (const handler of [
      'getUsers',
      'createUser',
      'getGroups',
      'createGroup',
    ] as const) {
      await expect(both.check(handler)).resolves.toBe(true);
    }
    const usersOnly = setup(['urn:scim:schemas:core:1.0:Users']);
    await expect(usersOnly.check('deleteUser')).resolves.toBe(true);
    await expect(usersOnly.check('getGroups')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('uses only known scopes in a mixed list and passes restrictions to Bulk', async () => {
    const scopes = ['users:read', 'custom'];
    const { check, request } = setup(scopes, { scimGroupSyncEnabled: false });
    await expect(check('getUsers')).resolves.toBe(true);
    await expect(check('createUser')).rejects.toMatchObject({ status: 403 });
    await expect(check('bulkOperations')).resolves.toBe(true);
    expect(request).toMatchObject({
      scimRealm: { scopes, scimGroupSyncEnabled: false },
    });
  });

  it.each([null, undefined, 'users:read'])(
    'denies a missing or malformed scope list (%j)',
    async (scopes) => {
      await expect(
        setup([], {}, { scopes }).check('getUsers'),
      ).rejects.toMatchObject({ status: 403 });
    },
  );

  it('blocks only creation when User Autocreate is off', async () => {
    const { check } = setup(SCIM_SCOPES, { scimUserAutocreate: false });
    await expect(check('createUser')).rejects.toMatchObject({ status: 403 });
    for (const handler of [
      'searchUsers',
      'updateUser',
      'patchUser',
      'deleteUser',
      'createGroup',
    ] as const) {
      await expect(check(handler)).resolves.toBe(true);
    }
  });

  it('blocks every group operation when Group Sync is off', async () => {
    const { check } = setup(SCIM_SCOPES, { scimGroupSyncEnabled: false });
    for (const handler of [
      'getGroups',
      'getGroupById',
      'searchGroups',
      'createGroup',
      'updateGroup',
      'patchGroup',
      'deleteGroup',
    ] as const) {
      await expect(check(handler)).rejects.toMatchObject({ status: 403 });
    }
    await expect(check('createUser')).resolves.toBe(true);
  });

  it.each([
    { revoked: true },
    { enabled: false },
    { expiresAt: new Date(0) },
    { realmId: 'another-realm' },
  ])(
    'rejects invalid credentials before checking scopes (%j)',
    async (token) => {
      await expect(
        setup([], {}, token).check('getUsers'),
      ).rejects.toMatchObject({ status: 401 });
    },
  );

  it('requires read access to the same resource to return a profile after a write', () => {
    const user = {
      schemas: [SCIM_SCHEMAS.USER, SCIM_SCHEMAS.ENTERPRISE_USER],
      id: 'u',
      userName: 'anna',
    };
    const group = {
      schemas: [SCIM_SCHEMAS.GROUP],
      id: 'g',
      displayName: 'Team',
    };
    for (const [resource, read, other] of [
      [user, 'users:read', 'groups:read'],
      [group, 'groups:read', 'users:read'],
    ] as const) {
      expect(
        scimWriteResult(
          { ...realm, scopes: ['users:write', 'groups:write', other] },
          resource,
        ),
      ).toEqual({ schemas: [resource.schemas[0]], id: resource.id });
      expect(scimWriteResult({ ...realm, scopes: [read] }, resource)).toEqual(
        resource,
      );
    }
  });
});
