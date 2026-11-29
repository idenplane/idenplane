import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { LeaderService } from '../cache/leader.service.js';
import { AccountDeletionService } from './account-deletion.service.js';

/** Deletions per batch, and batches per tick at most. */
const BATCH_SIZE = 25;
const MAX_BATCHES = 20;

/**
 * Carries out the account deletions users scheduled: once a deletion's grace
 * period has passed, the account is deleted. Nothing called
 * processScheduledDeletions before, so a scheduled deletion never happened.
 *
 * Runs every 15 minutes on the elected leader only (LeaderService).
 */
@Injectable()
export class AccountDeletionScheduler {
  private readonly logger = new Logger(AccountDeletionScheduler.name);

  constructor(
    private readonly deletions: AccountDeletionService,
    private readonly leader: LeaderService,
  ) {}

  @Interval(15 * 60_000)
  async processDueDeletions(): Promise<void> {
    if (!this.leader.isLeader()) return;
    try {
      for (let i = 0; i < MAX_BATCHES; i++) {
        const result =
          await this.deletions.processScheduledDeletions(BATCH_SIZE);
        // A short batch means nothing more is due. A batch with no success
        // is retried on the next tick, not in a loop.
        if (result.processedCount === 0) return;
        if (result.processedCount + result.errors.length < BATCH_SIZE) return;
      }
    } catch (err) {
      this.logger.error(
        `Scheduled account deletions failed: ${(err as Error).message}`,
      );
    }
  }
}
