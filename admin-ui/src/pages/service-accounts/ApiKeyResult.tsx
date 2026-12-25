import { Alert, Button } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useFormat, useT } from '../../i18n';

export default function ApiKeyResult({
  value,
  gracePeriodEndsAt,
  onDismiss,
}: {
  value: string;
  gracePeriodEndsAt?: string;
  onDismiss: () => void;
}) {
  const { t } = useT('service-accounts');
  const format = useFormat();
  const copy = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    networkMode: 'always',
    mutationFn: async () => navigator.clipboard.writeText(value),
  });

  return (
    <div className="space-y-2 rounded-lg border border-warning-soft bg-warning-soft p-4 text-sm text-warning-fg">
      <p role="status" className="font-semibold">
        {t(gracePeriodEndsAt ? 'keys.rotated' : 'keys.created')}{' '}
        {t('keys.copyNow')}
      </p>
      {gracePeriodEndsAt && (
        <p>{t('keys.grace', { time: format.dateTime(gracePeriodEndsAt) })}</p>
      )}
      <div className="flex items-center gap-2">
        <input
          readOnly
          aria-label={t('keys.newKeyLabel')}
          dir="ltr"
          value={value}
          className="min-w-0 flex-1 rounded-md border border-warning-soft bg-surface px-3 py-2 font-mono text-sm text-fg"
        />
        <Button
          variant="secondary"
          loading={copy.isPending}
          onClick={() => copy.mutate()}
        >
          {t('common:actions.copy')}
        </Button>
        <Button variant="ghost" onClick={onDismiss}>
          {t('common:actions.dismiss')}
        </Button>
      </div>
      {copy.isSuccess && <p role="status">{t('keys.copied')}</p>}
      {copy.isError && <Alert>{t('keys.copyFailed')}</Alert>}
    </div>
  );
}
