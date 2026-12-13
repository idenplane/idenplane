const defaults = {
  PG_BACKUP_TIMEOUT_MS: 30 * 60_000,
  PG_RESTORE_TIMEOUT_MS: 30 * 60_000,
  PG_TOOLS_TIMEOUT_MS: 60_000,
  PG_RESTORE_LOCK_TIMEOUT_MS: 15_000,
};

export function postgresToolTimeout(setting: keyof typeof defaults): number {
  const value = Number(process.env[setting]);
  return Number.isInteger(value) && value > 0 && value <= 2_147_483_647
    ? value
    : defaults[setting];
}

export const postgresToolKillSignal = 'SIGKILL' as const;
