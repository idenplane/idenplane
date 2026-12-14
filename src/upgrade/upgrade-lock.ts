import pg from 'pg';

/** Distinct from Prisma's migration lock and the scheduled-jobs leader lock. */
const UPGRADE_LOCK_KEY = 7_204_311_865;

/**
 * A PostgreSQL lock tied to a dedicated connection. A transaction keeps the
 * backend pinned even through a transaction-mode pooler. Only the advisory
 * lock is held, so migrations and audit writes can use their own connections.
 */
export async function acquireUpgradeLock(): Promise<{
  signal: AbortSignal;
  release: () => Promise<void>;
} | null> {
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    application_name: 'idenplane-upgrade-lock',
    connectionTimeoutMillis: 5_000,
    keepAlive: true,
  });
  const owner = new AbortController();
  client.on('error', (err) => owner.abort(err));
  client.on('end', () => owner.abort());
  const release = () => client.end().catch(() => {});
  try {
    await client.connect();
    await client.query('BEGIN');
    await client.query('SET LOCAL idle_in_transaction_session_timeout = 0');
    const { rows } = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_xact_lock($1) AS locked',
      [UPGRADE_LOCK_KEY],
    );
    if (rows[0]?.locked) return { signal: owner.signal, release };
    await release();
    return null;
  } catch (err) {
    await release();
    throw err;
  }
}
