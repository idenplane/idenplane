import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createWebhook } from '../../api/webhooks';
import PasswordInput from '../../components/PasswordInput';
import WebhookEventTypePicker from '../../components/webhooks/WebhookEventTypePicker';
import { useT } from '../../i18n';
import { getErrorMessage } from '../../utils/getErrorMessage';

export default function WebhookCreatePage() {
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const { t } = useT('webhooks');
  const queryClient = useQueryClient();

  const [form, setForm] = useState({
    url: '',
    secret: '',
    description: '',
    eventTypes: [] as string[],
    enabled: true,
  });

  const mutation = useMutation({
    mutationFn: () =>
      createWebhook(name!, {
        url: form.url,
        secret: form.secret,
        eventTypes: form.eventTypes,
        description: form.description || undefined,
        enabled: form.enabled,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['webhooks', name] });
      navigate(`/console/realms/${name}/webhooks`);
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  const set = (field: string, value: string | boolean) =>
    setForm((f) => ({ ...f, [field]: value }));

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold text-fg">{t('create.title')}</h1>

      <form onSubmit={handleSubmit} className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <div className="space-y-4">
          <div>
            <label htmlFor="field-wh-url" className="mb-1.5 block text-sm font-medium text-muted">{t('form.urlRequired')}</label>
            <input
              id="field-wh-url"
              type="url"
              required
              value={form.url}
              onChange={(e) => set('url', e.target.value)}
              placeholder="https://example.com/webhook"
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="field-wh-secret" className="mb-1.5 block text-sm font-medium text-muted">{t('form.secretRequired')}</label>
            <PasswordInput
              id="field-wh-secret"
              required
              minLength={8}
              value={form.secret}
              onChange={(e) => set('secret', e.target.value)}
              placeholder={t('form.secretPlaceholder')}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="field-wh-description" className="mb-1.5 block text-sm font-medium text-muted">{t('form.description')}</label>
            <input
              id="field-wh-description"
              type="text"
              value={form.description}
              onChange={(e) => set('description', e.target.value)}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="field-wh-enabled"
              checked={form.enabled}
              onChange={(e) => set('enabled', e.target.checked)}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label htmlFor="field-wh-enabled" className="text-sm font-medium text-muted">{t('common:status.enabled')}</label>
          </div>
        </div>

        <div className="space-y-3 border-t border-line pt-4">
          <h2 className="text-lg font-semibold text-fg">{t('form.eventTypesRequired')}</h2>
          <WebhookEventTypePicker
            realmName={name!}
            value={form.eventTypes}
            onChange={(eventTypes) => setForm((f) => ({ ...f, eventTypes }))}
          />
        </div>

        {mutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {getErrorMessage(mutation.error, t('create.failed'))}
          </div>
        )}

        <div className="flex justify-end gap-3 border-t border-line pt-4">
          <button
            type="button"
            onClick={() => navigate(`/console/realms/${name}/webhooks`)}
            className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('common:actions.cancel')}
          </button>
          <button
            type="submit"
            disabled={mutation.isPending || form.eventTypes.length === 0}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {mutation.isPending ? t('create.creating') : t('common:actions.create')}
          </button>
        </div>
      </form>
    </div>
  );
}
