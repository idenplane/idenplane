import { useState, type FormEvent, useCallback } from 'react';
import { isAuthInterruption } from '../../../api/client';
import { useWizardFields } from './useWizardFields';
import { useActionMutation } from '../../../hooks/useActionMutation';
import { saveClient } from '../../../api/wizard';
import { useWizard } from '../../../context/WizardContext';
import { getErrorMessage } from '../../../utils/getErrorMessage';
import { useT } from '../../../i18n';

/** Sample values (URLs, never translated), one per line. */
const REDIRECT_URIS_PLACEHOLDER = [
  'https://app.example.com/callback',
  'http://localhost:5173/callback',
].join('\n');

function isCallbackUrl(uri: string) {
  if (!/^https?:\/\/[^/]/i.test(uri) || /[\s\\*#]/.test(uri)) return false;
  try {
    const url = new URL(uri);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

export default function FirstClientStep() {
  const { t } = useT('setup-wizard');
  const { draft, formRef, next } = useWizard();
  const [clientId, setClientId] = useState(draft.clientId ?? '');
  const [redirectUrisText, setRedirectUrisText] = useState(
    draft.redirectUris?.join('\n') ?? '',
  );
  const [localError, setLocalError] = useState<string | null>(null);

  const mutation = useActionMutation({
    success: ['setup-wizard', 'client.saved'],
    gcTime: 0,
    mutationKey: ['setup-wizard'],
    mutationFn: saveClient,
    onSuccess: next,
  });
  const field = useWizardFields(mutation.error);

  const handleSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      setLocalError(null);

      // Validate clientId
      if (clientId.trim().length < 3) {
        setLocalError(t('client.error.clientIdRequired'));
        return;
      }

      // Parse redirect URIs
      const redirectUris = redirectUrisText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);

      if (redirectUris.length === 0) {
        setLocalError(t('client.error.redirectRequired'));
        return;
      }

      const invalid = redirectUris.findIndex((uri) => !isCallbackUrl(uri));
      if (invalid !== -1) {
        setLocalError(t('client.error.badFormat', { index: invalid + 1 }));
        return;
      }

      mutation.mutate({
        clientId: clientId.trim(),
        redirectUris,
      });
    },
    [clientId, redirectUrisText, mutation, t],
  );

  return (
    <div className="max-w-xl">
      <div className="mb-6">
        <h2 className="text-xl font-semibold text-fg">{t('client.title')}</h2>
        <p className="mt-1 text-sm text-subtle">{t('client.subtitle')}</p>
      </div>

      <form ref={formRef} onSubmit={handleSubmit} className="space-y-6">
        <div>
          <label
            htmlFor="clientId"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('client.clientId')}
          </label>
          <input
            id="clientId"
            name="clientId"
            {...field('clientId')}
            type="text"
            dir="ltr"
            required
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder={t('client.clientIdPlaceholder')}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">{t('client.clientIdHint')}</p>
        </div>

        <div>
          <label
            htmlFor="redirectUris"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('client.redirectUris')}
          </label>
          <textarea
            id="redirectUris"
            name="redirectUris"
            {...field('redirectUris')}
            dir="ltr"
            required
            value={redirectUrisText}
            onChange={(e) => setRedirectUrisText(e.target.value)}
            rows={4}
            placeholder={REDIRECT_URIS_PLACEHOLDER}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm font-mono shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {t('client.redirectUrisHint')}
          </p>
        </div>

        {localError && (
          <div
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg"
          >
            {localError}
          </div>
        )}

        {mutation.isError && !isAuthInterruption(mutation.error) && (
          <div
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg"
          >
            {getErrorMessage(mutation.error, t('client.saveFailed'))}
          </div>
        )}

        <button type="submit" hidden />
      </form>
    </div>
  );
}
