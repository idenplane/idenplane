import { LdapSyncScheduler } from './ldap-sync.scheduler.js';
import { SyncInProgressError } from './ldap-sync.service.js';
import { LdapOperationError } from './ldap.client.js';

describe('LdapSyncScheduler', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  let prisma: { $queryRaw: jest.Mock; userFederation: { findMany: jest.Mock } };
  let leader: { isLeader: jest.Mock };
  let ldapSync: { sync: jest.Mock };
  let scheduler: LdapSyncScheduler;

  const fed = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    name: id,
    syncMode: 'full',
    syncPeriod: 3600,
    lastSyncAt: null as Date | null,
    ...overrides,
  });

  beforeEach(() => {
    prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ now }]),
      userFederation: { findMany: jest.fn().mockResolvedValue([]) },
    };
    leader = { isLeader: jest.fn().mockReturnValue(true) };
    ldapSync = { sync: jest.fn().mockResolvedValue({}) };
    scheduler = new LdapSyncScheduler(
      prisma as never,
      leader as never,
      ldapSync as never,
    );
  });

  it('runs nothing on a process that is not the leader', async () => {
    leader.isLeader.mockReturnValue(false);
    await scheduler.tick();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.userFederation.findMany).not.toHaveBeenCalled();
  });

  it('looks only at enabled, importing providers with a scheduled mode', async () => {
    await scheduler.runDue(now);
    expect(prisma.userFederation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          enabled: true,
          importEnabled: true,
          syncMode: { in: ['full', 'changed'] },
          realm: { enabled: true },
        },
      }),
    );
  });

  it('syncs the providers whose period has elapsed, in their mode', async () => {
    const never = fed('never');
    const due = fed('due', {
      syncMode: 'changed',
      lastSyncAt: new Date(now.getTime() - 3600_000),
    });
    const notDue = fed('not-due', {
      lastSyncAt: new Date(now.getTime() - 3599_000),
    });
    prisma.userFederation.findMany.mockResolvedValue([never, due, notDue]);

    await scheduler.tick();

    expect(ldapSync.sync.mock.calls).toEqual([
      [never, 'full', 'scheduled', { scheduledAt: now }],
      [due, 'changed', 'scheduled', { scheduledAt: now }],
    ]);
  });

  it('goes on with the next provider when one fails', async () => {
    prisma.userFederation.findMany.mockResolvedValue([
      fed('a'),
      fed('b'),
      fed('c'),
    ]);
    ldapSync.sync
      .mockRejectedValueOnce(
        new LdapOperationError('bind', 'Invalid Credentials'),
      )
      .mockRejectedValueOnce(new SyncInProgressError())
      .mockResolvedValueOnce({});

    await expect(scheduler.runDue(now)).resolves.toBeUndefined();
    expect(ldapSync.sync).toHaveBeenCalledTimes(3);
  });

  it('does not start a tick while the previous one runs', async () => {
    await Promise.all([scheduler.tick(), scheduler.tick()]);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.userFederation.findMany).toHaveBeenCalledTimes(1);
  });
});
