import { ConflictException } from '@nestjs/common';
import type {
  ReencryptResult,
  SecretsAtRestService,
} from './secrets-at-rest.service.js';
import { SecretsReencryptService } from './secrets-reencrypt.service.js';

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

const settle = () => new Promise((r) => setImmediate(r));

describe('SecretsReencryptService', () => {
  it('runs one job in the background and keeps its progress and result', async () => {
    const sweep = controllable();
    const job = new SecretsReencryptService(sweep.secrets);
    expect(job.status()).toEqual({ status: 'idle' });

    const started = job.start({
      dryRun: false,
      batchSize: 500,
      startedBy: 'admin-1',
    });
    expect(started).toMatchObject({
      status: 'running',
      dryRun: false,
      batchSize: 500,
      startedBy: 'admin-1',
      progress: { phase: 'rewrite', step: 'configuration', transactions: 1 },
    });
    expect(sweep.reencrypt).toHaveBeenCalledWith(
      expect.objectContaining({ dryRun: false, batchSize: 500 }),
    );
    expect(() => job.start({ dryRun: true, startedBy: 'admin-2' })).toThrow(
      ConflictException,
    );

    sweep.finish(RESULT);
    await settle();
    const done = job.status();
    expect(done.status).toBe('completed');
    expect(done.result).toEqual(RESULT);
    expect(done.finishedAt).toBeDefined();
  });

  it('records a failure, and can start again after it', async () => {
    const sweep = controllable();
    const job = new SecretsReencryptService(sweep.secrets);
    job.start({ dryRun: true, startedBy: 'admin-1' });
    sweep.fail(new Error('database went away'));
    await settle();
    expect(job.status()).toMatchObject({
      status: 'failed',
      error: 'database went away',
    });
    expect(job.start({ dryRun: true, startedBy: 'admin-1' }).status).toBe(
      'running',
    );
  });

  it('hands out copies of its state', () => {
    const job = new SecretsReencryptService(controllable().secrets);
    job.start({ dryRun: true, startedBy: 'a' });
    const snapshot = job.status();
    snapshot.status = 'failed';
    expect(job.status().status).toBe('running');
  });
});
