import { ConflictException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service.js';
import type {
  ReencryptResult,
  SecretsAtRestService,
} from './secrets-at-rest.service.js';
import {
  STALE_AFTER_MS,
  SecretsReencryptService,
} from './secrets-reencrypt.service.js';

const RESULT: ReencryptResult = {
  dryRun: false,
  activeKeyId: 'aaaaaaaa',
  rewritten: { realms: 2 },
  remaining: {},
  values: { realms: { active: 2 } },
  unreadable: [],
  keyCheckOnActiveKey: true,
};

/** A sweep service whose job finishes when the test says so. */
function controllable() {
  let finish!: (r: ReencryptResult) => void;
  let fail!: (e: Error) => void;
  const reencrypt = jest.fn(
    (options: {
      onProgress?: (phase: 'rewrite' | 'verify', step: string) => void;
    }) => {
      options.onProgress?.('rewrite', 'configuration');
      return new Promise<ReencryptResult>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
    },
  );
  return {
    secrets: { reencrypt } as unknown as SecretsAtRestService,
    reencrypt,
    finish: (r: ReencryptResult) => finish(r),
    fail: (e: Error) => fail(e),
  };
}

interface Row {
  id: string;
  status: string;
  state: unknown;
  heartbeatAt: Date;
}

/** The secrets_reencrypt_jobs table, shared like the real one. */
function table() {
  const rows = new Map<string, Row>();
  type Where = {
    id: string;
    OR?: Array<{
      status?: { not: string };
      heartbeatAt?: { lt: Date };
    }>;
  };
  const matches = (row: Row, where: Where) =>
    row.id === where.id &&
    (!where.OR ||
      where.OR.some(
        (c) =>
          (c.status && row.status !== c.status.not) ||
          (c.heartbeatAt && row.heartbeatAt < c.heartbeatAt.lt),
      ));
  const copy = (row: Row) => structuredClone(row);
  const model = {
    findUnique: jest.fn(({ where }: { where: { id: string } }) =>
      Promise.resolve(rows.has(where.id) ? copy(rows.get(where.id)!) : null),
    ),
    updateMany: jest.fn(
      ({ where, data }: { where: Where; data: Omit<Row, 'id'> }) => {
        const row = rows.get(where.id);
        if (!row || !matches(row, where)) return Promise.resolve({ count: 0 });
        rows.set(where.id, copy({ ...row, ...data }));
        return Promise.resolve({ count: 1 });
      },
    ),
    create: jest.fn(({ data }: { data: Row }) => {
      if (rows.has(data.id)) {
        return Promise.reject(
          Object.assign(new Error('Unique constraint'), { code: 'P2002' }),
        );
      }
      rows.set(data.id, copy(data));
      return Promise.resolve(copy(data));
    }),
    update: jest.fn(
      ({ where, data }: { where: { id: string }; data: Omit<Row, 'id'> }) => {
        const row = rows.get(where.id)!;
        rows.set(where.id, copy({ ...row, ...data }));
        return Promise.resolve(copy(rows.get(where.id)!));
      },
    ),
  };
  return {
    rows,
    prisma: { secretsReencryptJob: model } as unknown as PrismaService,
  };
}

const settle = () => new Promise((r) => setImmediate(r));

describe('SecretsReencryptService', () => {
  it('runs one job in the background and keeps its progress and result', async () => {
    const db = table();
    const sweep = controllable();
    const job = new SecretsReencryptService(db.prisma, sweep.secrets);
    expect(await job.status()).toEqual({ status: 'idle' });

    const started = await job.start({
      dryRun: false,
      batchSize: 500,
      startedBy: 'admin-1',
    });
    expect(started).toMatchObject({
      status: 'running',
      dryRun: false,
      batchSize: 500,
      startedBy: 'admin-1',
    });
    expect(started.instance).toMatch(/:\d+$/);
    expect(sweep.reencrypt).toHaveBeenCalledWith(
      expect.objectContaining({ dryRun: false, batchSize: 500 }),
    );
    await expect(
      job.start({ dryRun: true, startedBy: 'admin-2' }),
    ).rejects.toThrow(ConflictException);

    sweep.finish(RESULT);
    await settle();
    await settle();
    const done = await job.status();
    expect(done.status).toBe('completed');
    expect(done.result).toEqual(RESULT);
    expect(done.progress).toEqual({
      phase: 'rewrite',
      step: 'configuration',
      transactions: 1,
    });
    expect(done.finishedAt).toBeDefined();
  });

  it('reports the same job on every instance, and refuses a second one on any', async () => {
    const db = table();
    const sweep = controllable();
    const one = new SecretsReencryptService(db.prisma, sweep.secrets);
    const other = new SecretsReencryptService(
      db.prisma,
      controllable().secrets,
    );
    await one.start({ dryRun: true, startedBy: 'admin-1' });
    expect(await other.status()).toMatchObject({
      status: 'running',
      startedBy: 'admin-1',
    });
    await expect(
      other.start({ dryRun: true, startedBy: 'admin-2' }),
    ).rejects.toThrow(ConflictException);

    sweep.finish(RESULT);
    await settle();
    await settle();
    expect((await other.status()).status).toBe('completed');
    // Finished: another instance may start the next one.
    expect(
      (await other.start({ dryRun: true, startedBy: 'admin-2' })).startedBy,
    ).toBe('admin-2');
  });

  it('records a failure, and can start again after it', async () => {
    const db = table();
    const sweep = controllable();
    const job = new SecretsReencryptService(db.prisma, sweep.secrets);
    await job.start({ dryRun: true, startedBy: 'admin-1' });
    sweep.fail(new Error('database went away'));
    await settle();
    await settle();
    expect(await job.status()).toMatchObject({
      status: 'failed',
      error: 'database went away',
    });
    expect(
      (await job.start({ dryRun: true, startedBy: 'admin-1' })).status,
    ).toBe('running');
  });

  it('reports a job whose instance stopped as failed, and lets it start again', async () => {
    const db = table();
    const job = new SecretsReencryptService(db.prisma, controllable().secrets);
    await job.start({ dryRun: false, startedBy: 'admin-1' });
    // The instance died: its last heartbeat is old.
    const row = db.rows.get('current')!;
    row.heartbeatAt = new Date(Date.now() - STALE_AFTER_MS - 1_000);

    const state = await job.status();
    expect(state.status).toBe('failed');
    expect(state.error).toMatch(/stopped reporting/);
    const again = new SecretsReencryptService(
      db.prisma,
      controllable().secrets,
    );
    expect(
      (await again.start({ dryRun: false, startedBy: 'admin-2' })).startedBy,
    ).toBe('admin-2');
  });

  it('runs a job to its end for the CLI', async () => {
    const db = table();
    const secrets = {
      reencrypt: jest.fn().mockResolvedValue(RESULT),
    } as unknown as SecretsAtRestService;
    const job = new SecretsReencryptService(db.prisma, secrets);
    const done = await job.run({ dryRun: false, startedBy: 'cli' });
    expect(done).toMatchObject({ status: 'completed', result: RESULT });
    expect((await job.status()).status).toBe('completed');
  });

  it('records a failed CLI run as failed, without throwing', async () => {
    const db = table();
    const secrets = {
      reencrypt: jest.fn().mockRejectedValue(new Error('key missing')),
    } as unknown as SecretsAtRestService;
    const job = new SecretsReencryptService(db.prisma, secrets);
    const done = await job.run({ dryRun: false, startedBy: 'cli' });
    expect(done).toMatchObject({ status: 'failed', error: 'key missing' });
  });
});
