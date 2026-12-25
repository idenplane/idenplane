import { useActionMutation } from '../../hooks/useActionMutation';
import { Alert, Button } from '../../components/ui';
import { useT } from '../../i18n';

export default function CopyValue({ value }: { value: string }) {
  const { t } = useT('clients');
  const copy = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    networkMode: 'always',
    mutationFn: async () => navigator.clipboard.writeText(value),
  });
  return (
    <div>
      <Button
        variant="secondary"
        loading={copy.isPending}
        onClick={() => copy.mutate()}
      >
        {t('common:actions.copy')}
      </Button>
      {copy.isSuccess && <p role="status">{t('common:status.copied')}</p>}
      {copy.isError && <Alert>{t('copyFailed')}</Alert>}
    </div>
  );
}
