import { execFile, spawn } from 'child_process';
import { once } from 'events';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { promisify } from 'util';

const exec = promisify(execFile);

// Prisma and the migration history use public. Keep the live audit table in
// a holding schema so neither the reset nor the archived data can rewind it.
const BEFORE_RESTORE = `
BEGIN;
CREATE SCHEMA idenplane_rollback_audit;
ALTER TABLE public.upgrade_audit_log SET SCHEMA idenplane_rollback_audit;
DROP SCHEMA public CASCADE;
CREATE SCHEMA public;
`;
const AFTER_RESTORE = `
ALTER TABLE idenplane_rollback_audit.upgrade_audit_log SET SCHEMA public;
DROP SCHEMA idenplane_rollback_audit;
COMMIT;
`;

/** Stream the archive through psql, including the schema reset in its transaction. */
export async function restoreSchema(
  pgRestore: string,
  psql: string,
  connectionArgs: string[],
  backupPath: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const archive = spawn(
    pgRestore,
    [
      '--clean',
      '--if-exists',
      '--no-owner',
      '--no-privileges',
      '--exit-on-error',
      '--file=-',
      backupPath,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], signal },
  );
  let stderr = '';
  archive.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-16_384);
  });
  const restored = once(archive, 'close').then(([code]) => {
    if (code !== 0) {
      throw new Error(stderr.trim() || `pg_restore exited with code ${code}`);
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
    { env, signal },
  );
  const script = Readable.from(
    (async function* () {
      yield BEFORE_RESTORE;
      yield* archive.stdout;
      // A failed archive read must close the script without committing it.
      await restored;
      yield AFTER_RESTORE;
    })(),
  );
  const input = pipeline(script, sql.child.stdin!);
  try {
    await Promise.all([restored, sql, input]);
  } catch (err) {
    archive.kill();
    sql.child.kill();
    await Promise.allSettled([restored, sql, input]);
    throw err;
  }
}
