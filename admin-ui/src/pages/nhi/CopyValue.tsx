import { Alert, Button } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useT } from '../../i18n';

export default function CopyValue({ value }: { value: string }) {
  const { t } = useT('nhi');
  const copy = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    networkMode: 'always',
    mutationFn: async () => navigator.clipboard.writeText(value),
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="secondary"
        loading={copy.isPending}
        onClick={() => copy.mutate()}
      >
        {t('common:actions.copy')}
      </Button>
      {copy.isSuccess && <span role="status">{t('common:status.copied')}</span>}
      {copy.isError && <Alert>{t('copyFailed')}</Alert>}
    </div>
  );
}
