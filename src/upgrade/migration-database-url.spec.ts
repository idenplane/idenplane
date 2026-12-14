import { migrationDatabaseUrl } from './migration-database-url.js';

describe('migrationDatabaseUrl', () => {
  it('uses DATABASE_MIGRATION_URL verbatim when supplied', () => {
    const direct = 'postgresql://migrate@direct/db?sslmode=require';
    expect(
      migrationDatabaseUrl({
        DATABASE_URL: 'postgresql://app@pooler/db',
        DATABASE_MIGRATION_URL: direct,
      }),
    ).toBe(direct);
  });

  it.each(['verify-full', 'verify-ca'])(
    'translates %s and the root certificate for Prisma',
    (mode) => {
      const env = {
        DATABASE_URL: `postgresql://app@db/idenplane?schema=public&sslmode=${mode}&sslrootcert=%2Fcerts%2Fca.pem`,
      };
      const migrated = new URL(migrationDatabaseUrl(env)!);
      expect(migrated.searchParams.get('schema')).toBe('public');
      expect(migrated.searchParams.get('sslmode')).toBe('require');
      expect(migrated.searchParams.get('sslcert')).toBe('/certs/ca.pem');
      expect(migrated.searchParams.get('sslaccept')).toBe('strict');
      expect(migrated.searchParams.has('sslrootcert')).toBe(false);
      expect(env.DATABASE_URL).toContain(`sslmode=${mode}`);
    },
  );

  it('reports a malformed URL without including credentials in the error', () => {
    expect(() =>
      migrationDatabaseUrl({ DATABASE_URL: 'postgresql://app:secret@[' }),
    ).toThrow('Invalid DATABASE_URL for Prisma migrations.');
  });

  it('preserves other TLS modes', () => {
    const url = 'postgresql://app@db/idenplane?sslmode=require';
    expect(migrationDatabaseUrl({ DATABASE_URL: url })).toBe(url);
  });
});
