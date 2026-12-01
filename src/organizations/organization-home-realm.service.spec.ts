import { OrganizationHomeRealmService } from './organization-home-realm.service.js';

describe('OrganizationHomeRealmService', () => {
  let prisma: {
    organization: { findFirst: jest.Mock; findMany: jest.Mock };
    identityProvider: { findUnique: jest.Mock };
    organizationMember: { upsert: jest.Mock };
  };
  let service: OrganizationHomeRealmService;

  const idps: Record<string, { alias: string; enabled: boolean }> = {
    'corp-okta': { alias: 'corp-okta', enabled: true },
    'corp-old': { alias: 'corp-old', enabled: false },
    google: { alias: 'google', enabled: true },
  };

  beforeEach(() => {
    prisma = {
      organization: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      identityProvider: {
        findUnique: jest.fn(
          ({ where }: { where: { realmId_alias: { alias: string } } }) =>
            Promise.resolve(idps[where.realmId_alias.alias] ?? null),
        ),
      },
      organizationMember: { upsert: jest.fn().mockResolvedValue({}) },
    };
    service = new OrganizationHomeRealmService(prisma as any);
  });

  describe('identityProviderFor', () => {
    it('routes an address in a verified domain of a routing organization to its enabled provider', async () => {
      prisma.organization.findMany.mockResolvedValue([
        {
          ssoConnections: [
            { identityProviderAlias: 'corp-old' },
            { identityProviderAlias: 'corp-okta' },
          ],
        },
      ]);

      await expect(
        service.identityProviderFor('realm-1', ' Bob@Corp.Example '),
      ).resolves.toBe('corp-okta');

      expect(prisma.organization.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            realmId: 'realm-1',
            enabled: true,
            ssoRedirectByEmailDomain: true,
            verifiedDomains: { has: 'corp.example' },
          },
        }),
      );
      const select = prisma.organization.findMany.mock.calls[0][0].select;
      expect(select.ssoConnections.where).toEqual({
        enabled: true,
        identityProviderAlias: { not: null },
      });
    });

    it('routes nothing when no organization matches, or its providers are disabled', async () => {
      await expect(
        service.identityProviderFor('realm-1', 'eve@elsewhere.example'),
      ).resolves.toBeNull();

      prisma.organization.findMany.mockResolvedValue([
        { ssoConnections: [{ identityProviderAlias: 'corp-old' }] },
        { ssoConnections: [{ identityProviderAlias: 'deleted' }] },
      ]);
      await expect(
        service.identityProviderFor('realm-1', 'bob@corp.example'),
      ).resolves.toBeNull();
    });

    it('never looks up a username, an empty domain or an oversized identifier', async () => {
      for (const id of [
        'alice',
        'bob@',
        '',
        undefined,
        null,
        'a@'.repeat(200),
      ]) {
        await expect(
          service.identityProviderFor('realm-1', id as string),
        ).resolves.toBeNull();
      }
      expect(prisma.organization.findMany).not.toHaveBeenCalled();
    });

    it('takes the domain after the last @', async () => {
      await service.identityProviderFor(
        'realm-1',
        '"a@corp.example"@evil.test',
      );
      expect(prisma.organization.findMany.mock.calls[0][0].where).toMatchObject(
        { verifiedDomains: { has: 'evil.test' } },
      );
    });
  });

  describe('identityProviderByHint', () => {
    it('accepts an enabled provider of the realm and ignores anything else', async () => {
      await expect(
        service.identityProviderByHint('realm-1', 'google'),
      ).resolves.toBe('google');
      await expect(
        service.identityProviderByHint('realm-1', 'corp-old'),
      ).resolves.toBeNull();
      await expect(
        service.identityProviderByHint('realm-1', 'unknown'),
      ).resolves.toBeNull();
      await expect(
        service.identityProviderByHint('realm-1', undefined),
      ).resolves.toBeNull();
      expect(prisma.identityProvider.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { realmId_alias: { realmId: 'realm-1', alias: 'google' } },
        }),
      );
    });
  });

  describe('isActive', () => {
    it('is true while an enabled organization routes by domain', async () => {
      await expect(service.isActive('realm-1')).resolves.toBe(false);
      prisma.organization.findFirst.mockResolvedValue({ id: 'org-1' });
      await expect(service.isActive('realm-1')).resolves.toBe(true);
      expect(prisma.organization.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          enabled: true,
          ssoRedirectByEmailDomain: true,
        },
        select: { id: true },
      });
    });
  });

  describe('autoAssignUserByEmailDomain', () => {
    const user = {
      id: 'user-1',
      email: 'alice@acme.example',
      emailVerified: true,
    };

    it('adds the user to the auto-assigning organizations of the verified domain', async () => {
      prisma.organization.findMany.mockResolvedValue([{ id: 'org-1' }]);

      await expect(
        service.autoAssignUserByEmailDomain('realm-1', user),
      ).resolves.toEqual(['org-1']);

      expect(prisma.organization.findMany).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          enabled: true,
          autoAssignMembers: true,
          OR: [{ verifiedDomains: { has: 'acme.example' } }],
        },
        select: { id: true },
      });
      expect(prisma.organizationMember.upsert).toHaveBeenCalledWith({
        where: {
          organizationId_userId: { organizationId: 'org-1', userId: 'user-1' },
        },
        create: { organizationId: 'org-1', userId: 'user-1', role: 'member' },
        update: {},
      });
    });

    it('also matches the organizations whose SSO connection the user signed in through', async () => {
      prisma.organization.findMany.mockResolvedValue([
        { id: 'org-1' },
        { id: 'org-2' },
      ]);
      await service.autoAssignUserByEmailDomain('realm-1', user, {
        viaIdentityProviderAlias: 'corp-okta',
      });
      expect(prisma.organization.findMany.mock.calls[0][0].where.OR).toEqual([
        { verifiedDomains: { has: 'acme.example' } },
        {
          ssoConnections: {
            some: { enabled: true, identityProviderAlias: 'corp-okta' },
          },
        },
      ]);
      expect(prisma.organizationMember.upsert).toHaveBeenCalledTimes(2);
    });

    it('never assigns on an unverified or missing address', async () => {
      await expect(
        service.autoAssignUserByEmailDomain(
          'realm-1',
          { ...user, emailVerified: false },
          { viaIdentityProviderAlias: 'corp-okta' },
        ),
      ).resolves.toEqual([]);
      await expect(
        service.autoAssignUserByEmailDomain('realm-1', {
          ...user,
          email: null,
        }),
      ).resolves.toEqual([]);
      expect(prisma.organization.findMany).not.toHaveBeenCalled();
      expect(prisma.organizationMember.upsert).not.toHaveBeenCalled();
    });

    it('does nothing when no organization matches', async () => {
      await service.autoAssignUserByEmailDomain('realm-1', user);
      expect(prisma.organizationMember.upsert).not.toHaveBeenCalled();
    });

    it('does not fail the sign-in when the membership cannot be written', async () => {
      prisma.organization.findMany.mockResolvedValue([{ id: 'org-1' }]);
      prisma.organizationMember.upsert.mockRejectedValue(new Error('db down'));
      await expect(
        service.autoAssignUserByEmailDomain('realm-1', user),
      ).resolves.toEqual([]);
    });
  });
});
