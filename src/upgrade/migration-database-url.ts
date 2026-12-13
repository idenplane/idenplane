/** Selects the migration connection for the API and the container entrypoint. */
export function migrationDatabaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (env.DATABASE_MIGRATION_URL) return env.DATABASE_MIGRATION_URL;
  if (!env.DATABASE_URL) return undefined;

  const url = URL.parse(env.DATABASE_URL);
  if (!url) throw new Error('Invalid DATABASE_URL for Prisma migrations.');
  const params = url.searchParams;
  const mode = params.get('sslmode');
  if (mode === 'verify-full' || mode === 'verify-ca') {
    const ca = params.get('sslrootcert');
    params.delete('sslrootcert');
    params.set('sslmode', 'require');
    params.set('sslaccept', 'strict');
    if (ca) params.set('sslcert', ca);
  }
  return url.toString();
}
