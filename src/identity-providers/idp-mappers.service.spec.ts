import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { Realm } from '@prisma/client';
import { IdpMappersService } from './idp-mappers.service.js';

describe('IdpMappersService', () => {
  const realm = { id: 'realm-1', name: 'acme' } as Realm;
  const master = { id: 'realm-0', name: 'master' } as Realm;
  const idp = { id: 'idp-1', alias: 'entra' };
  let prisma: Record<string, Record<string, jest.Mock>>;
  let idps: { findByAlias: jest.Mock };
  let service: IdpMappersService;

  beforeEach(() => {
    prisma = {
      identityProviderMapper: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        create: jest.fn(async ({ data }) => ({ id: 'm-1', ...data })),
        update: jest.fn(async ({ data }) => ({ id: 'm-1', ...data })),
        delete: jest.fn(),
      },
      client: {
        findUnique: jest.fn(async ({ where }) =>
          where.realmId_clientId.clientId === 'my-app' ? { id: 'c-1' } : null,
        ),
      },
      role: {
        findFirst: jest.fn(async ({ where }) =>
          ['developer', 'super-admin', 'editor', 'staff', 'console'].includes(
            where.name,
          )
            ? { id: `r-${where.name}`, name: where.name }
            : null,
        ),
      },
      group: {
        findFirst: jest.fn(async ({ where }) =>
          ['engineering', 'ops', 'leads'].includes(where.name)
            ? { id: `g-${where.name}` }
            : null,
        ),
        findUnique: jest.fn(async ({ where }) =>
          where.id === 'g-ops'
            ? {
                parentId: 'g-parent',
                groupRoles: [],
              }
            : where.id === 'g-parent'
              ? {
                  parentId: null,
                  groupRoles: [
                    {
                      role: {
                        id: 'r-realm-admin',
                        name: 'realm-admin',
                        clientId: null,
                      },
                    },
                  ],
                }
              : where.id === 'g-leads'
                ? {
                    parentId: null,
                    groupRoles: [
                      {
                        role: { id: 'r-staff', name: 'staff', clientId: null },
                      },
                    ],
                  }
                : { parentId: null, groupRoles: [] },
        ),
      },
      // Composite roles: staff contains lead, which contains realm-admin;
      // my-app's console role contains super-admin.
      roleComposite: {
        findMany: jest.fn(async ({ where }) => {
          const children: Record<string, { id: string; name: string }[]> = {
            'r-staff': [{ id: 'r-lead', name: 'lead' }],
            'r-lead': [{ id: 'r-realm-admin', name: 'realm-admin' }],
            'r-console': [{ id: 'r-super-admin', name: 'super-admin' }],
          };
          return (where.parentRoleId.in as string[]).flatMap((id) =>
            (children[id] ?? []).map((c) => ({
              childRole: { ...c, clientId: null, client: null },
            })),
          );
        }),
      },
      customAttribute: {
        findFirst: jest.fn(async ({ where }) =>
          where.name === 'department'
            ? { id: 'a-1', name: 'department' }
            : null,
        ),
      },
    };
    idps = { findByAlias: jest.fn().mockResolvedValue(idp) };
    service = new IdpMappersService(prisma as any, idps as any);
  });

  const roleMapper = {
    name: 'eng',
    mapperType: 'role',
    claim: 'groups',
    claimValue: 'engineering',
    target: 'developer',
  };

  it('lists the mappers of the provider by name', async () => {
    await service.list(realm, 'entra');
    expect(idps.findByAlias).toHaveBeenCalledWith(realm, 'entra');
    expect(prisma.identityProviderMapper.findMany).toHaveBeenCalledWith({
      where: { identityProviderId: 'idp-1' },
      orderBy: { name: 'asc' },
    });
  });

  it('creates a role mapper with FORCE by default', async () => {
    const created = await service.create(realm, 'entra', roleMapper);
    expect(prisma.identityProviderMapper.create).toHaveBeenCalledWith({
      data: {
        name: 'eng',
        mapperType: 'role',
        syncMode: 'FORCE',
        claim: 'groups',
        claimValue: 'engineering',
        claimValueRegex: false,
        target: 'developer',
        targetClientId: null,
        identityProviderId: 'idp-1',
      },
    });
    expect(created).toMatchObject({ syncMode: 'FORCE' });
  });

  it.each([
    [{ ...roleMapper, target: 'nope' }, "realm role 'nope' not found"],
    [
      { ...roleMapper, target: 'developer', targetClientId: 'other-app' },
      "client 'other-app' not found",
    ],
    [
      { name: 'g', mapperType: 'group', target: 'nope' },
      "group 'nope' not found",
    ],
    [
      { name: 'a', mapperType: 'attribute', claim: 'c', target: 'email' },
      "'email' is neither firstName, lastName nor a custom attribute",
    ],
    [{ ...roleMapper, mapperType: 'script' }, 'mapperType must be one of'],
  ])('refuses %j', async (dto, message) => {
    const err = await service.create(realm, 'entra', dto).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify(err.getResponse())).toContain(message);
    expect(prisma.identityProviderMapper.create).not.toHaveBeenCalled();
  });

  it('accepts a client role, a group and a custom attribute', async () => {
    await service.create(realm, 'entra', {
      ...roleMapper,
      target: 'editor',
      targetClientId: 'my-app',
    });
    await service.create(realm, 'entra', {
      name: 'g',
      mapperType: 'group',
      target: 'engineering',
    });
    await service.create(realm, 'entra', {
      name: 'a',
      mapperType: 'attribute',
      claim: 'dept',
      target: 'department',
      syncMode: 'IMPORT',
    });
    expect(prisma.identityProviderMapper.create).toHaveBeenCalledTimes(3);
  });

  it('refuses, in the master realm, an admin role or a group that carries one (through a parent)', async () => {
    for (const dto of [
      { ...roleMapper, target: 'super-admin' },
      { name: 'g', mapperType: 'group', target: 'ops' },
    ]) {
      const err = await service.create(master, 'entra', dto).catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(JSON.stringify(err.getResponse())).toContain(
        'gives admin console access',
      );
    }
    // A plain group of the master realm is fine.
    await expect(
      service.create(master, 'entra', {
        name: 'g',
        mapperType: 'group',
        target: 'engineering',
      }),
    ).resolves.toBeDefined();
    // Elsewhere a role of that name is an ordinary role.
    await expect(
      service.create(realm, 'entra', { ...roleMapper, target: 'super-admin' }),
    ).resolves.toBeDefined();
  });

  it('refuses, in the master realm, a role or a group whose composite roles contain an admin role', async () => {
    for (const [dto, message] of [
      [
        { ...roleMapper, target: 'staff' },
        "role 'staff' contains 'realm-admin', which gives admin console access",
      ],
      [
        { ...roleMapper, target: 'console', targetClientId: 'my-app' },
        "role 'console' contains 'super-admin', which gives admin console access",
      ],
      [
        { name: 'g', mapperType: 'group', target: 'leads' },
        "group 'leads' gives admin console access",
      ],
    ] as const) {
      const err = await service.create(master, 'entra', dto).catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(JSON.stringify(err.getResponse())).toContain(message);
    }
    expect(prisma.identityProviderMapper.create).not.toHaveBeenCalled();
    // Outside the master realm the same roles are ordinary roles.
    await expect(
      service.create(realm, 'entra', { ...roleMapper, target: 'staff' }),
    ).resolves.toBeDefined();
  });

  it('answers 409 for a duplicate name', async () => {
    prisma.identityProviderMapper.create.mockRejectedValue({ code: 'P2002' });
    await expect(service.create(realm, 'entra', roleMapper)).rejects.toThrow(
      ConflictException,
    );
  });

  it('updates only what is given, and can clear the claim value', async () => {
    prisma.identityProviderMapper.findFirst.mockResolvedValue({
      id: 'm-1',
      identityProviderId: 'idp-1',
      ...roleMapper,
      syncMode: 'IMPORT',
      targetClientId: null,
    });
    await service.update(realm, 'entra', 'm-1', {
      claimValue: null,
      syncMode: 'FORCE',
    });
    expect(prisma.identityProviderMapper.findFirst).toHaveBeenCalledWith({
      where: { id: 'm-1', identityProviderId: 'idp-1' },
    });
    expect(prisma.identityProviderMapper.update).toHaveBeenCalledWith({
      where: { id: 'm-1' },
      data: expect.objectContaining({
        claim: 'groups',
        claimValue: null,
        syncMode: 'FORCE',
        target: 'developer',
      }),
    });
  });

  it("404 for another provider's mapper", async () => {
    prisma.identityProviderMapper.findFirst.mockResolvedValue(null);
    await expect(service.get(realm, 'entra', 'm-x')).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.remove(realm, 'entra', 'm-x')).rejects.toThrow(
      NotFoundException,
    );
    expect(prisma.identityProviderMapper.delete).not.toHaveBeenCalled();
  });

  it('deletes a mapper', async () => {
    prisma.identityProviderMapper.findFirst.mockResolvedValue({ id: 'm-1' });
    await service.remove(realm, 'entra', 'm-1');
    expect(prisma.identityProviderMapper.delete).toHaveBeenCalledWith({
      where: { id: 'm-1' },
    });
  });
});
