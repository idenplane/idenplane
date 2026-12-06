import { useState, type FormEvent, useCallback } from 'react';
import { useMutation } from '@tanstack/react-query';
import { saveClient, type ClientData } from '../../../api/wizard';
import { useWizard } from '../../../context/WizardContext';
import { getErrorMessage } from '../../../utils/getErrorMessage';
import { useT } from '../../../i18n';

/** Sample values (URLs, never translated), one per line. */
const REDIRECT_URIS_PLACEHOLDER = ['https://app.example.com/callback', 'http://localhost:3000/callback'].join('\n');

export default function FirstClientStep() {
  const { t } = useT('setup-wizard');
  const { setClient } = useWizard();
  const [form, setForm] = useState<ClientData>({
    clientId: '',
    redirectUris: [],
  });
  const [redirectUrisText, setRedirectUrisText] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [createdClient, setCreatedClient] = useState<{ clientId: string; clientSecret?: string; redirectUris: string[] } | null>(null);

  const mutation = useMutation({
    mutationFn: (data: ClientData) => saveClient(data),
    onSuccess: (result) => {
      if (result.clientId) {
        const clientData = {
          clientId: result.clientId,
          clientSecret: result.clientSecret || undefined,
          redirectUris: result.redirectUris || [],
        };
        setClient(clientData);
        setCreatedClient(clientData);
      }
    },
  });

  const handleSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      setLocalError(null);

      // Validate clientId
      if (!form.clientId.trim()) {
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

      // Validate redirect URIs format
      for (const uri of redirectUris) {
        try {
          const url = new URL(uri);
          if (!['http:', 'https:'].includes(url.protocol)) {
            setLocalError(t('client.error.badScheme', { uri }));
            return;
          }
        } catch {
          setLocalError(t('client.error.badFormat', { uri }));
          return;
        }
      }

      mutation.mutate({
        clientId: form.clientId.trim(),
        redirectUris,
      });
    },
    [form.clientId, redirectUrisText, mutation, t],
  );

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
  };

  if (createdClient && createdClient.clientSecret) {
    return (
      <div className="max-w-xl">
        <div className="mb-6">
          <h2 className="text-xl font-semibold text-fg">{t('client.createdTitle')}</h2>
          <p className="mt-1 text-sm text-subtle">
            {t('client.createdSubtitle')}
          </p>
        </div>

        <div className="rounded-lg border border-success-soft bg-success-soft p-6">
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-sm font-medium text-success-fg">
                {t('client.clientId')}
              </label>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded-md border border-success-soft bg-surface px-3 py-2 text-sm font-mono text-fg">
                  {createdClient.clientId}
                </code>
                <button
                  onClick={() => copyToClipboard(createdClient.clientId)}
                  className="rounded-md border border-success-soft bg-surface px-3 py-2 text-sm font-medium text-success-fg hover:bg-success-soft"
                >
                  {t('common:actions.copy')}
                </button>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-sm font-medium text-success-fg">
                {t('client.clientSecret')}
              </label>
              <div className="flex items-center gap-2">
                <code className={`flex-1 rounded-md border border-success-soft bg-surface px-3 py-2 text-sm font-mono text-fg ${!showSecret ? 'blur-sm' : ''}`}>
                  {createdClient.clientSecret}
                </code>
                <button
                  onClick={() => setShowSecret(!showSecret)}
                  className="rounded-md border border-success-soft bg-surface px-3 py-2 text-sm font-medium text-success-fg hover:bg-success-soft"
                >
                  {showSecret ? t('client.hide') : t('client.show')}
                </button>
                <button
                  onClick={() => copyToClipboard(createdClient.clientSecret!)}
                  className="rounded-md border border-success-soft bg-surface px-3 py-2 text-sm font-medium text-success-fg hover:bg-success-soft"
                >
                  {t('common:actions.copy')}
                </button>
              </div>
              <p className="mt-1.5 text-xs text-success-fg">
                {t('client.secretHint')}
              </p>
            </div>

            <div>
              <label className="mb-1.5 block text-sm font-medium text-success-fg">
                {t('client.redirectUris')}
              </label>
              <div className="space-y-1">
                {createdClient.redirectUris.map((uri, index) => (
                  <code key={index} className="block rounded-md border border-success-soft bg-surface px-3 py-1.5 text-sm font-mono text-fg">
                    {uri}
                  </code>
                ))}
              </div>
            </div>
          </div>

          <div className="mt-6 flex justify-end border-t border-success-soft pt-4">
            <button
              type="button"
              onClick={() => mutation.reset()}
              className="flex items-center gap-2 rounded-md bg-success px-5 py-2.5 text-sm font-medium text-white hover:bg-green-800"
            >
              {t('client.continue')}
              <svg className="h-4 w-4 rtl:-scale-x-100" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-xl">
      <div className="mb-6">
        <h2 className="text-xl font-semibold text-fg">{t('client.title')}</h2>
        <p className="mt-1 text-sm text-subtle">
          {t('client.subtitle')}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <div>
          <label htmlFor="clientId" className="mb-1.5 block text-sm font-medium text-muted">
            {t('client.clientId')}
          </label>
          <input
            id="clientId"
            name="clientId"
            type="text"
            dir="ltr"
            required
            value={form.clientId}
            onChange={(e) => setForm({ ...form, clientId: e.target.value })}
            placeholder={t('client.clientIdPlaceholder')}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {t('client.clientIdHint')}
          </p>
        </div>

        <div>
          <label htmlFor="redirectUris" className="mb-1.5 block text-sm font-medium text-muted">
            {t('client.redirectUris')}
          </label>
          <textarea
            id="redirectUris"
            name="redirectUris"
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

        {mutation.isError && (
          <div
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg"
          >
            {getErrorMessage(mutation.error, t('client.createFailed'))}
          </div>
        )}

        <div className="flex justify-end border-t border-line pt-4">
          <button
            type="submit"
            disabled={mutation.isPending}
            className="flex items-center gap-2 rounded-md bg-accent px-5 py-2.5 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {mutation.isPending ? (
              <>
                <svg className="h-4 w-4 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                <span>{t('client.creating')}</span>
              </>
            ) : (
              <>
                <span>{t('client.create')}</span>
                <svg className="h-4 w-4 rtl:-scale-x-100" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}