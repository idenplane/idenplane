import PaginationControls from '../../components/PaginationControls';
import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getWebhook,
  updateWebhook,
  deleteWebhook,
  testWebhook,
  getWebhookDeliveries,
} from '../../api/webhooks';
import ConfirmDialog from '../../components/ConfirmDialog';
import PasswordInput from '../../components/PasswordInput';
import WebhookEventTypePicker from '../../components/webhooks/WebhookEventTypePicker';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { Ltr } from '../../components/ui';
import { useFormat, useT } from '../../i18n';

export default function WebhookDetailPage() {
  const canWrite = useCanWriteRealm();
  const { t } = useT('webhooks');
  const format = useFormat();
  const { name, webhookId: id } = useParams<{ name: string; webhookId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showDelete, setShowDelete] = useState(false);
  const [testResult, setTestResult] = useState<'success' | 'error' | null>(null);

  const { data: webhook, isLoading } = useQuery({
    queryKey: ['webhook', name, id],
    queryFn: () => getWebhook(name!, id!),
    enabled: !!name && !!id,
  });

  const PAGE_SIZE = 100;
  const [deliveryPage, setDeliveryPage] = useState(0);
  const { data: deliveryResults } = useQuery({
    queryKey: ['webhook-deliveries', name, id, deliveryPage],
    queryFn: () => getWebhookDeliveries(name!, id!, { first: deliveryPage * PAGE_SIZE, max: PAGE_SIZE + 1 }),
    enabled: !!name && !!id,
  });

  const deliveries = deliveryResults?.slice(0, PAGE_SIZE);

  const [form, setForm] = useState({
    url: '',
    secret: '',
    description: '',
    eventTypes: [] as string[],
    enabled: true,
  });

  const [seededWebhook, setSeededWebhook] = useState(webhook);
  if (webhook && webhook !== seededWebhook) {
    setSeededWebhook(webhook);
    setForm({
      url: webhook.url,
      secret: '',
      description: webhook.description ?? '',
      eventTypes: webhook.eventTypes,
      enabled: webhook.enabled,
    });
  }

  const updateMutation = useMutation({
    mutationFn: () =>
      updateWebhook(name!, id!, {
        url: form.url,
        // A blank write-only field keeps the signing secret.
        ...(form.secret ? { secret: form.secret } : {}),
        description: form.description || null,
        eventTypes: form.eventTypes,
        enabled: form.enabled,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['webhook', name, id] });
      queryClient.invalidateQueries({ queryKey: ['webhooks', name] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteWebhook(name!, id!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['webhooks', name] });
      navigate(`/console/realms/${name}/webhooks`);
    },
  });

  const testMutation = useMutation({
    mutationFn: () => testWebhook(name!, id!),
    onSuccess: () => {
      setTestResult('success');
      queryClient.invalidateQueries({ queryKey: ['webhook-deliveries', name, id] });
    },
    onError: () => setTestResult('error'),
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    updateMutation.mutate();
  }

  const set = (field: string, value: string | boolean) =>
    setForm((f) => ({ ...f, [field]: value }));

  if (isLoading) {
    return <div className="text-subtle">{t('detail.loading')}</div>;
  }

  if (!webhook) {
    return <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">{t('detail.notFound')}</div>;
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg break-all">
            <Ltr>{webhook.url}</Ltr>
          </h1>
          {webhook.description && (
            <p className="mt-1 text-sm text-subtle">{webhook.description}</p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setTestResult(null);
              testMutation.mutate();
            }}
            disabled={!canWrite || testMutation.isPending}
            className="rounded-md border border-accent-soft px-4 py-2 text-sm font-medium text-accent hover:bg-accent-soft disabled:opacity-50"
          >
            {testMutation.isPending ? t('detail.testing') : t('detail.test')}
          </button>
          {canWrite && (
            <button
              onClick={() => setShowDelete(true)}
              className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
            >
              {t('common:actions.delete')}
            </button>
          )}
        </div>
      </div>

      {testResult === 'success' && (
        <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
          {t('detail.testSent')}
        </div>
      )}
      {testResult === 'error' && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {t('detail.testFailed')}
        </div>
      )}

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
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="field-wh-secret" className="mb-1.5 block text-sm font-medium text-muted">{t('form.secret')}</label>
            <PasswordInput
              id="field-wh-secret"
              value={form.secret}
              onChange={(e) => set('secret', e.target.value)}
              placeholder={t('form.secretKeep')}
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
          <h2 className="text-lg font-semibold text-fg">{t('form.eventTypes')}</h2>
          <WebhookEventTypePicker
            realmName={name!}
            value={form.eventTypes}
            onChange={(eventTypes) => setForm((f) => ({ ...f, eventTypes }))}
          />
        </div>

        {updateMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            {t('detail.updated')}
          </div>
        )}
        {updateMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {t('detail.updateFailed')}
          </div>
        )}

        {!canWrite && (
          <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <button
            type="submit"
            disabled={!canWrite || updateMutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {updateMutation.isPending ? t('detail.saving') : t('common:actions.saveChanges')}
          </button>
        </div>
      </form>

      {deliveries && deliveries.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-lg font-semibold text-fg">{t('deliveries.title')}</h2>
          <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('deliveries.event')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('deliveries.status')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('deliveries.result')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('deliveries.duration')}</th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('deliveries.time')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {deliveries.map((d) => (
                  <tr key={d.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                      <Ltr>{d.eventType}</Ltr>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {d.statusCode ?? '-'}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                          d.success ? 'bg-success-soft text-success-fg' : 'bg-danger-soft text-danger-fg'
                        }`}
                      >
                        {d.success ? t('deliveries.success') : t('deliveries.failed')}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {d.duration != null
                        ? format.number(d.duration, { style: 'unit', unit: 'millisecond', unitDisplay: 'narrow' })
                        : '-'}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {format.dateTime(d.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(deliveryPage > 0 || (deliveryResults?.length ?? 0) > PAGE_SIZE) && (
        <PaginationControls
          page={deliveryPage}
          hasPrev={deliveryPage > 0}
          hasNext={(deliveryResults?.length ?? 0) > PAGE_SIZE}
          onPageChange={setDeliveryPage}
        />
      )}

      <ConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteTitle')}
        message={t('detail.deleteMessage')}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDelete(false)}
      />
    </div>
  );
}
