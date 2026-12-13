import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { OrganizationsService } from './organizations.service.js';
import { CryptoService } from '../crypto/crypto.service.js';
import {
  createMockPrismaService,
  MockPrismaService,
} from '../prisma/prisma.mock.js';
import type { Realm } from '@prisma/client';

// ─── Mock Node.js dns module ─────────────────────────────
const mockResolveTxt = jest.fn();
jest.mock('dns', () => ({
  promises: {
    resolveTxt: (...args: unknown[]) => mockResolveTxt(...args),
  },
}));

describe('OrganizationsService', () => {
  const crypto = new CryptoService();
  let service: OrganizationsService;
  let prisma: MockPrismaService;
  let emailService: {
    isConfigured: jest.Mock;
    sendEmail: jest.Mock;
  };
  let themeEmail: {
    localeFor: jest.Mock;
    renderEmail: jest.Mock;
    getSubject: jest.Mock;
  };

  const mockRealm: Realm = {
    id: 'realm-1',
    name: 'test-realm',
    displayName: 'Test Realm',
    enabled: true,
  } as Realm;

  const mockOrg = {
    id: 'org-1',
    realmId: 'realm-1',
    slug: 'acme-corp',
    name: 'Acme Corporation',
    displayName: null,
    description: null,
    enabled: true,
    logoUrl: null,
    primaryColor: null,
    requireMfa: false,
    verifiedDomains: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockMember = {
    id: 'member-1',
    organizationId: 'org-1',
    userId: 'user-1',
    role: 'member',
    joinedAt: new Date(),
  };

  const mockUser = {
    id: 'user-1',
    realmId: 'realm-1',
    email: 'alice@acme.com',
    emailVerified: true,
    username: 'alice',
  };

  const mockInvitation = {
    id: 'inv-1',
    organizationId: 'org-1',
    email: 'alice@acme.com',
    role: 'member',
    tokenHash: new CryptoService().sha256('test-token-abc'),
    expiresAt: new Date(Date.now() + 60_000),
    acceptedAt: null,
    createdAt: new Date(),
  };

  const mockSsoConnection = {
    id: 'sso-1',
    organizationId: 'org-1',
    type: 'oidc',
    name: 'Corporate OIDC',
    enabled: true,
    config: { issuer: 'https://idp.acme.com' },
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    emailService = {
      isConfigured: jest.fn().mockResolvedValue(true),
      sendEmail: jest.fn().mockResolvedValue(undefined),
    };
    themeEmail = {
      localeFor: jest.fn().mockResolvedValue('en'),
      renderEmail: jest.fn().mockReturnValue('<p>invitation</p>'),
      getSubject: jest.fn().mockReturnValue('You are invited'),
    };
    service = new OrganizationsService(
      prisma as any,
      crypto,
      emailService as any,
      themeEmail as any,
    );
    mockResolveTxt.mockReset();
  });

  // ─── create ──────────────────────────────────────────────

  describe('create', () => {
    it('should create an organization', async () => {
      prisma.organization.findUnique.mockResolvedValue(null);
      prisma.organization.create.mockResolvedValue(mockOrg);

      const result = await service.create(mockRealm, {
        slug: 'acme-corp',
        name: 'Acme Corporation',
      });

      expect(result).toEqual(mockOrg);
      expect(prisma.organization.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          realmId: 'realm-1',
          slug: 'acme-corp',
          name: 'Acme Corporation',
          enabled: true,
          requireMfa: false,
          verifiedDomains: [],
        }),
      });
    });

    it('should throw ConflictException when slug already exists', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);

      await expect(
        service.create(mockRealm, { slug: 'acme-corp', name: 'Acme' }),
      ).rejects.toThrow(ConflictException);
    });
  });

  // ─── findAll ─────────────────────────────────────────────

  describe('findAll', () => {
    it('should return all organizations in a realm', async () => {
      prisma.organization.findMany.mockResolvedValue([mockOrg]);

      const result = await service.findAll(mockRealm);

      expect(result).toEqual([mockOrg]);
      expect(prisma.organization.findMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1' },
        orderBy: { name: 'asc' },
      });
    });

    it('should return an empty array when no organizations exist', async () => {
      prisma.organization.findMany.mockResolvedValue([]);
      const result = await service.findAll(mockRealm);
      expect(result).toEqual([]);
    });
  });

  // ─── findOne ─────────────────────────────────────────────

  describe('findOne', () => {
    it('should return an organization by slug', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);

      const result = await service.findOne(mockRealm, 'acme-corp');

      expect(result).toEqual(mockOrg);
      expect(prisma.organization.findUnique).toHaveBeenCalledWith({
        where: { realmId_slug: { realmId: 'realm-1', slug: 'acme-corp' } },
      });
    });

    it('should throw NotFoundException when organization does not exist', async () => {
      prisma.organization.findUnique.mockResolvedValue(null);

      await expect(service.findOne(mockRealm, 'nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── update ──────────────────────────────────────────────

  describe('update', () => {
    it('should update an organization', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      const updated = { ...mockOrg, name: 'Acme Corp Updated' };
      prisma.organization.update.mockResolvedValue(updated);

      const result = await service.update(mockRealm, 'acme-corp', {
        name: 'Acme Corp Updated',
      });

      expect(result).toEqual(updated);
      expect(prisma.organization.update).toHaveBeenCalledWith({
        where: { realmId_slug: { realmId: 'realm-1', slug: 'acme-corp' } },
        data: expect.objectContaining({ name: 'Acme Corp Updated' }),
      });
    });

    it('should throw NotFoundException when organization does not exist', async () => {
      prisma.organization.findUnique.mockResolvedValue(null);

      await expect(
        service.update(mockRealm, 'ghost', { name: 'x' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── remove ──────────────────────────────────────────────

  describe('remove', () => {
    beforeEach(() => {
      prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
      prisma.identityProvider.deleteMany = jest.fn();
      prisma.organizationSsoConnection.findMany.mockResolvedValue([]);
    });

    it('should delete an organization', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organization.delete.mockResolvedValue(mockOrg);

      await service.remove(mockRealm, 'acme-corp');

      expect(prisma.organization.delete).toHaveBeenCalledWith({
        where: { realmId_slug: { realmId: 'realm-1', slug: 'acme-corp' } },
      });
      expect(prisma.identityProvider.deleteMany).not.toHaveBeenCalled();
    });

    it('deletes the identity providers the organization made in its admin portal', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationSsoConnection.findMany.mockResolvedValue([
        { identityProviderAlias: 'org-acme-corp' },
      ]);

      await service.remove(mockRealm, 'acme-corp');

      expect(prisma.organizationSsoConnection.findMany).toHaveBeenCalledWith({
        where: {
          organizationId: mockOrg.id,
          managedIdentityProvider: true,
          identityProviderAlias: { not: null },
        },
        select: { identityProviderAlias: true },
      });
      expect(prisma.identityProvider.deleteMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', alias: { in: ['org-acme-corp'] } },
      });
    });

    it('should throw NotFoundException when organization does not exist', async () => {
      prisma.organization.findUnique.mockResolvedValue(null);

      await expect(service.remove(mockRealm, 'ghost')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── addMember ───────────────────────────────────────────

  describe('addMember', () => {
    it('should add a user to an organization', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.user.findFirst.mockResolvedValue(mockUser);
      prisma.organizationMember.findUnique.mockResolvedValue(null);
      prisma.organizationMember.create.mockResolvedValue(mockMember);

      const result = await service.addMember(mockRealm, 'acme-corp', {
        userId: 'user-1',
        role: 'member',
      });

      expect(result).toEqual(mockMember);
      expect(prisma.organizationMember.create).toHaveBeenCalledWith({
        data: {
          organizationId: 'org-1',
          userId: 'user-1',
          role: 'member',
        },
      });
    });

    it('should throw NotFoundException when user does not exist in realm', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.addMember(mockRealm, 'acme-corp', { userId: 'ghost' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ConflictException when user is already a member', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.user.findFirst.mockResolvedValue(mockUser);
      prisma.organizationMember.findUnique.mockResolvedValue(mockMember);

      await expect(
        service.addMember(mockRealm, 'acme-corp', { userId: 'user-1' }),
      ).rejects.toThrow(ConflictException);
    });

    it('should default to member role when role not provided', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.user.findFirst.mockResolvedValue(mockUser);
      prisma.organizationMember.findUnique.mockResolvedValue(null);
      prisma.organizationMember.create.mockResolvedValue(mockMember);

      await service.addMember(mockRealm, 'acme-corp', { userId: 'user-1' });

      expect(prisma.organizationMember.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ role: 'member' }),
      });
    });
  });

  // ─── listMembers ─────────────────────────────────────────

  describe('listMembers', () => {
    it('loads member profiles in one realm-scoped query and keeps orphan rows', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      const orphan = { ...mockMember, id: 'orphan', userId: 'deleted-user' };
      const user = {
        id: mockMember.userId,
        username: 'alice',
        email: 'alice@example.com',
        firstName: 'Alice',
        lastName: null,
      };
      prisma.organizationMember.findMany.mockResolvedValue([mockMember, orphan]);
      prisma.user.findMany.mockResolvedValue([user]);

      const result = await service.listMembers(mockRealm, 'acme-corp');

      expect(result).toEqual([{ ...mockMember, user }, { ...orphan, user: null }]);
      expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.user.findMany).toHaveBeenCalledWith({
        where: { realmId: mockRealm.id, id: { in: [mockMember.userId, orphan.userId] } },
        select: { id: true, username: true, email: true, firstName: true, lastName: true },
      });
      expect(prisma.organizationMember.findMany).toHaveBeenCalledWith({
        where: { organizationId: 'org-1' },
        orderBy: { joinedAt: 'asc' },
      });
    });

    it('pages members after resolving the organization in the realm', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationMember.findMany.mockResolvedValue([]);

      await service.listMembers(mockRealm, 'acme-corp', { first: 2, max: 1 });

      expect(prisma.organizationMember.findMany).toHaveBeenCalledWith({
        where: { organizationId: 'org-1' },
        orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
        skip: 2,
        take: 1,
      });
    });
  });

  // ─── updateMemberRole ────────────────────────────────────

  describe('updateMemberRole', () => {
    it('should update the role of an existing member', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationMember.findUnique.mockResolvedValue(mockMember);
      const updated = { ...mockMember, role: 'admin' };
      prisma.organizationMember.update.mockResolvedValue(updated);

      const result = await service.updateMemberRole(
        mockRealm,
        'acme-corp',
        'user-1',
        {
          role: 'admin',
        },
      );

      expect(result).toEqual(updated);
      expect(prisma.organizationMember.update).toHaveBeenCalledWith({
        where: { id: 'member-1' },
        data: { role: 'admin' },
      });
    });

    it('should throw NotFoundException when member does not exist', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationMember.findUnique.mockResolvedValue(null);

      await expect(
        service.updateMemberRole(mockRealm, 'acme-corp', 'ghost', {
          role: 'admin',
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── removeMember ────────────────────────────────────────

  describe('removeMember', () => {
    it('should remove a member from an organization', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationMember.findUnique.mockResolvedValue(mockMember);
      prisma.organizationMember.delete.mockResolvedValue(mockMember);

      await service.removeMember(mockRealm, 'acme-corp', 'user-1');

      expect(prisma.organizationMember.delete).toHaveBeenCalledWith({
        where: { id: 'member-1' },
      });
    });

    it('should throw NotFoundException when member does not exist', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationMember.findUnique.mockResolvedValue(null);

      await expect(
        service.removeMember(mockRealm, 'acme-corp', 'ghost'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── createInvitation ────────────────────────────────────

  describe('createInvitation', () => {
    it('should create an invitation with a token and expiry', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.create.mockResolvedValue(mockInvitation);

      const result = await service.createInvitation(mockRealm, 'acme-corp', {
        email: 'bob@acme.com',
        role: 'member',
      });

      expect(result).toHaveProperty('token');
      expect(result).toHaveProperty('expiresAt');
      expect(typeof result.token).toBe('string');
      expect(prisma.organizationInvitation.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          organizationId: 'org-1',
          email: 'bob@acme.com',
          role: 'member',
        }),
      });
      const callArg =
        prisma.organizationInvitation.create.mock.calls[0][0].data;
      // Only the hash of the returned token is stored.
      expect(result.token).toMatch(/^[0-9a-f]{64}$/);
      expect(callArg.tokenHash).toBe(crypto.sha256(result.token));
      expect(callArg).not.toHaveProperty('token');
      expect(JSON.stringify(callArg)).not.toContain(result.token);
      expect(callArg.expiresAt).toBeInstanceOf(Date);
      expect(callArg.expiresAt.getTime()).toBeGreaterThan(Date.now());
    });

    it('should lowercase the invitation email', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.create.mockResolvedValue(mockInvitation);

      await service.createInvitation(mockRealm, 'acme-corp', {
        email: 'BOB@ACME.COM',
      });

      const callArg =
        prisma.organizationInvitation.create.mock.calls[0][0].data;
      expect(callArg.email).toBe('bob@acme.com');
    });

    it('emails the invited address a link to accept, with the theme template', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.create.mockResolvedValue(mockInvitation);

      const result = await service.createInvitation(mockRealm, 'acme-corp', {
        email: 'Bob@Acme.com',
        role: 'admin',
      });

      expect(result.id).toBe('inv-1');
      expect(result.emailSent).toBe(true);
      expect(result.acceptUrl).toMatch(
        new RegExp(
          `/realms/test-realm/account/organization-invitation\\?token=${result.token}$`,
        ),
      );
      expect(themeEmail.renderEmail).toHaveBeenCalledWith(
        mockRealm,
        'organization-invitation',
        {
          acceptUrl: result.acceptUrl,
          organizationName: 'Acme Corporation',
          role: 'admin',
        },
        'en',
      );
      expect(themeEmail.getSubject).toHaveBeenCalledWith(
        mockRealm,
        'orgInvitationSubject',
        'en',
      );
      expect(emailService.sendEmail).toHaveBeenCalledWith(
        'test-realm',
        'bob@acme.com',
        'You are invited',
        '<p>invitation</p>',
      );
    });

    it('creates the invitation without an email when the realm has none set up', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.create.mockResolvedValue(mockInvitation);
      emailService.isConfigured.mockResolvedValue(false);

      const result = await service.createInvitation(mockRealm, 'acme-corp', {
        email: 'bob@acme.com',
      });

      expect(result.emailSent).toBe(false);
      expect(result.token).toMatch(/^[0-9a-f]{64}$/);
      expect(emailService.sendEmail).not.toHaveBeenCalled();
    });

    it('still creates the invitation when sending fails', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.create.mockResolvedValue(mockInvitation);
      emailService.sendEmail.mockRejectedValue(new Error('smtp down'));

      const result = await service.createInvitation(mockRealm, 'acme-corp', {
        email: 'bob@acme.com',
      });

      expect(result.emailSent).toBe(false);
      expect(prisma.organizationInvitation.create).toHaveBeenCalled();
    });
  });

  // ─── revokeInvitation ────────────────────────────────────

  describe('revokeInvitation', () => {
    it('deletes a pending invitation of the organization', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.deleteMany.mockResolvedValue({ count: 1 });

      await expect(
        service.revokeInvitation(mockRealm, 'acme-corp', 'inv-1'),
      ).resolves.toBeUndefined();
      expect(prisma.organizationInvitation.deleteMany).toHaveBeenCalledWith({
        where: { id: 'inv-1', organizationId: 'org-1', acceptedAt: null },
      });
    });

    it('refuses an accepted invitation (409)', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.deleteMany.mockResolvedValue({ count: 0 });
      prisma.organizationInvitation.findFirst.mockResolvedValue({
        id: 'inv-1',
      });

      await expect(
        service.revokeInvitation(mockRealm, 'acme-corp', 'inv-1'),
      ).rejects.toThrow(ConflictException);
    });

    it('is a 404 for an invitation of another organization or none', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.deleteMany.mockResolvedValue({ count: 0 });
      prisma.organizationInvitation.findFirst.mockResolvedValue(null);

      await expect(
        service.revokeInvitation(mockRealm, 'acme-corp', 'inv-x'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── checkInvitation / acceptInvitationAsUser ────────────

  describe('the invited user accepting it themselves', () => {
    const found = (overrides: Record<string, unknown> = {}) => ({
      ...mockInvitation,
      organization: mockOrg,
      ...overrides,
    });
    const alice = {
      id: 'user-1',
      email: 'Alice@Acme.com',
      emailVerified: true,
    };

    it('is pending for the verified owner of the invited address', async () => {
      prisma.organizationInvitation.findUnique.mockResolvedValue(found());

      const check = await service.checkInvitation(
        mockRealm,
        'test-token-abc',
        alice,
      );
      expect(check.status).toBe('pending');
      expect(prisma.organizationInvitation.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: crypto.sha256('test-token-abc') },
        include: { organization: true },
      });
    });

    it.each([
      ['no such token', null, alice, 'invalid'],
      [
        'an organization of another realm',
        found({ organization: { ...mockOrg, realmId: 'realm-2' } }),
        alice,
        'invalid',
      ],
      [
        'a disabled organization',
        found({ organization: { ...mockOrg, enabled: false } }),
        alice,
        'invalid',
      ],
      [
        'a used invitation',
        found({ acceptedAt: new Date() }),
        alice,
        'accepted',
      ],
      [
        'an expired invitation',
        found({ expiresAt: new Date(Date.now() - 1000) }),
        alice,
        'expired',
      ],
      [
        'another address',
        found(),
        { ...alice, email: 'mallory@acme.com' },
        'wrong-email',
      ],
      [
        'a user without an address',
        found(),
        { ...alice, email: null },
        'wrong-email',
      ],
      [
        'an unverified address',
        found(),
        { ...alice, emailVerified: false },
        'unverified-email',
      ],
    ])('refuses %s', async (_case, row, user, status) => {
      prisma.organizationInvitation.findUnique.mockResolvedValue(row);
      await expect(
        service.checkInvitation(mockRealm, 'test-token-abc', user as any),
      ).resolves.toEqual({ status });
    });

    it('does not look up an empty or oversized token', async () => {
      for (const token of ['', 'x'.repeat(257)]) {
        await expect(
          service.checkInvitation(mockRealm, token, alice),
        ).resolves.toEqual({ status: 'invalid' });
      }
      expect(prisma.organizationInvitation.findUnique).not.toHaveBeenCalled();
    });

    it('accepts: claims the invitation and adds the member with its role', async () => {
      prisma.organizationInvitation.findUnique.mockResolvedValue(
        found({ role: 'admin' }),
      );
      prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
      prisma.organizationInvitation.updateMany.mockResolvedValue({ count: 1 });
      prisma.organizationMember.upsert.mockResolvedValue(mockMember);

      const result = await service.acceptInvitationAsUser(
        mockRealm,
        'test-token-abc',
        alice,
      );

      expect(result.status).toBe('pending');
      expect(prisma.organizationMember.upsert).toHaveBeenCalledWith({
        where: {
          organizationId_userId: { organizationId: 'org-1', userId: 'user-1' },
        },
        create: { organizationId: 'org-1', userId: 'user-1', role: 'admin' },
        update: {},
      });
    });

    it('reports a concurrent accept that got there first as used', async () => {
      prisma.organizationInvitation.findUnique.mockResolvedValue(found());
      prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
      prisma.organizationInvitation.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.acceptInvitationAsUser(mockRealm, 'test-token-abc', alice),
      ).resolves.toEqual({ status: 'accepted' });
      expect(prisma.organizationMember.upsert).not.toHaveBeenCalled();
    });

    it('adds nobody when the check fails', async () => {
      prisma.organizationInvitation.findUnique.mockResolvedValue(found());

      await expect(
        service.acceptInvitationAsUser(mockRealm, 'test-token-abc', {
          ...alice,
          email: 'mallory@acme.com',
        }),
      ).resolves.toEqual({ status: 'wrong-email' });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  // ─── acceptInvitation ────────────────────────────────────

  describe('acceptInvitation', () => {
    it('should accept a valid invitation and add member', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.findUnique.mockResolvedValue(
        mockInvitation,
      );
      prisma.user.findFirst.mockResolvedValue(mockUser);
      prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
      prisma.organizationInvitation.updateMany.mockResolvedValue({ count: 1 });
      prisma.organizationMember.upsert.mockResolvedValue(mockMember);

      const result = await service.acceptInvitation(
        mockRealm,
        'acme-corp',
        'test-token-abc',
        'user-1',
      );

      expect(result).toEqual(mockMember);
      expect(prisma.organizationInvitation.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: crypto.sha256('test-token-abc') },
      });
      // Claimed only if still unused and unexpired.
      expect(
        prisma.organizationInvitation.updateMany.mock.calls[0][0].where,
      ).toMatchObject({ id: 'inv-1', acceptedAt: null });
    });

    it('should throw GoneException when a concurrent accept claimed it first', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.findUnique.mockResolvedValue(
        mockInvitation,
      );
      prisma.user.findFirst.mockResolvedValue(mockUser);
      prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
      prisma.organizationInvitation.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.acceptInvitation(
          mockRealm,
          'acme-corp',
          'test-token-abc',
          'user-1',
        ),
      ).rejects.toThrow(GoneException);
      expect(prisma.organizationMember.upsert).not.toHaveBeenCalled();
    });

    it('should not look up an empty or oversized token', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      for (const token of ['', 'x'.repeat(257)]) {
        await expect(
          service.acceptInvitation(mockRealm, 'acme-corp', token, 'user-1'),
        ).rejects.toThrow(NotFoundException);
      }
      expect(prisma.organizationInvitation.findUnique).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when invitation does not exist', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.findUnique.mockResolvedValue(null);

      await expect(
        service.acceptInvitation(mockRealm, 'acme-corp', 'bad-token', 'user-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw GoneException when invitation has already been accepted', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.findUnique.mockResolvedValue({
        ...mockInvitation,
        acceptedAt: new Date(),
      });

      await expect(
        service.acceptInvitation(
          mockRealm,
          'acme-corp',
          'test-token-abc',
          'user-1',
        ),
      ).rejects.toThrow(GoneException);
    });

    it('should throw GoneException when invitation has expired', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.findUnique.mockResolvedValue({
        ...mockInvitation,
        expiresAt: new Date(Date.now() - 1000),
      });

      await expect(
        service.acceptInvitation(
          mockRealm,
          'acme-corp',
          'test-token-abc',
          'user-1',
        ),
      ).rejects.toThrow(GoneException);
    });

    it('should throw NotFoundException when invitation belongs to a different organization', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.findUnique.mockResolvedValue({
        ...mockInvitation,
        organizationId: 'other-org',
      });

      await expect(
        service.acceptInvitation(
          mockRealm,
          'acme-corp',
          'test-token-abc',
          'user-1',
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException when no user exists for the invited email', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationInvitation.findUnique.mockResolvedValue(
        mockInvitation,
      );
      prisma.user.findFirst.mockResolvedValue(null);

      await expect(
        service.acceptInvitation(
          mockRealm,
          'acme-corp',
          'test-token-abc',
          'ghost',
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // ─── Domain verification token ────────────────────────────

  describe('generateDomainVerificationToken', () => {
    it('should generate a consistent, prefixed token', () => {
      const token = service.generateDomainVerificationToken(
        'org-1',
        'acme.com',
      );
      expect(token.startsWith('idenplane-domain-verification=')).toBe(true);
    });

    it('should be deterministic for the same inputs', () => {
      const t1 = service.generateDomainVerificationToken('org-1', 'acme.com');
      const t2 = service.generateDomainVerificationToken('org-1', 'acme.com');
      expect(t1).toBe(t2);
    });

    it('should differ for different orgs', () => {
      const t1 = service.generateDomainVerificationToken('org-1', 'acme.com');
      const t2 = service.generateDomainVerificationToken('org-2', 'acme.com');
      expect(t1).not.toBe(t2);
    });

    it('should differ for different domains', () => {
      const t1 = service.generateDomainVerificationToken('org-1', 'acme.com');
      const t2 = service.generateDomainVerificationToken('org-1', 'rival.com');
      expect(t1).not.toBe(t2);
    });
  });

  // ─── initiateDomainVerification ──────────────────────────

  describe('initiateDomainVerification', () => {
    it('should return TXT record instructions', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);

      const result = await service.initiateDomainVerification(
        mockRealm,
        'acme-corp',
        { domain: 'acme.com' },
      );

      expect(result.domain).toBe('acme.com');
      expect(result.txtRecord).toBe('_idenplane-challenge.acme.com');
      expect(result.txtValue).toContain('idenplane-domain-verification=');
    });

    it('should lowercase the domain', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);

      const result = await service.initiateDomainVerification(
        mockRealm,
        'acme-corp',
        { domain: 'ACME.COM' },
      );

      expect(result.domain).toBe('acme.com');
    });
  });

  // ─── verifyDomain ────────────────────────────────────────

  describe('verifyDomain', () => {
    it('should mark domain as verified when TXT record matches', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      const expectedTxt = service.generateDomainVerificationToken(
        'org-1',
        'acme.com',
      );

      mockResolveTxt.mockResolvedValue([[expectedTxt]]);

      prisma.organization.update.mockResolvedValue({
        ...mockOrg,
        verifiedDomains: ['acme.com'],
      });

      const result = await service.verifyDomain(mockRealm, 'acme-corp', {
        domain: 'acme.com',
      });

      expect(result.verified).toBe(true);
      expect(prisma.organization.update).toHaveBeenCalledWith({
        where: { id: 'org-1' },
        data: { verifiedDomains: { push: 'acme.com' } },
      });
    });

    it('should return alreadyVerified true when domain is already in verifiedDomains', async () => {
      prisma.organization.findUnique.mockResolvedValue({
        ...mockOrg,
        verifiedDomains: ['acme.com'],
      });

      const result = await service.verifyDomain(mockRealm, 'acme-corp', {
        domain: 'acme.com',
      });

      expect(result.alreadyVerified).toBe(true);
      expect(prisma.organization.update).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when DNS lookup fails', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      mockResolveTxt.mockRejectedValue(new Error('NXDOMAIN'));

      await expect(
        service.verifyDomain(mockRealm, 'acme-corp', { domain: 'acme.com' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when TXT value does not match', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      mockResolveTxt.mockResolvedValue([['wrong-value']]);

      await expect(
        service.verifyDomain(mockRealm, 'acme-corp', { domain: 'acme.com' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ─── SSO Connections ─────────────────────────────────────

  describe('createSsoConnection', () => {
    it('should create an SSO connection', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationSsoConnection.create.mockResolvedValue(
        mockSsoConnection,
      );

      const result = await service.createSsoConnection(mockRealm, 'acme-corp', {
        type: 'oidc',
        name: 'Corporate OIDC',
        config: { issuer: 'https://idp.acme.com' },
      });

      expect(result).toEqual(mockSsoConnection);
      expect(prisma.organizationSsoConnection.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          organizationId: 'org-1',
          type: 'oidc',
          name: 'Corporate OIDC',
          enabled: true,
        }),
      });
    });
  });

  describe('SSO connection identity provider', () => {
    it('links a connection to an identity provider of the realm', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.identityProvider.findUnique.mockResolvedValue({ id: 'idp-1' });
      prisma.organizationSsoConnection.create.mockResolvedValue(
        mockSsoConnection,
      );

      await service.createSsoConnection(mockRealm, 'acme-corp', {
        type: 'oidc',
        name: 'Corporate OIDC',
        config: {},
        identityProviderAlias: 'acme-okta',
      });

      expect(prisma.identityProvider.findUnique).toHaveBeenCalledWith({
        where: { realmId_alias: { realmId: 'realm-1', alias: 'acme-okta' } },
        select: { id: true },
      });
      expect(prisma.organizationSsoConnection.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ identityProviderAlias: 'acme-okta' }),
      });
    });

    it('refuses an identity provider the realm does not have', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.identityProvider.findUnique.mockResolvedValue(null);

      await expect(
        service.createSsoConnection(mockRealm, 'acme-corp', {
          type: 'oidc',
          name: 'Corporate OIDC',
          config: {},
          identityProviderAlias: 'elsewhere',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.organizationSsoConnection.create).not.toHaveBeenCalled();

      prisma.organizationSsoConnection.findFirst.mockResolvedValue(
        mockSsoConnection,
      );
      await expect(
        service.updateSsoConnection(mockRealm, 'acme-corp', 'sso-1', {
          identityProviderAlias: 'elsewhere',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.organizationSsoConnection.update).not.toHaveBeenCalled();
    });

    it('unlinks with null without a lookup', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationSsoConnection.findFirst.mockResolvedValue(
        mockSsoConnection,
      );
      prisma.organizationSsoConnection.update.mockResolvedValue(
        mockSsoConnection,
      );

      await service.updateSsoConnection(mockRealm, 'acme-corp', 'sso-1', {
        identityProviderAlias: null,
      });

      expect(prisma.identityProvider.findUnique).not.toHaveBeenCalled();
      expect(prisma.organizationSsoConnection.update).toHaveBeenCalledWith({
        where: { id: 'sso-1' },
        data: expect.objectContaining({ identityProviderAlias: null }),
      });
    });
  });

  describe('home-realm settings', () => {
    it('are off for a new organization unless asked for', async () => {
      prisma.organization.findUnique.mockResolvedValue(null);
      prisma.organization.create.mockResolvedValue(mockOrg);

      await service.create(mockRealm, { slug: 'acme-corp', name: 'Acme' });
      expect(prisma.organization.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          ssoRedirectByEmailDomain: false,
          autoAssignMembers: false,
        }),
      });
    });

    it('are saved by create and update', async () => {
      prisma.organization.findUnique.mockResolvedValue(null);
      prisma.organization.create.mockResolvedValue(mockOrg);
      await service.create(mockRealm, {
        slug: 'acme-corp',
        name: 'Acme',
        ssoRedirectByEmailDomain: true,
        autoAssignMembers: true,
      });
      expect(prisma.organization.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          ssoRedirectByEmailDomain: true,
          autoAssignMembers: true,
        }),
      });

      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organization.update.mockResolvedValue(mockOrg);
      await service.update(mockRealm, 'acme-corp', {
        ssoRedirectByEmailDomain: false,
      });
      expect(prisma.organization.update).toHaveBeenCalledWith({
        where: { realmId_slug: { realmId: 'realm-1', slug: 'acme-corp' } },
        data: expect.objectContaining({
          ssoRedirectByEmailDomain: false,
          autoAssignMembers: undefined,
        }),
      });
    });
  });

  describe('listSsoConnections', () => {
    it('should list SSO connections for an organization', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationSsoConnection.findMany.mockResolvedValue([
        mockSsoConnection,
      ]);

      const result = await service.listSsoConnections(mockRealm, 'acme-corp');

      expect(result).toEqual([mockSsoConnection]);
    });
  });

  describe('getSsoConnection', () => {
    it('should return an SSO connection by id', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationSsoConnection.findFirst.mockResolvedValue(
        mockSsoConnection,
      );

      const result = await service.getSsoConnection(
        mockRealm,
        'acme-corp',
        'sso-1',
      );

      expect(result).toEqual(mockSsoConnection);
    });

    it('should throw NotFoundException when connection does not exist', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationSsoConnection.findFirst.mockResolvedValue(null);

      await expect(
        service.getSsoConnection(mockRealm, 'acme-corp', 'ghost'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('updateSsoConnection', () => {
    it('should update an SSO connection', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationSsoConnection.findFirst.mockResolvedValue(
        mockSsoConnection,
      );
      const updated = { ...mockSsoConnection, name: 'Updated Name' };
      prisma.organizationSsoConnection.update.mockResolvedValue(updated);

      const result = await service.updateSsoConnection(
        mockRealm,
        'acme-corp',
        'sso-1',
        { name: 'Updated Name' },
      );

      expect(result).toEqual(updated);
      expect(prisma.organizationSsoConnection.update).toHaveBeenCalledWith({
        where: { id: 'sso-1' },
        data: expect.objectContaining({ name: 'Updated Name' }),
      });
    });
  });

  describe('deleteSsoConnection', () => {
    beforeEach(() => {
      prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
      prisma.identityProvider.deleteMany = jest.fn();
    });

    it('deletes a portal-made connection with its identity provider', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationSsoConnection.findFirst.mockResolvedValue({
        ...mockSsoConnection,
        managedIdentityProvider: true,
        identityProviderAlias: 'org-acme-corp',
      });

      await service.deleteSsoConnection(mockRealm, 'acme-corp', 'sso-1');

      expect(prisma.identityProvider.deleteMany).toHaveBeenCalledWith({
        where: { realmId: 'realm-1', alias: { in: ['org-acme-corp'] } },
      });
      expect(prisma.organizationSsoConnection.delete).toHaveBeenCalledWith({
        where: { id: 'sso-1' },
      });
    });

    it('should delete an SSO connection', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationSsoConnection.findFirst.mockResolvedValue(
        mockSsoConnection,
      );
      prisma.organizationSsoConnection.delete.mockResolvedValue(
        mockSsoConnection,
      );

      await service.deleteSsoConnection(mockRealm, 'acme-corp', 'sso-1');

      expect(prisma.organizationSsoConnection.delete).toHaveBeenCalledWith({
        where: { id: 'sso-1' },
      });
    });

    it('should throw NotFoundException when connection does not exist', async () => {
      prisma.organization.findUnique.mockResolvedValue(mockOrg);
      prisma.organizationSsoConnection.findFirst.mockResolvedValue(null);

      await expect(
        service.deleteSsoConnection(mockRealm, 'acme-corp', 'ghost'),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
