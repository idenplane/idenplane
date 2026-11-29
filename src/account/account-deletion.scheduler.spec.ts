import { AccountDeletionScheduler } from './account-deletion.scheduler.js';
import { AccountDeletionService } from './account-deletion.service.js';
import {
  createMockPrismaService,
  type MockPrismaService,
} from '../prisma/prisma.mock.js';

describe('AccountDeletionScheduler', () => {
  let prisma: MockPrismaService;
  let leader: { isLeader: jest.Mock };
  let scheduler: AccountDeletionScheduler;

  const due = (id: string) => ({
    id,
    userId: `user-${id}`,
    status: 'pending',
    scheduledAt: new Date(Date.now() - 1000),
    user: { id: `user-${id}`, username: `u${id}`, realmId: 'realm-1' },
  });

  beforeEach(() => {
    prisma = createMockPrismaService();
    leader = { isLeader: jest.fn().mockReturnValue(true) };
    scheduler = new AccountDeletionScheduler(
      new AccountDeletionService(prisma as any),
      leader as any,
    );
    prisma.pendingDeletion.updateMany.mockResolvedValue({ count: 1 });
    prisma.pendingDeletion.update.mockResolvedValue({});
    prisma.user.delete.mockResolvedValue({});
  });

  it('deletes the users whose grace period has passed', async () => {
    prisma.pendingDeletion.findMany
      .mockResolvedValueOnce([due('1'), due('2')])
      .mockResolvedValue([]);

    await scheduler.processDueDeletions();

    expect(prisma.pendingDeletion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'pending', scheduledAt: { lte: expect.any(Date) } },
      }),
    );
    expect(prisma.user.delete).toHaveBeenCalledWith({
      where: { id: 'user-1' },
    });
    expect(prisma.user.delete).toHaveBeenCalledWith({
      where: { id: 'user-2' },
    });
    expect(prisma.pendingDeletion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: '1' },
        data: expect.objectContaining({ status: 'completed' }),
      }),
    );
  });

  it('does nothing on an instance that is not the leader', async () => {
    leader.isLeader.mockReturnValue(false);
    await scheduler.processDueDeletions();
    expect(prisma.pendingDeletion.findMany).not.toHaveBeenCalled();
  });

  it('skips a deletion another caller already claimed', async () => {
    prisma.pendingDeletion.findMany.mockResolvedValueOnce([due('1')]);
    prisma.pendingDeletion.updateMany.mockResolvedValue({ count: 0 });

    await scheduler.processDueDeletions();

    expect(prisma.pendingDeletion.updateMany).toHaveBeenCalledWith({
      where: { id: '1', status: 'pending' },
      data: { status: 'processing' },
    });
    expect(prisma.user.delete).not.toHaveBeenCalled();
  });

  it('keeps going while full batches come back, and stops on a short one', async () => {
    const full = Array.from({ length: 25 }, (_, i) => due(String(i)));
    prisma.pendingDeletion.findMany
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce([due('x')])
      .mockResolvedValue([]);

    await scheduler.processDueDeletions();

    expect(prisma.pendingDeletion.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.user.delete).toHaveBeenCalledTimes(26);
  });
});
