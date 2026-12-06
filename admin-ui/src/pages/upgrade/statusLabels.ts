import { useT } from '../../i18n';

/** Upgrade statuses the server sends, with their translation keys. */
const STATUS_LABELS = {
  SUCCESS: 'upgradeStatus.SUCCESS',
  COMPLETED: 'upgradeStatus.COMPLETED',
  IN_PROGRESS: 'upgradeStatus.IN_PROGRESS',
  PENDING: 'upgradeStatus.PENDING',
  FAILED: 'upgradeStatus.FAILED',
  ERROR: 'upgradeStatus.ERROR',
  ROLLBACK: 'upgradeStatus.ROLLBACK',
  ROLLED_BACK: 'upgradeStatus.ROLLED_BACK',
} as const;

/** Labels an upgrade status in the console's language; an unknown one is shown as sent. */
export function useUpgradeStatusLabel(): (status: string) => string {
  const { t } = useT('upgrade');
  return (status) => (status in STATUS_LABELS ? t(STATUS_LABELS[status as keyof typeof STATUS_LABELS]) : status);
}
