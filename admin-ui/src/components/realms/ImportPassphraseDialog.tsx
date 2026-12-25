import { useEffect, useState } from 'react';
import { Alert, Button } from '../ui';
import PasswordInput from '../PasswordInput';
import { useT } from '../../i18n';

interface ImportPassphraseDialogProps {
  open: boolean;
  /** Why the last attempt failed (a wrong passphrase), if it did. */
  error?: string | null;
  busy?: boolean;
  onSubmit: (passphrase: string) => void;
  onCancel: () => void;
}

/**
 * Asks for the passphrase of an export file that carries encrypted user
 * credentials (password hashes and authenticator seeds).
 */
export default function ImportPassphraseDialog({
  open,
  error,
  busy,
  onSubmit,
  onCancel,
}: ImportPassphraseDialogProps) {
  const { t } = useT('realms');
  const [passphrase, setPassphrase] = useState('');
  useEffect(() => {
    if (open) document.getElementById('import-passphrase')?.focus();
  }, [open]);

  useEffect(() => {
    if (error) document.getElementById('import-passphrase')?.focus();
  }, [error]);

  if (!open) return null;

  const cancel = () => {
    if (busy) return;
    setPassphrase('');
    onCancel();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="fixed inset-0 bg-black/50"
        onClick={cancel}
        aria-hidden="true"
      />
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-passphrase-title"
        onKeyDown={(e) => {
          if (e.key === 'Escape') cancel();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (passphrase && !busy) onSubmit(passphrase);
        }}
        className="relative z-10 w-full max-w-md rounded-lg bg-surface p-6 shadow-lift"
      >
        <h3
          id="import-passphrase-title"
          className="text-lg font-semibold text-fg"
        >
          {t('importPassphrase.title')}
        </h3>
        <p className="mt-2 text-sm text-muted">
          {t('importPassphrase.description')}
        </p>
        <div className="mt-4">
          <label
            htmlFor="import-passphrase"
            className="mb-1 block text-sm font-medium text-fg"
          >
            {t('importPassphrase.label')}
          </label>
          <PasswordInput
            id="import-passphrase"
            autoComplete="off"
            disabled={busy}
            aria-invalid={!!error}
            aria-describedby={error ? 'import-error' : undefined}
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-fg focus:border-accent focus:outline-none"
          />
        </div>
        {error && (
          <Alert id="import-error" variant="danger" className="mt-3">
            {error}
          </Alert>
        )}
        <div className="mt-6 flex justify-end gap-3">
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={cancel}
          >
            {t('common:actions.cancel')}
          </Button>
          <Button
            type="submit"
            loading={busy}
            loadingLabel={t('importPassphrase.importing')}
            disabled={!passphrase}
          >
            {t('importPassphrase.submit')}
          </Button>
        </div>
      </form>
    </div>
  );
}
