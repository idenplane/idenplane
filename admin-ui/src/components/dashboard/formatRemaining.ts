import type { Translator } from '../../i18n';

/** "12m remaining" / "3h remaining" / "expiring now" until a lockout ends. */
export function formatRemaining(lockedUntil: string, t: Translator<'dashboard'>['t']): string {
  const ms = new Date(lockedUntil).getTime() - Date.now();
  if (ms <= 0) return t('lockout.expiringNow');
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return t('lockout.minutesRemaining', { count: minutes });
  return t('lockout.hoursRemaining', { count: Math.round(minutes / 60) });
}
