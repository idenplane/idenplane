import { ConflictException, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { hostname } from 'node:os';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  SecretsAtRestService,
  type ReencryptResult,
} from './secrets-at-rest.service.js';

/** The re-encryption job, as every instance reports it. */
export interface ReencryptJobState {
  status: 'idle' | 'running' | 'completed' | 'failed';
  dryRun?: boolean;
  batchSize?: number;
  startedBy?: string;
  startedAt?: string;
  finishedAt?: string;
  /** The instance (host and process) that runs or ran the job. */
  instance?: string;
  /** Where the job is: its phase, the last step done, transactions so far. */
  progress?: {
    phase: 'rewrite' | 'verify';
    step: string;
    transactions: number;
  };
  result?: ReencryptResult;
  error?: string;
}

export interface ReencryptJobOptions {
  dryRun: boolean;
  batchSize?: number;
  startedBy: string;
}

/** The one row that holds the job's state. */
const JOB_ID = 'current';
/** A running job writes its state at least this often (its heartbeat). */
export const HEARTBEAT_MS = 15_000;
/** Progress is written at most this often in between. */
const PROGRESS_WRITE_MS = 2_000;
/**
 * A running job whose state has not been written for this long belongs to
 * an instance that stopped: it is reported as failed, and may be started
 * again (anywhere).
 */
export const STALE_AFTER_MS = 2 * 60_000;

/** The state written to the database, as JSON. */
const asJson = (state: ReencryptJobState) =>
  state as unknown as Prisma.InputJsonValue;

/**
 * Runs SecretsAtRestService.reencrypt, one job at a time across every
 * instance, and keeps its progress and result in the database
 * (`secrets_reencrypt_jobs`), so that any instance (and the CLI,
 * `npm run secrets:reencrypt`) reports the same job.
 *
 * Starting takes the job row with a conditional write: a second start, on
 * this instance or another, is refused (409) while a job runs. A running
 * job writes its state at least every {@link HEARTBEAT_MS}; one that has
 * not for {@link STALE_AFTER_MS} (its instance stopped) is reported as
 * failed and can be started again. The work itself is resumable and safe
 * to run twice (every batch takes the sweep's advisory lock and rewrites a
 * value only if it did not change), so a job started again after a crash
 * goes on where the first one stopped.
 */
@Injectable()
export class SecretsReencryptService {
  private readonly logger = new Logger(SecretsReencryptService.name);
  private readonly instance = `${hostname()}:${process.pid}`;

  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretsAtRestService,
  ) {}

  /** The job's state, whichever instance runs it. */
  async status(): Promise<ReencryptJobState> {
    const row = await this.prisma.secretsReencryptJob.findUnique({
      where: { id: JOB_ID },
    });
    if (!row) return { status: 'idle' };
    const state = row.state as unknown as ReencryptJobState;
    if (
      state.status === 'running' &&
      Date.now() - row.heartbeatAt.getTime() > STALE_AFTER_MS
    ) {
      return {
        ...state,
        status: 'failed',
        error: `The instance running the job (${state.instance ?? 'unknown'}) stopped reporting at ${row.heartbeatAt.toISOString()}; start the job again to finish it.`,
      };
    }
    return state;
  }

  /** Starts a job in the background; 409 while one runs anywhere. */
  async start(options: ReencryptJobOptions): Promise<ReencryptJobState> {
    const state = await this.claim(options);
    void this.execute(state, options);
    return structuredClone(state);
  }

  /** Runs a job to its end (the CLI); 409 while one runs anywhere. */
  async run(options: ReencryptJobOptions): Promise<ReencryptJobState> {
    const state = await this.claim(options);
    await this.execute(state, options);
    return structuredClone(state);
  }

  /** Takes the job row for a new job, unless a live job holds it. */
  private async claim(
    options: ReencryptJobOptions,
  ): Promise<ReencryptJobState> {
    const now = new Date();
    const state: ReencryptJobState = {
      status: 'running',
      dryRun: options.dryRun,
      ...(options.batchSize ? { batchSize: options.batchSize } : {}),
      startedBy: options.startedBy,
      startedAt: now.toISOString(),
      instance: this.instance,
    };
    const data = { status: 'running', state: asJson(state), heartbeatAt: now };
    const { count } = await this.prisma.secretsReencryptJob.updateMany({
      where: {
        id: JOB_ID,
        OR: [
          { status: { not: 'running' } },
          { heartbeatAt: { lt: new Date(now.getTime() - STALE_AFTER_MS) } },
        ],
      },
      data,
    });
    if (count === 1) return state;
    try {
      await this.prisma.secretsReencryptJob.create({
        data: { id: JOB_ID, ...data },
      });
      return state;
    } catch (err) {
      // The row exists (a live job holds it), or another instance created
      // it a moment ago.
      if ((err as { code?: string }).code === 'P2002') this.refuse();
      const existing = await this.prisma.secretsReencryptJob.findUnique({
        where: { id: JOB_ID },
      });
      if (existing) this.refuse();
      throw err;
    }
  }

  private refuse(): never {
    throw new ConflictException(
      'A re-encryption job is already running (see GET /admin/secrets/reencrypt)',
    );
  }

  /** Runs the sweep, writing the state as it goes. Never throws. */
  private async execute(
    state: ReencryptJobState,
    options: ReencryptJobOptions,
  ): Promise<void> {
    this.logger.log(
      `Re-encryption of stored secrets started by ${options.startedBy}${options.dryRun ? ' (dry run)' : ''}`,
    );
    let lastWrite = Date.now();
    let writing: Promise<void> = Promise.resolve();
    const save = () => {
      lastWrite = Date.now();
      const snapshot = structuredClone(state);
      writing = writing.then(() => this.save(snapshot));
      return writing;
    };
    const heartbeat = setInterval(() => void save(), HEARTBEAT_MS);
    heartbeat.unref?.();
    let transactions = 0;
    try {
      const result = await this.secrets.reencrypt({
        dryRun: options.dryRun,
        batchSize: options.batchSize,
        onProgress: (phase, step) => {
          transactions++;
          state.progress = { phase, step, transactions };
          if (Date.now() - lastWrite >= PROGRESS_WRITE_MS) void save();
        },
      });
      state.finishedAt = new Date().toISOString();
      state.status = 'completed';
      state.result = result;
      const moved = Object.values(result.rewritten).reduce((a, b) => a + b, 0);
      const left = Object.values(result.remaining).reduce(
        (sum, counts) => sum + Object.values(counts).reduce((a, b) => a + b, 0),
        0,
      );
      this.logger.log(
        `Re-encryption ${options.dryRun ? 'dry run ' : ''}finished: ${moved} value(s) moved to key ${result.activeKeyId}, ${left} not under it${left > 0 ? `: ${JSON.stringify(result.remaining)}` : ''}`,
      );
    } catch (err) {
      state.finishedAt = new Date().toISOString();
      state.status = 'failed';
      state.error = (err as Error).message;
      this.logger.error(
        `Re-encryption failed: ${(err as Error).message}`,
        (err as Error).stack,
      );
    } finally {
      clearInterval(heartbeat);
    }
    await save();
  }

  /** Writes the job's state; a failed write is logged, not thrown. */
  private async save(state: ReencryptJobState): Promise<void> {
    try {
      await this.prisma.secretsReencryptJob.update({
        where: { id: JOB_ID },
        data: {
          status: state.status,
          state: asJson(state),
          heartbeatAt: new Date(),
        },
      });
    } catch (err) {
      this.logger.warn(
        `Could not record the re-encryption job's state: ${(err as Error).message}`,
      );
    }
  }
}
