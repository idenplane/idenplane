import { ConflictException, Injectable, Logger } from '@nestjs/common';
import {
  SecretsAtRestService,
  type ReencryptResult,
} from './secrets-at-rest.service.js';

/** The re-encryption job as this instance knows it. */
export interface ReencryptJobState {
  status: 'idle' | 'running' | 'completed' | 'failed';
  dryRun?: boolean;
  batchSize?: number;
  startedBy?: string;
  startedAt?: string;
  finishedAt?: string;
  /** Where the job is: its phase, the last step done, transactions so far. */
  progress?: {
    phase: 'rewrite' | 'verify';
    step: string;
    transactions: number;
  };
  result?: ReencryptResult;
  error?: string;
}

/**
 * Runs SecretsAtRestService.reencrypt in the background, one job at a time
 * per instance, and keeps its progress and result for the admin API.
 *
 * The state lives in this process: ask the instance that runs the job (the
 * result also goes to its log). Jobs on two instances at once are safe:
 * every batch takes the sweep's advisory lock and rewrites each value only
 * if it did not change, so each value is moved once.
 */
@Injectable()
export class SecretsReencryptService {
  private readonly logger = new Logger(SecretsReencryptService.name);
  private state: ReencryptJobState = { status: 'idle' };

  constructor(private readonly secrets: SecretsAtRestService) {}

  status(): ReencryptJobState {
    return structuredClone(this.state);
  }

  /** Start a job in the background; 409 while one runs here. */
  start(options: {
    dryRun: boolean;
    batchSize?: number;
    startedBy: string;
  }): ReencryptJobState {
    if (this.state.status === 'running') {
      throw new ConflictException(
        'A re-encryption job is already running on this instance',
      );
    }
    const state: ReencryptJobState = {
      status: 'running',
      dryRun: options.dryRun,
      ...(options.batchSize ? { batchSize: options.batchSize } : {}),
      startedBy: options.startedBy,
      startedAt: new Date().toISOString(),
    };
    this.state = state;
    this.logger.log(
      `Re-encryption of stored secrets started by ${options.startedBy}${options.dryRun ? ' (dry run)' : ''}`,
    );
    let transactions = 0;
    void this.secrets
      .reencrypt({
        dryRun: options.dryRun,
        batchSize: options.batchSize,
        onProgress: (phase, step) => {
          transactions++;
          state.progress = { phase, step, transactions };
        },
      })
      .then(
        (result) => {
          state.finishedAt = new Date().toISOString();
          state.status = 'completed';
          state.result = result;
          const moved = Object.values(result.rewritten).reduce(
            (a, b) => a + b,
            0,
          );
          const left = Object.values(result.remaining).reduce(
            (sum, counts) =>
              sum + Object.values(counts).reduce((a, b) => a + b, 0),
            0,
          );
          this.logger.log(
            `Re-encryption ${options.dryRun ? 'dry run ' : ''}finished: ${moved} value(s) moved to key ${result.activeKeyId}, ${left} not under it${left > 0 ? `: ${JSON.stringify(result.remaining)}` : ''}`,
          );
        },
        (err: unknown) => {
          state.finishedAt = new Date().toISOString();
          state.status = 'failed';
          state.error = (err as Error).message;
          this.logger.error(
            `Re-encryption failed: ${(err as Error).message}`,
            (err as Error).stack,
          );
        },
      );
    return this.status();
  }
}
