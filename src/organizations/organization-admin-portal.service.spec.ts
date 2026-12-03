import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Organization, Realm } from '@prisma/client';
import {
  OrganizationAdminPortalService,
  invitableRoles,
  mayChangeRole,
  mayRemove,
  normalizeDomain,
  type OrgAdminContext,
} from './organization-admin-portal.service.js';
import { serverText } from '../theme/server-messages.js';

const realm = {
  id: 'realm-1',
  name: 'acme-realm',
  orgAdminPortalEnabled: true,
} as Realm;

const orgA = {
  id: 'org-a',
  realmId: 'realm-1',
  slug: 'org-a',
  name: 'Org A',
  displayName: null,
  enabled: true,
  verifiedDomains: ['a.example'],
} as unknown as Organization;

function makePrisma() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    organizationMember: {
      findUnique: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    user: { findFirst: jest.fn().mockResolvedValue({ username: 'bob' }) },
  };
  const prisma = {
    organizationMember: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    organizationInvitation: {
      findMany: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    organization: {
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
    },
    user: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { prisma, tx };
}

describe('organization admin portal rules', () => {
  it('lets an owner change any role, an admin only between admin and member', () => {
    expect(mayChangeRole('owner', 'owner', 'member')).toBe(true);
    expect(mayChangeRole('owner', 'member', 'owner')).toBe(true);
    expect(mayChangeRole('admin', 'member', 'admin')).toBe(true);
    expect(mayChangeRole('admin', 'admin', 'member')).toBe(true);
    // An admin cannot promote to owner, nor demote an owner.
    expect(mayChangeRole('admin', 'member', 'owner')).toBe(false);
    expect(mayChangeRole('admin', 'owner', 'member')).toBe(false);
    expect(mayChangeRole('admin', 'owner', 'admin')).toBe(false);
    expect(mayChangeRole('member', 'member', 'admin')).toBe(false);
  });

  it('lets an admin remove members and admins, never an owner', () => {
    expect(mayRemove('owner', 'owner')).toBe(true);
    expect(mayRemove('admin', 'member')).toBe(true);
    expect(mayRemove('admin', 'admin')).toBe(true);
    expect(mayRemove('admin', 'owner')).toBe(false);
    expect(mayRemove('member', 'member')).toBe(false);
  });

  it('lets only an owner invite an owner', () => {
    expect(invitableRoles('owner')).toEqual(['owner', 'admin', 'member']);
    expect(invitableRoles('admin')).toEqual(['admin', 'member']);
    expect(invitableRoles('member')).toEqual([]);
  });

  it('normalizes domain names and refuses anything else', () => {
    expect(normalizeDomain(' Example.COM. ')).toBe('example.com');
    expect(normalizeDomain('sub.example.co.uk')).toBe('sub.example.co.uk');
    for (const bad of [
      '',
      'localhost',
      'exa mple.com',
      'http://x.com',
      '-a.com',
      1,
      null,
    ]) {
      expect(normalizeDomain(bad)).toBeNull();
    }
  });
});

describe('OrganizationAdminPortalService', () => {
  let prisma: ReturnType<typeof makePrisma>['prisma'];
  let tx: ReturnType<typeof makePrisma>['tx'];
  let events: { recordAdminEvent: jest.Mock };
  let organizations: {
    createInvitation: jest.Mock;
    revokeInvitation: jest.Mock;
    verifyDomain: jest.Mock;
    generateDomainVerificationToken: jest.Mock;
  };
  let service: OrganizationAdminPortalService;

  const ctx = (role: 'owner' | 'admin' = 'admin'): OrgAdminContext => ({
    realm,
    organization: orgA,
    role,
    actor: { id: 'actor-1', username: 'alice' },
    ipAddress: '203.0.113.7',
  });

  beforeEach(() => {
    ({ prisma, tx } = makePrisma());
    events = { recordAdminEvent: jest.fn().mockResolvedValue(undefined) };
    organizations = {
      createInvitation: jest.fn(),
      revokeInvitation: jest.fn().mockResolvedValue(undefined),
      verifyDomain: jest.fn(),
      generateDomainVerificationToken: jest
        .fn()
        .mockReturnValue('idenplane-domain-verification=abc'),
    };
    service = new OrganizationAdminPortalService(
      prisma as any,
      events as any,
      organizations as any,
    );
  });

  describe('access', () => {
    it('is refused while the realm has the portal off', async () => {
      await expect(
        service.access(
          { ...realm, orgAdminPortalEnabled: false },
          'actor-1',
          'org-a',
        ),
      ).resolves.toBeNull();
      expect(prisma.organizationMember.findFirst).not.toHaveBeenCalled();
    });

    it('asks for an owner or admin membership of that organization of that realm', async () => {
      prisma.organizationMember.findFirst.mockResolvedValue({
        role: 'owner',
        organization: orgA,
      });
      await expect(service.access(realm, 'actor-1', 'org-a')).resolves.toEqual({
        organization: orgA,
        role: 'owner',
      });
      expect(prisma.organizationMember.findFirst).toHaveBeenCalledWith({
        where: {
          userId: 'actor-1',
          role: { in: ['owner', 'admin'] },
          organization: { realmId: 'realm-1', slug: 'org-a', enabled: true },
        },
        include: { organization: true },
      });
    });

    it('is refused to a plain member, or for another organization', async () => {
      prisma.organizationMember.findFirst.mockResolvedValue(null);
      await expect(
        service.access(realm, 'actor-1', 'org-b'),
      ).resolves.toBeNull();
      await expect(
        service.access(realm, 'actor-1', ['org-a']),
      ).resolves.toBeNull();
    });
  });

  describe('changeRole', () => {
    it('locks the organization and changes a role within it, recorded with the actor', async () => {
      tx.organizationMember.findUnique
        .mockResolvedValueOnce({ role: 'admin' }) // the actor, now
        .mockResolvedValueOnce({ id: 'm-2', role: 'member' });
      const result = await service.changeRole(ctx(), 'user-2', 'admin');
      expect(result).toEqual({
        ok: true,
        message: serverText('msgOrgRoleChanged', 'bob'),
      });
      expect(tx.$queryRaw).toHaveBeenCalled();
      expect(tx.organizationMember.findUnique).toHaveBeenLastCalledWith({
        where: {
          organizationId_userId: { organizationId: 'org-a', userId: 'user-2' },
        },
      });
      expect(tx.organizationMember.update).toHaveBeenCalledWith({
        where: { id: 'm-2' },
        data: { role: 'admin' },
      });
      expect(events.recordAdminEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          realmId: 'realm-1',
          adminUserId: 'actor-1',
          resourceType: 'ORGANIZATION',
          resourcePath: 'organizations/org-a/members/user-2',
          ipAddress: '203.0.113.7',
          always: true,
          representation: expect.objectContaining({
            role: 'admin',
            previousRole: 'member',
            via: 'organization_admin_portal',
            actingUser: { id: 'actor-1', username: 'alice' },
          }),
        }),
      );
    });

    it('does not let an admin make an owner or change an owner', async () => {
      tx.organizationMember.findUnique
        .mockResolvedValueOnce({ role: 'admin' })
        .mockResolvedValueOnce({ id: 'm-2', role: 'member' });
      expect(await service.changeRole(ctx(), 'user-2', 'owner')).toEqual({
        ok: false,
        error: serverText('msgOrgRoleForbidden'),
      });
      tx.organizationMember.findUnique
        .mockResolvedValueOnce({ role: 'admin' })
        .mockResolvedValueOnce({ id: 'm-3', role: 'owner' });
      expect(await service.changeRole(ctx(), 'user-3', 'member')).toEqual({
        ok: false,
        error: serverText('msgOrgRoleForbidden'),
      });
      expect(tx.organizationMember.update).not.toHaveBeenCalled();
      expect(events.recordAdminEvent).not.toHaveBeenCalled();
    });

    it('keeps the last owner', async () => {
      tx.organizationMember.findUnique
        .mockResolvedValueOnce({ role: 'owner' })
        .mockResolvedValueOnce({ id: 'm-1', role: 'owner' });
      tx.organizationMember.count.mockResolvedValue(1);
      expect(
        await service.changeRole(ctx('owner'), 'actor-1', 'admin'),
      ).toEqual({
        ok: false,
        error: serverText('msgOrgLastOwner'),
      });
      expect(tx.organizationMember.count).toHaveBeenCalledWith({
        where: { organizationId: 'org-a', role: 'owner' },
      });
      expect(tx.organizationMember.update).not.toHaveBeenCalled();
    });

    it('lets an owner step down while another owner remains', async () => {
      tx.organizationMember.findUnique
        .mockResolvedValueOnce({ role: 'owner' })
        .mockResolvedValueOnce({ id: 'm-1', role: 'owner' });
      tx.organizationMember.count.mockResolvedValue(2);
      expect(
        (await service.changeRole(ctx('owner'), 'actor-1', 'admin')).ok,
      ).toBe(true);
      expect(tx.organizationMember.update).toHaveBeenCalled();
    });

    it('uses the actor’s role as it is now, not as the page loaded', async () => {
      tx.organizationMember.findUnique.mockResolvedValueOnce({
        role: 'member',
      });
      expect(await service.changeRole(ctx('owner'), 'user-2', 'admin')).toEqual(
        {
          ok: false,
          error: serverText('msgOrgAdminNotFound'),
        },
      );
    });

    it('refuses a member of another organization (not found in this one)', async () => {
      tx.organizationMember.findUnique
        .mockResolvedValueOnce({ role: 'owner' })
        .mockResolvedValueOnce(null);
      expect(
        await service.changeRole(ctx('owner'), 'user-of-b', 'admin'),
      ).toEqual({
        ok: false,
        error: serverText('msgOrgMemberNotFound'),
      });
    });

    it('refuses an unknown role', async () => {
      expect((await service.changeRole(ctx(), 'user-2', 'superuser')).ok).toBe(
        false,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('removeMember', () => {
    it('does not let an admin remove an owner', async () => {
      tx.organizationMember.findUnique
        .mockResolvedValueOnce({ role: 'admin' })
        .mockResolvedValueOnce({ id: 'm-3', role: 'owner' });
      expect(await service.removeMember(ctx(), 'user-3')).toEqual({
        ok: false,
        error: serverText('msgOrgRoleForbidden'),
      });
      expect(tx.organizationMember.delete).not.toHaveBeenCalled();
    });

    it('keeps the last owner', async () => {
      tx.organizationMember.findUnique
        .mockResolvedValueOnce({ role: 'owner' })
        .mockResolvedValueOnce({ id: 'm-1', role: 'owner' });
      tx.organizationMember.count.mockResolvedValue(1);
      expect((await service.removeMember(ctx('owner'), 'actor-1')).ok).toBe(
        false,
      );
      expect(tx.organizationMember.delete).not.toHaveBeenCalled();
    });

    it('removes a member and records it', async () => {
      tx.organizationMember.findUnique
        .mockResolvedValueOnce({ role: 'admin' })
        .mockResolvedValueOnce({ id: 'm-2', role: 'member' });
      expect(await service.removeMember(ctx(), 'user-2')).toEqual({
        ok: true,
        message: serverText('msgOrgMemberRemoved', 'bob'),
      });
      expect(tx.organizationMember.delete).toHaveBeenCalledWith({
        where: { id: 'm-2' },
      });
      expect(events.recordAdminEvent).toHaveBeenCalledWith(
        expect.objectContaining({ operationType: 'DELETE' }),
      );
    });
  });

  describe('invite', () => {
    it('sends an invitation for this organization and records it', async () => {
      organizations.createInvitation.mockResolvedValue({
        id: 'inv-1',
        emailSent: true,
      });
      expect(await service.invite(ctx(), ' New@Example.com ', 'admin')).toEqual(
        {
          ok: true,
          message: serverText('msgOrgInvitationSent', 'new@example.com'),
        },
      );
      expect(organizations.createInvitation).toHaveBeenCalledWith(
        realm,
        'org-a',
        { email: 'new@example.com', role: 'admin' },
      );
      expect(events.recordAdminEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          operationType: 'CREATE',
          resourcePath: 'organizations/org-a/invitations/inv-1',
        }),
      );
    });

    it('does not let an admin invite an owner', async () => {
      expect((await service.invite(ctx(), 'x@example.com', 'owner')).ok).toBe(
        false,
      );
      expect(organizations.createInvitation).not.toHaveBeenCalled();
    });

    it('refuses an invalid address, a member, and too many pending invitations', async () => {
      expect((await service.invite(ctx(), 'not-an-email', 'member')).ok).toBe(
        false,
      );
      prisma.user.findMany.mockResolvedValueOnce([{ id: 'user-2' }]);
      prisma.organizationMember.findFirst.mockResolvedValueOnce({ id: 'm-2' });
      expect(await service.invite(ctx(), 'bob@example.com', 'member')).toEqual({
        ok: false,
        error: serverText('msgOrgAlreadyMember', 'bob@example.com'),
      });
      prisma.organizationInvitation.count.mockResolvedValueOnce(50);
      expect(await service.invite(ctx(), 'c@example.com', 'member')).toEqual({
        ok: false,
        error: serverText('msgOrgTooManyInvitations'),
      });
      expect(organizations.createInvitation).not.toHaveBeenCalled();
    });

    it('takes back an invitation that could not be emailed', async () => {
      organizations.createInvitation.mockResolvedValue({
        id: 'inv-2',
        emailSent: false,
      });
      expect((await service.invite(ctx(), 'd@example.com', 'member')).ok).toBe(
        false,
      );
      expect(organizations.revokeInvitation).toHaveBeenCalledWith(
        realm,
        'org-a',
        'inv-2',
      );
    });
  });

  describe('revokeInvitation', () => {
    it('revokes in this organization only', async () => {
      expect((await service.revokeInvitation(ctx(), 'inv-1')).ok).toBe(true);
      expect(organizations.revokeInvitation).toHaveBeenCalledWith(
        realm,
        'org-a',
        'inv-1',
      );
    });

    it('answers not found for an invitation of another organization', async () => {
      organizations.revokeInvitation.mockRejectedValue(new NotFoundException());
      expect(await service.revokeInvitation(ctx(), 'inv-of-b')).toEqual({
        ok: false,
        error: serverText('msgOrgInvitationNotFound'),
      });
    });
  });

  describe('domains', () => {
    it('shows the TXT record of the organization', () => {
      expect(service.domainChallenge(orgA, 'b.example')).toEqual({
        domain: 'b.example',
        host: '_idenplane-challenge.b.example',
        value: 'idenplane-domain-verification=abc',
      });
      expect(
        organizations.generateDomainVerificationToken,
      ).toHaveBeenCalledWith('org-a', 'b.example');
    });

    it('verifies through DNS and records it', async () => {
      organizations.verifyDomain.mockResolvedValue({ verified: true });
      expect(await service.verifyDomain(ctx(), 'B.example')).toEqual({
        ok: true,
        message: serverText('msgOrgDomainVerified', 'b.example'),
      });
      expect(organizations.verifyDomain).toHaveBeenCalledWith(realm, 'org-a', {
        domain: 'b.example',
      });
      expect(events.recordAdminEvent).toHaveBeenCalled();
    });

    it('refuses a domain another organization of the realm verified', async () => {
      prisma.organization.findFirst.mockResolvedValue({ id: 'org-b' });
      expect(await service.verifyDomain(ctx(), 'taken.example')).toEqual({
        ok: false,
        error: serverText('msgOrgDomainTaken'),
      });
      expect(prisma.organization.findFirst).toHaveBeenCalledWith({
        where: {
          realmId: 'realm-1',
          id: { not: 'org-a' },
          verifiedDomains: { has: 'taken.example' },
        },
        select: { id: true },
      });
      expect(organizations.verifyDomain).not.toHaveBeenCalled();
    });

    it('says so when the record is not published', async () => {
      organizations.verifyDomain.mockRejectedValue(new BadRequestException());
      expect(await service.verifyDomain(ctx(), 'c.example')).toEqual({
        ok: false,
        error: serverText('msgOrgDomainNotVerified'),
      });
      expect(events.recordAdminEvent).not.toHaveBeenCalled();
    });

    it('removes a verified domain', async () => {
      expect((await service.removeDomain(ctx(), 'a.example')).ok).toBe(true);
      expect(prisma.organization.update).toHaveBeenCalledWith({
        where: { id: 'org-a' },
        data: { verifiedDomains: [] },
      });
      expect((await service.removeDomain(ctx(), 'other.example')).ok).toBe(
        false,
      );
    });
  });

  describe('settings', () => {
    it('saves the branding of this organization', async () => {
      const result = await service.updateSettings(ctx(), {
        displayName: ' Acme ',
        description: '',
        logoUrl: 'https://cdn.example/logo.png',
        primaryColor: '#2563eb',
      });
      expect(result.ok).toBe(true);
      expect(prisma.organization.update).toHaveBeenCalledWith({
        where: { id: 'org-a' },
        data: {
          displayName: 'Acme',
          description: null,
          logoUrl: 'https://cdn.example/logo.png',
          primaryColor: '#2563eb',
        },
      });
    });

    it('refuses a non-https logo, a bad color and markup', async () => {
      expect(
        (
          await service.updateSettings(ctx(), {
            logoUrl: 'javascript:alert(1)',
          })
        ).ok,
      ).toBe(false);
      expect(
        (await service.updateSettings(ctx(), { primaryColor: 'red' })).ok,
      ).toBe(false);
      expect(
        (await service.updateSettings(ctx(), { displayName: '<b>x</b>' })).ok,
      ).toBe(false);
      expect(prisma.organization.update).not.toHaveBeenCalled();
    });

    it('turns the second-factor requirement on and off', async () => {
      expect(await service.setRequireMfa(ctx(), true)).toEqual({
        ok: true,
        message: serverText('msgOrgMfaRequired'),
      });
      expect(prisma.organization.update).toHaveBeenCalledWith({
        where: { id: 'org-a' },
        data: { requireMfa: true },
      });
    });
  });
});
