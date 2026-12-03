export interface MigrationEntityStats {
  created: number;
  skipped: number;
  failed: number;
}

export interface MigrationError {
  entity: string;
  name: string;
  error: string;
}

export interface MigrationWarning {
  entity: string;
  message: string;
}

export interface MigrationReport {
  source: 'keycloak' | 'auth0' | 'zitadel' | 'authentik';
  dryRun: boolean;
  startedAt: Date;
  completedAt: Date;
  summary: {
    realms: MigrationEntityStats;
    users: MigrationEntityStats;
    clients: MigrationEntityStats;
    roles: MigrationEntityStats;
    groups: MigrationEntityStats;
    scopes: MigrationEntityStats;
    identityProviders: MigrationEntityStats;
    /** Authenticator (TOTP) factors carried over with their users. */
    otpCredentials: MigrationEntityStats;
    /** Links of users to identity provider accounts. */
    federatedIdentities: MigrationEntityStats;
    /** LDAP user storage providers (Keycloak only). */
    userFederations: MigrationEntityStats;
    organizations: MigrationEntityStats;
  };
  errors: MigrationError[];
  warnings: MigrationWarning[];
}

export function createEmptyReport(
  source: 'keycloak' | 'auth0' | 'zitadel' | 'authentik',
  dryRun: boolean,
): MigrationReport {
  const zero = (): MigrationEntityStats => ({
    created: 0,
    skipped: 0,
    failed: 0,
  });
  return {
    source,
    dryRun,
    startedAt: new Date(),
    completedAt: new Date(),
    summary: {
      realms: zero(),
      users: zero(),
      clients: zero(),
      roles: zero(),
      groups: zero(),
      scopes: zero(),
      identityProviders: zero(),
      otpCredentials: zero(),
      federatedIdentities: zero(),
      userFederations: zero(),
      organizations: zero(),
    },
    errors: [],
    warnings: [],
  };
}
