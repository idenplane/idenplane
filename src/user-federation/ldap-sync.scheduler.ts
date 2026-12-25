import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { LeaderService } from '../cache/leader.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { syncTime } from './ldap-sync-lock.js';
import { LdapSyncService, SyncInProgressError } from './ldap-sync.service.js';

/**
 * Runs the periodic LDAP syncs: every `syncPeriod` seconds, a full sync
 * for providers with `syncMode` "full", a changed-users sync (entries
 * created or modified since the last successful sync) for "changed". A
 * provider is due `syncPeriod` seconds after its last sync attempt, so a
 * failing directory is retried once per period, not every tick.
 *
 * With leader election off, every instance checks the schedule. The
 * database checks it again when acquiring the shared provider lock,
 * including during a leader handover.
 */
@Injectable()
export class LdapSyncScheduler {
  private readonly logger = new Logger(LdapSyncScheduler.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly leader: LeaderService,
    private readonly ldapSync: LdapSyncService,
  ) {}

  @Interval(60_000)
  async tick(): Promise<void> {
    if (!this.leader.isLeader() || this.running) return;
    this.running = true;
    try {
      await this.runDue(await syncTime(this.prisma));
    } finally {
      this.running = false;
    }
  }

  /** Runs every provider due at `now`, one after the other. */
  async runDue(now: Date): Promise<void> {
    const federations = await this.prisma.userFederation.findMany({
      where: {
        enabled: true,
        importEnabled: true,
        syncMode: { in: ['full', 'changed'] },
        realm: { enabled: true },
      },
      include: { mappers: true, realm: { select: { name: true } } },
      orderBy: { lastSyncAt: { sort: 'asc', nulls: 'first' } },
    });
    for (const federation of federations) {
      const last = federation.lastSyncAt?.getTime();
      if (
        last !== undefined &&
        now.getTime() - last < federation.syncPeriod * 1000
      ) {
        continue;
      }
      try {
        await this.ldapSync.sync(
          federation,
          federation.syncMode === 'changed' ? 'changed' : 'full',
          'scheduled',
          { scheduledAt: now },
        );
      } catch (err) {
        // Recorded, logged and audited by the sync itself.
        if (err instanceof SyncInProgressError) continue;
        this.logger.debug(
          `Scheduled sync of '${federation.name}' failed: ${(err as Error).message}`,
        );
      }
    }
  }
}
