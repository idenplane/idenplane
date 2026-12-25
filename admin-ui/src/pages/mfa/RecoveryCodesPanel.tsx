import { useActionMutation } from '../../hooks/useActionMutation';
import { Alert, Button, Icons } from '../../components/ui';
import { useT } from '../../i18n';

/**
 * New recovery codes, shown once. The admin copies or downloads them and
 * says so; they are never shown again.
 */
export default function RecoveryCodesPanel({
  codes,
  onDone,
}: {
  codes: string[];
  onDone: () => void;
}) {
  const { t } = useT('mfa');
  const text = `${t('codes.fileTitle')}\n${t('codes.fileNote')}\n\n${codes.join('\n')}\n`;

  const copy = useActionMutation({
    networkMode: 'always',
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => navigator.clipboard.writeText(text),
  });

  const download = useActionMutation({
    networkMode: 'always',
    feedback: 'local',
    gcTime: 0,
    mutationFn: async () => {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      try {
        const a = document.createElement('a');
        a.href = url;
        a.download = 'idenplane-admin-recovery-codes.txt';
        a.click();
      } finally {
        URL.revokeObjectURL(url);
      }
    },
  });

  return (
    <section
      aria-labelledby="recovery-codes-title"
      className="rounded-xl border border-warning/40 bg-warning-soft p-5"
    >
      <h2 id="recovery-codes-title" className="text-base font-semibold text-fg">
        {t('codes.title')}
      </h2>
      <p role="status" className="mt-1 text-sm text-muted">
        {t('codes.intro')}
      </p>
      <ol
        className="mt-4 grid grid-cols-1 gap-2 font-mono text-[13px] text-fg sm:grid-cols-2"
        data-testid="recovery-codes"
      >
        {codes.map((code) => (
          <li
            key={code}
            className="rounded-md border border-line bg-surface px-3 py-1.5"
          >
            {code}
          </li>
        ))}
      </ol>
      {copy.isError && <Alert>{t('codes.copyFailed')}</Alert>}
      {download.isError && <Alert>{t('codes.downloadFailed')}</Alert>}
      {download.isSuccess && (
        <Alert variant="success" role="status">
          {t('codes.downloading')}
        </Alert>
      )}
      {copy.isSuccess && (
        <Alert variant="success" role="status" className="mt-3">
          {t('codes.copied')}
        </Alert>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          icon={Icons.Copy}
          loading={copy.isPending}
          onClick={() => copy.mutate()}
        >
          {t('common:actions.copy')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          icon={Icons.Download}
          loading={download.isPending}
          onClick={() => download.mutate()}
        >
          {t('codes.download')}
        </Button>
        <Button size="sm" onClick={onDone}>
          {t('codes.saved')}
        </Button>
      </div>
    </section>
  );
}
