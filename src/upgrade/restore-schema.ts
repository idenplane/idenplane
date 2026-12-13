import { execFile, spawn } from 'child_process';
import { once } from 'events';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { promisify } from 'util';
import {
  postgresToolKillSignal,
  postgresToolTimeout,
} from './postgres-tool-timeouts.js';
import { dropNewObjects, readRestoreInventory } from './restore-objects.js';

const exec = promisify(execFile);
const restoreLockReset = Buffer.from('SET lock_timeout = 0;');

/** Keep the transaction's lock timeout when pg_restore emits its prologue. */
async function* restoreSql(
  stream: AsyncIterable<Buffer>,
  lockTimeoutMs: number,
): AsyncGenerator<Buffer> {
  let header: Buffer | null = Buffer.alloc(0);
  for await (const chunk of stream) {
    if (header === null) {
      yield chunk;
      continue;
    }
    header = Buffer.concat([header, chunk]);
    const reset = header.indexOf(restoreLockReset);
    if (reset !== -1) {
      yield header.subarray(0, reset);
      yield Buffer.from(`SET LOCAL lock_timeout = '${lockTimeoutMs}ms';`);
      yield header.subarray(reset + restoreLockReset.length);
      header = null;
    } else if (header.length >= 65_536) {
      break;
    }
  }
  if (header !== null) {
    throw new Error(
      'Could not locate the lock timeout in the archive restore prologue.',
    );
  }
}

/** Remove new objects and restore the public schema objects atomically. */
export async function restoreSchema(
  pgRestore: string,
  psql: string,
  connectionArgs: string[],
  backupPath: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const { stdout: toc } = await exec(pgRestore, ['--list', backupPath], {
    timeout: postgresToolTimeout('PG_TOOLS_TIMEOUT_MS'),
    killSignal: postgresToolKillSignal,
    maxBuffer: 16 * 1024 * 1024,
    signal,
  });
  const inventory = readRestoreInventory(toc);
  const workDir = await mkdtemp(join(tmpdir(), 'idenplane-restore-'));
  try {
    const listPath = join(workDir, 'restore.list');
    // A dump can have a public SCHEMA item, for example if it was created
    // outside initdb. Never let --clean drop that schema.
    const selected = toc
      .split(/\r?\n/)
      .filter(
        (line) => !/^\d+;\s+\d+\s+\d+\s+SCHEMA - public(?: |$)/.test(line),
      );
    await writeFile(listPath, selected.join('\n'));
    await restoreArchive(
      pgRestore,
      psql,
      connectionArgs,
      backupPath,
      listPath,
      inventory,
      env,
      signal,
    );
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function restoreArchive(
  pgRestore: string,
  psql: string,
  connectionArgs: string[],
  backupPath: string,
  listPath: string,
  inventory: string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const timeout = postgresToolTimeout('PG_RESTORE_TIMEOUT_MS');
  const lockTimeout = postgresToolTimeout('PG_RESTORE_LOCK_TIMEOUT_MS');
  const archive = spawn(
    pgRestore,
    [
      '--clean',
      '--if-exists',
      '--no-owner',
      '--no-privileges',
      '--exit-on-error',
      '--schema=public',
      '--use-list',
      listPath,
      '--file=-',
      backupPath,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      signal,
      killSignal: postgresToolKillSignal,
    },
  );
  let stderr = '';
  archive.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-16_384);
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    archive.kill(postgresToolKillSignal);
  }, timeout);
  const restored = once(archive, 'close').then(([code, exitSignal]) => {
    if (timedOut) throw new Error(`pg_restore timed out after ${timeout} ms`);
    if (code !== 0) {
      throw new Error(
        stderr.trim() ||
          `pg_restore exited with ${exitSignal ?? `code ${code}`}`,
      );
    }
  });

  const sql = exec(
    psql,
    [
      ...connectionArgs,
      '-X',
      '--quiet',
      '--no-password',
      '--set=ON_ERROR_STOP=1',
      '--file=-',
    ],
    { env, timeout, signal, killSignal: postgresToolKillSignal },
  );
  const script = Readable.from(
    (async function* () {
      yield dropNewObjects(inventory, lockTimeout);
      try {
        yield* restoreSql(archive.stdout, lockTimeout);
      } catch (err) {
        // Prefer pg_restore's diagnostic if its prologue was incomplete.
        await restored;
        throw err;
      }
      // EOF without COMMIT rolls back if generation or execution failed.
      await restored;
      yield 'COMMIT;\n';
    })(),
  );
  const input = pipeline(script, sql.child.stdin!);
  try {
    await Promise.all([restored, sql, input]);
  } catch (err) {
    archive.kill(postgresToolKillSignal);
    // psql can close stdin before Node reports its exit. Let it finish and
    // report its SQL error instead of a pipe error. Its own timeout bounds this.
    const [, database] = await Promise.allSettled([restored, sql, input]);
    if (database.status === 'rejected') {
      const failure: unknown = database.reason;
      if (
        failure instanceof Error &&
        'stderr' in failure &&
        typeof failure.stderr === 'string' &&
        failure.stderr.trim()
      ) {
        throw new Error(failure.stderr.trim(), { cause: failure });
      }
      throw database.reason;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
