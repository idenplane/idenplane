import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service.js';
import { LeaderService } from '../cache/leader.service.js';
import {
  ADMIN_EVENT_PURGE_TASK,
  ADMIN_EVENT_PURGE_VERSION,
} from '../secrets-at-rest/admin-event-purge.service.js';
import {
  AdminEventChainStore,
  type ChainVerification,
} from './admin-event-chain.js';

/** How often the leader looks for admin events to chain. */
export const CHAIN_BACKFILL_INTERVAL_MS = 5 * 60_000;

/**
 * Keeps every realm's admin event chain (admin-event-chain.ts) complete:
 * numbers and hashes the rows written before the chain existed, and any an
 * older version writes during a rolling upgrade.
 *
 * - It runs after the application has started (every process; batches lock
 *   the realm's chain, so they share the work) and then every
 *   CHAIN_BACKFILL_INTERVAL_MS on the elected leader. No transaction spans
 *   more than CHAIN_BATCH rows, so a large table is never locked for long.
 * - It waits for the start-up purge of secrets recorded by older admin
 *   events (AdminEventPurgeService) to complete: that purge rewrites
 *   representations, which must happen before they are hashed.
 * - Until a realm's rows are all hashed, its new events are numbered at
 *   once and hashed by this backfill, so verify reports them as pending.
 */
@Injectable()
export class AdminEventChainService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(AdminEventChainService.name);
  readonly store: AdminEventChainStore;
  private running?: Promise<void>;
  private stopping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly leader: LeaderService,
  ) {
    this.store = new AdminEventChainStore(prisma);
    // Stop before the pool closes, as AdminEventPurgeService does.
    prisma.onBeforeDisconnect(() => this.onModuleDestroy());
  }

  onApplicationBootstrap(): void {
    void this.start();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    await this.running;
  }

  @Interval(CHAIN_BACKFILL_INTERVAL_MS)
  async tick(): Promise<void> {
    if (!this.leader.isLeader()) return;
    await this.start();
  }

  /** One backfill run, unless one is in progress or the process stops. */
  private start(): Promise<void> {
    if (this.stopping || this.running) return this.running ?? Promise.resolve();
    this.running = this.backfill(true)
      .then(
        () => undefined,
        (err: Error) => {
          this.logger.error(
            `Chaining admin events stopped (retried later): ${err.message}`,
          );
        },
      )
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  /**
   * Chains whatever is waiting, realm by realm. Returns false (and does
   * nothing) while the start-up purge has not completed.
   */
  async backfill(stragglers = false): Promise<boolean> {
    const purge = await this.prisma.maintenanceTask.findUnique({
      where: { id: ADMIN_EVENT_PURGE_TASK },
    });
    if (!purge || purge.completedVersion < ADMIN_EVENT_PURGE_VERSION) {
      return false;
    }
    for (const realmId of await this.store.realmsToSeal(stragglers)) {
      if (this.stopping) break;
      const { placed, sealed } = await this.store.seal(
        realmId,
        () => this.stopping,
      );
      if (sealed > 0 || placed > 0) {
        this.logger.log(
          `Chained ${sealed} admin event(s) of realm ${realmId} (${placed} older event(s) placed).`,
        );
      }
    }
    return true;
  }

  verify(realmId: string): Promise<ChainVerification> {
    return this.store.verify(realmId);
  }
}
