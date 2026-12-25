import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useQueryClient } from '@tanstack/react-query';
import { createWebhook } from '../../api/webhooks';
import { useWebhookFields } from './useWebhookFields';
import PasswordInput from '../../components/PasswordInput';
import WebhookEventTypePicker from '../../components/webhooks/WebhookEventTypePicker';
import { useT } from '../../i18n';
import { Alert, Button } from '../../components/ui';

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

  const mutation = useActionMutation({
    success: ['webhooks', 'create.success'],
    gcTime: 0,
    mutationFn: async () => {
      await createWebhook(name!, {
        url: form.url,
        secret: form.secret,
        eventTypes: form.eventTypes,
        description: form.description || undefined,
        enabled: form.enabled,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['webhooks', name] });
      navigate(`/console/realms/${name}/webhooks`);
    },
  });

  const { ref, message, field } = useWebhookFields(
    mutation.error,
    t('create.failed'),
  );
  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (form.eventTypes.length) mutation.mutate();
  }

  const set = (field: string, value: string | boolean) =>
    setForm((f) => ({ ...f, [field]: value }));

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold text-fg">{t('create.title')}</h1>

      <form
        ref={ref}
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <div className="space-y-4">
          <div>
            <label
              htmlFor="field-wh-url"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('form.urlRequired')}
            </label>
            <input
              id="field-wh-url"
              {...field('url')}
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
            <label
              htmlFor="field-wh-secret"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('form.secretRequired')}
            </label>
            <PasswordInput
              id="field-wh-secret"
              {...field('secret')}
              required
              minLength={8}
              value={form.secret}
              onChange={(e) => set('secret', e.target.value)}
              placeholder={t('form.secretPlaceholder')}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="field-wh-description"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('form.description')}
            </label>
            <input
              id="field-wh-description"
              {...field('description')}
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
              {...field('enabled')}
              checked={form.enabled}
              onChange={(e) => set('enabled', e.target.checked)}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label
              htmlFor="field-wh-enabled"
              className="text-sm font-medium text-muted"
            >
              {t('common:status.enabled')}
            </label>
          </div>
        </div>

        <div
          className="space-y-3 border-t border-line pt-4"
          tabIndex={-1}
          {...field('eventTypes')}
        >
          <h2 className="text-lg font-semibold text-fg">
            {t('form.eventTypesRequired')}
          </h2>
          <WebhookEventTypePicker
            realmName={name!}
            value={form.eventTypes}
            onChange={(eventTypes) => setForm((f) => ({ ...f, eventTypes }))}
          />
        </div>

        {message && <Alert>{message}</Alert>}

        <div className="flex justify-end gap-3 border-t border-line pt-4">
          <button
            type="button"
            disabled={mutation.isPending}
            onClick={() => navigate(`/console/realms/${name}/webhooks`)}
            className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('common:actions.cancel')}
          </button>
          <Button
            type="submit"
            disabled={!form.eventTypes.length}
            loading={mutation.isPending}
            loadingLabel={t('create.creating')}
          >
            {t('common:actions.create')}
          </Button>
        </div>
      </form>
    </div>
  );
}
