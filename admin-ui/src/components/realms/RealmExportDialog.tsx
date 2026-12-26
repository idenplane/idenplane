import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button } from '../ui';
import PasswordInput from '../PasswordInput';
import { exportRealm, exportRealmWithCredentials } from '../../api/realms';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useT } from '../../i18n';

/** The server's minimum (see credentials-envelope.ts). */
const MIN_PASSPHRASE_LENGTH = 12;

interface RealmExportDialogProps {
  realmName: string;
  open: boolean;
  onClose: () => void;
}

const inputClass =
  'w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-fg focus:border-accent focus:outline-none';

function download(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}-realm-export.json`;
  try {
    a.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Export options: users, secrets, and the users' password hashes and
 * authenticator seeds encrypted with a passphrase (which the import of the
 * file will ask for).
 */
export default function RealmExportDialog({
  realmName,
  open,
  onClose,
}: RealmExportDialogProps) {
  const { t } = useT('realms');
  const [includeUsers, setIncludeUsers] = useState(true);
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [includeCredentials, setIncludeCredentials] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const notify = useNotify();
  const {
    mutate,
    reset,
    isPending: busy,
  } = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: async () => {
      const data = includeCredentials
        ? await exportRealmWithCredentials(realmName, {
            includeSecrets,
            passphrase,
          })
        : await exportRealm(realmName, { includeUsers, includeSecrets });
      download(realmName, data);
    },
    onSuccess: () => {
      notify('success', ['realms', 'export.started']);
      close();
    },
    onError: (failure) => {
      if (!isAuthInterruption(failure))
        setError(
          normalizeApiError(failure, { fallback: t('export.failed') }).message,
        );
    },
  });
  const firstRef = useRef<HTMLInputElement>(null);

  // The passphrase is never kept once the dialog closes.
  const close = useCallback(() => {
    setPassphrase('');
    setConfirm('');
    setError(null);
    reset();
    onClose();
  }, [onClose, reset]);

  useEffect(() => {
    if (open) firstRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, close, busy]);

  if (!open) return null;

  const passphraseProblem = !includeCredentials
    ? null
    : passphrase.length < MIN_PASSPHRASE_LENGTH
      ? t('export.passphraseTooShort', { count: MIN_PASSPHRASE_LENGTH })
      : passphrase !== confirm
        ? t('export.passphraseMismatch')
        : null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (passphraseProblem) {
      setError(passphraseProblem);
      document
        .getElementById(
          passphrase.length < MIN_PASSPHRASE_LENGTH
            ? 'export-passphrase'
            : 'export-passphrase-confirm',
        )
        ?.focus();
      return;
    }
    setError(null);
    mutate();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="fixed inset-0 bg-black/50"
        onClick={busy ? undefined : close}
        aria-hidden="true"
      />
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="realm-export-title"
        onSubmit={submit}
        className="relative z-10 w-full max-w-lg rounded-lg bg-surface p-6 shadow-lift"
      >
        <h3 id="realm-export-title" className="text-lg font-semibold text-fg">
          {t('export.title')}
        </h3>
        <fieldset disabled={busy} className="mt-4 space-y-3 text-sm text-fg">
          <label className="flex items-center gap-2">
            <input
              ref={firstRef}
              type="checkbox"
              checked={includeUsers || includeCredentials}
              disabled={includeCredentials}
              onChange={(e) => setIncludeUsers(e.target.checked)}
            />
            {t('export.includeUsers')}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={includeSecrets}
              onChange={(e) => setIncludeSecrets(e.target.checked)}
            />
            {t('export.includeSecrets')}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={includeCredentials}
              onChange={(e) => {
                setIncludeCredentials(e.target.checked);
                setPassphrase('');
                setConfirm('');
                setError(null);
              }}
            />
            {t('export.includeCredentials')}
          </label>
          {includeCredentials && (
            <div className="space-y-3 rounded-md border border-line p-3">
              <Alert variant="warning">{t('export.credentialsWarning')}</Alert>
              <div>
                <label
                  htmlFor="export-passphrase"
                  className="mb-1 block text-sm font-medium text-fg"
                >
                  {t('export.passphrase')}
                </label>
                <PasswordInput
                  id="export-passphrase"
                  aria-invalid={
                    !!error && passphrase.length < MIN_PASSPHRASE_LENGTH
                  }
                  aria-describedby={error ? 'export-error' : undefined}
                  autoComplete="new-password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  className={inputClass}
                />
                <p className="mt-1 text-xs text-subtle">
                  {t('export.passphraseHint', { count: MIN_PASSPHRASE_LENGTH })}
                </p>
              </div>
              <div>
                <label
                  htmlFor="export-passphrase-confirm"
                  className="mb-1 block text-sm font-medium text-fg"
                >
                  {t('export.repeatPassphrase')}
                </label>
                <PasswordInput
                  id="export-passphrase-confirm"
                  aria-invalid={!!error && passphrase !== confirm}
                  aria-describedby={error ? 'export-error' : undefined}
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
          )}
          {error && (
            <Alert id="export-error" variant="danger">
              {error}
            </Alert>
          )}
        </fieldset>
        <div className="mt-6 flex justify-end gap-3">
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={close}
          >
            {t('common:actions.cancel')}
          </Button>
          <Button
            type="submit"
            loading={busy}
            loadingLabel={t('export.exporting')}
          >
            {t('export.submit')}
          </Button>
        </div>
      </form>
    </div>
  );
}
