import { Alert, Button } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useT } from '../../i18n';

export default function CopyValueButton({
  value,
  label,
  failed,
}: {
  value: string;
  label?: string;
  failed: string;
}) {
  const { t } = useT('common');
  const copy = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    networkMode: 'always',
    mutationFn: async () => navigator.clipboard.writeText(value),
  });
  return (
    <div className="space-y-1">
      <Button
        size="sm"
        variant="secondary"
        aria-label={label}
        loading={copy.isPending}
        onClick={() => copy.mutate()}
      >
        {t('actions.copy')}
      </Button>
      {copy.isSuccess && (
        <p className="text-xs text-success-fg" role="status">
          {t('status.copied')}
        </p>
      )}
      {copy.isError && <Alert>{failed}</Alert>}
    </div>
  );
}
