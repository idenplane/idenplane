import type { UserFederation } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { SyncMode, SyncTrigger } from './ldap-sync.service.js';

const LEASE_MS = 60 * 60_000;
const HEARTBEAT_MS = 5 * 60_000;

/** Lease age and scheduled attempts use one clock across replicas. */
export async function syncTime(prisma: PrismaService): Promise<Date> {
  const [row] = await prisma.$queryRaw<{ now: Date }[]>`
    SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now
  `;
  return row.now;
}

/**
 * syncStartedAt is the start of the current lease. Its exact millisecond
 * value is the owner token. A takeover must write a value at least one
 * lease newer. Only a successful conditional update advances our token.
 * Keep the original start separately for the next changed-users search.
 */
export class LdapSyncLock {
  private token: Date;
  private readonly timer: NodeJS.Timeout;
  private renewing?: Promise<void>;

  private constructor(
    private readonly prisma: PrismaService,
    private readonly id: string,
    private readonly startedAt: Date,
    private expiresAt: number,
  ) {
    this.token = startedAt;
    this.timer = setInterval(() => {
      this.renewing ??= this.renew().finally(() => {
        this.renewing = undefined;
      });
    }, HEARTBEAT_MS);
    this.timer.unref();
  }

  static async acquire(
    prisma: PrismaService,
    federation: UserFederation,
    mode: SyncMode,
    trigger: SyncTrigger,
    scheduledAt?: Date,
  ): Promise<LdapSyncLock | null> {
    // Start the local deadline before the round trip, so a delayed response
    // never gives this process extra time to work on an expired lease.
    const expiresAt = performance.now() + LEASE_MS;
    const now = await syncTime(prisma);
    const { id, syncPeriod, lastSyncAt } = federation;
    const dueBefore = (scheduledAt ?? now).getTime() - syncPeriod * 1000;
    const { count } = await prisma.userFederation.updateMany({
      where: {
        id,
        OR: [
          { syncStartedAt: null },
          { syncStartedAt: { lte: new Date(now.getTime() - LEASE_MS) } },
        ],
        // Reject a stale scheduler snapshot, including a changed period or
        // a run completed by another leader while this one was waiting.
        ...(trigger === 'scheduled' && {
          enabled: true,
          realm: { enabled: true },
          importEnabled: true,
          syncMode: mode,
          syncPeriod,
          lastSyncAt: lastSyncAt
            ? { equals: lastSyncAt, lte: new Date(dueBefore) }
            : null,
        }),
      },
      data: { syncStartedAt: now },
    });
    return count ? new LdapSyncLock(prisma, id, now, expiresAt) : null;
  }

  /** Also stop a suspended worker that resumes before its timer runs. */
  assertHeld(): void {
    if (performance.now() >= this.expiresAt) {
      throw new Error('LDAP sync lock lost');
    }
  }

  private async leaseTime(): Promise<Date> {
    const now = await syncTime(this.prisma);
    this.assertHeld();
    const age = now.getTime() - this.token.getTime();
    if (age < 0 || age >= LEASE_MS) throw new Error('LDAP sync lock lost');
    return now;
  }

  private async renew(): Promise<void> {
    try {
      const expiresAt = performance.now() + LEASE_MS;
      const now = await this.leaseTime();
      const { count } = await this.prisma.userFederation.updateMany({
        where: { id: this.id, syncStartedAt: this.token },
        data: { syncStartedAt: now },
      });
      if (count) {
        this.token = now;
        this.expiresAt = expiresAt;
        return;
      }
    } catch {
      // A failed write may have committed. Stop using the uncertain token.
    }
    clearInterval(this.timer);
    this.expiresAt = 0;
  }

  async finish(ok: boolean, message: string): Promise<void> {
    clearInterval(this.timer);
    // A heartbeat already sent to the database may rotate the token.
    await this.renewing;
    this.assertHeld();
    const lastSyncAt = await this.leaseTime();
    const { count } = await this.prisma.userFederation.updateMany({
      where: { id: this.id, syncStartedAt: this.token },
      data: {
        lastSyncAt,
        lastSyncOk: ok,
        lastSyncStatus: message,
        ...(ok && { lastSuccessfulSyncAt: this.startedAt }),
        syncStartedAt: null,
      },
    });
    if (!count) throw new Error('LDAP sync lock lost');
  }
}
