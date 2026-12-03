import { AccountDeletionService } from './account-deletion.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';
import { LdapOperationError } from '../user-federation/ldap.client.js';

describe('AccountDeletionService with a provider that syncs registrations', () => {
  let prisma: MockPrismaService;
  let ldapWrite: { deleteEntry: jest.Mock };
  let service: AccountDeletionService;

  const user = {
    id: 'user-1',
    username: 'jdoe',
    realmId: 'realm-1',
    federationLink: 'fed-1',
    federationExternalId: 'uuid-1',
  };

  beforeEach(() => {
    prisma = createMockPrismaService();
    ldapWrite = { deleteEntry: jest.fn().mockResolvedValue(true) };
    service = new AccountDeletionService(prisma as any, ldapWrite as any);
    prisma.pendingDeletion.findMany.mockResolvedValue([
      {
        id: 'del-1',
        userId: 'user-1',
        status: 'pending',
        scheduledAt: new Date(Date.now() - 1000),
        user,
      },
    ]);
    prisma.pendingDeletion.updateMany.mockResolvedValue({ count: 1 });
    prisma.pendingDeletion.update.mockResolvedValue({});
    prisma.user.delete.mockResolvedValue({});
  });

  it('deletes the LDAP entry before the user', async () => {
    await expect(service.processScheduledDeletions()).resolves.toEqual({
      processedCount: 1,
      errors: [],
    });
    expect(ldapWrite.deleteEntry).toHaveBeenCalledWith(user);
    expect(ldapWrite.deleteEntry.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.user.delete.mock.invocationCallOrder[0],
    );
  });

  it('keeps the user, to retry, when LDAP refuses', async () => {
    ldapWrite.deleteEntry.mockRejectedValue(
      new LdapOperationError('delete', 'busy (LDAP result 51)', 51),
    );
    const result = await service.processScheduledDeletions();
    expect(result.processedCount).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(prisma.user.delete).not.toHaveBeenCalled();
    expect(prisma.pendingDeletion.update).toHaveBeenCalledWith({
      where: { id: 'del-1' },
      data: { status: 'pending' },
    });
  });

  it('leaves a local user to the database alone', async () => {
    prisma.pendingDeletion.findMany.mockResolvedValue([
      {
        id: 'del-2',
        userId: 'user-2',
        status: 'pending',
        scheduledAt: new Date(Date.now() - 1000),
        user: { ...user, id: 'user-2', federationLink: null },
      },
    ]);
    await service.processScheduledDeletions();
    expect(ldapWrite.deleteEntry).not.toHaveBeenCalled();
    expect(prisma.user.delete).toHaveBeenCalledWith({
      where: { id: 'user-2' },
    });
  });
});
