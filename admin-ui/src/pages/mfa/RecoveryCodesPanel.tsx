import { useState } from 'react';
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
  const [copied, setCopied] = useState(false);
  const text = `${t('codes.fileTitle')}\n${t('codes.fileNote')}\n\n${codes.join('\n')}\n`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'idenplane-admin-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section
      aria-labelledby="recovery-codes-title"
      className="rounded-xl border border-warning/40 bg-warning-soft p-5"
    >
      <h2 id="recovery-codes-title" className="text-base font-semibold text-fg">
        {t('codes.title')}
      </h2>
      <p className="mt-1 text-sm text-muted">
        {t('codes.intro')}
      </p>
      <ol
        className="mt-4 grid grid-cols-1 gap-2 font-mono text-[13px] text-fg sm:grid-cols-2"
        data-testid="recovery-codes"
      >
        {codes.map((code) => (
          <li key={code} className="rounded-md border border-line bg-surface px-3 py-1.5">
            {code}
          </li>
        ))}
      </ol>
      {copied && (
        <Alert variant="success" className="mt-3">
          {t('codes.copied')}
        </Alert>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" icon={Icons.Copy} onClick={() => void copy()}>
          {t('common:actions.copy')}
        </Button>
        <Button size="sm" variant="secondary" icon={Icons.Download} onClick={download}>
          {t('codes.download')}
        </Button>
        <Button size="sm" onClick={onDone}>
          {t('codes.saved')}
        </Button>
      </div>
    </section>
  );
}
