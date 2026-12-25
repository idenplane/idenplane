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
  ROLLBACK_COMPLETED: 'upgradeStatus.ROLLBACK_COMPLETED',
  ROLLBACK_FAILED: 'upgradeStatus.ROLLBACK_FAILED',
} as const;

export function isSuccessfulStatus(status: string) {
  return (
    status === 'SUCCESS' ||
    status === 'COMPLETED' ||
    status === 'ROLLBACK_COMPLETED'
  );
}

export function isFailedStatus(status: string) {
  return (
    status === 'FAILED' ||
    status === 'ERROR' ||
    status === 'ROLLBACK' ||
    status === 'ROLLBACK_FAILED'
  );
}

/** Labels an upgrade status in the console's language; an unknown one is shown as sent. */
export function useUpgradeStatusLabel(): (status: string) => string {
  const { t } = useT('upgrade');
  return (status) =>
    status in STATUS_LABELS
      ? t(STATUS_LABELS[status as keyof typeof STATUS_LABELS])
      : status;
}
