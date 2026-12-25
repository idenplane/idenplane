import PaginationControls from '../../components/PaginationControls';
import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useFormSeed } from '../../hooks/useFormSeed';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getWebhook,
  type Webhook,
  updateWebhook,
  deleteWebhook,
  testWebhook,
  getWebhookDeliveries,
} from '../../api/webhooks';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useWebhookFields } from './useWebhookFields';
import PasswordInput from '../../components/PasswordInput';
import WebhookEventTypePicker from '../../components/webhooks/WebhookEventTypePicker';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { isAuthInterruption } from '../../api/client';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useNotify } from '../../hooks/useNotify';
import {
  Alert,
  Button,
  EmptyState,
  Ltr,
  QueryState,
} from '../../components/ui';
import { useFormat, useT } from '../../i18n';

export default function WebhookDetailPage() {
  const { t } = useT('webhooks');
  const { name, webhookId: id } = useParams<{
    name: string;
    webhookId: string;
  }>();
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['webhook', name, id],
    queryFn: () => getWebhook(name!, id!),
    enabled: !!name && !!id,
  });

  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('detail.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {name && id && query.data && (
        <WebhookDetails
          key={`${name}/${id}`}
          name={name}
          id={id}
          webhook={query.data}
        />
      )}
    </QueryState>
  );
}

const PAGE_SIZE = 100;
function WebhookDetails({
  name,
  id,
  webhook,
}: {
  name: string;
  id: string;
  webhook: Webhook;
}) {
  const canWrite = useCanWriteRealm();
  const { t } = useT('webhooks');
  const format = useFormat();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const notify = useNotify();
  const [deliveryPage, setDeliveryPage] = useState(0);
  const history = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['webhook-deliveries', name, id, deliveryPage],
    queryFn: () =>
      getWebhookDeliveries(name, id, {
        first: deliveryPage * PAGE_SIZE,
        max: PAGE_SIZE + 1,
      }),
  });

  const deliveryResults = history.data;
  const deliveries = deliveryResults?.slice(0, PAGE_SIZE) ?? [];

  const [form, setForm] = useFormSeed(webhook, (current) => ({
    url: current.url,
    secret: '',
    description: current.description ?? '',
    eventTypes: current.eventTypes,
    enabled: current.enabled,
  }));

  const updateMutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: async () => {
      await updateWebhook(name, id, {
        url: form.url,
        // A blank write-only field keeps the signing secret.
        ...(form.secret ? { secret: form.secret } : {}),
        description: form.description || null,
        eventTypes: form.eventTypes,
        enabled: form.enabled,
      });
    },
    onSuccess: () => {
      notify('success', ['webhooks', 'detail.updated']);
      setForm((f) => ({ ...f, secret: '' }));
      queryClient.invalidateQueries({ queryKey: ['webhook', name, id] });
      queryClient.invalidateQueries({ queryKey: ['webhooks', name] });
    },
  });

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteWebhook(name, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['webhooks', name] });
      notify('success', ['webhooks', 'detail.deleted']);
      navigate(`/console/realms/${name}/webhooks`);
    },
  });

  const testMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => testWebhook(name, id),
    onSuccess: () => {
      setDeliveryPage(0);
      queryClient.invalidateQueries({
        queryKey: ['webhook-deliveries', name, id],
      });
    },
  });

  const { ref, message, field } = useWebhookFields(
    confirmUpdate ? null : updateMutation.error,
    t('detail.updateFailed'),
  );
  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;
    if (form.secret || (webhook.enabled && !form.enabled))
      setConfirmUpdate(true);
    else updateMutation.mutate();
  }

  const set = (field: string, value: string | boolean) =>
    setForm((f) => ({ ...f, [field]: value }));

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
          <Button
            variant="secondary"
            onClick={() => testMutation.mutate()}
            loading={testMutation.isPending}
            loadingLabel={t('detail.testing')}
            disabled={!canWrite}
          >
            {t('detail.test')}
          </Button>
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

      {testMutation.isSuccess &&
        (testMutation.data?.status === 'queued' ? (
          <Alert variant="info" role="status">
            {t('detail.testSent')}
          </Alert>
        ) : (
          <Alert>{t('detail.testFailed')}</Alert>
        ))}
      {testMutation.isError && !isAuthInterruption(testMutation.error) && (
        <Alert>
          {getErrorMessage(testMutation.error, t('detail.testFailed'))}
        </Alert>
      )}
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
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="field-wh-secret"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('form.secret')}
            </label>
            <PasswordInput
              id="field-wh-secret"
              {...field('secret')}
              value={form.secret}
              onChange={(e) => set('secret', e.target.value)}
              placeholder={t('form.secretKeep')}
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
            {t('form.eventTypes')}
          </h2>
          <WebhookEventTypePicker
            realmName={name}
            value={form.eventTypes}
            onChange={(eventTypes) => setForm((f) => ({ ...f, eventTypes }))}
          />
        </div>

        {message && <Alert>{message}</Alert>}

        {!canWrite && (
          <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <Button
            type="submit"
            disabled={!canWrite}
            loading={updateMutation.isPending}
            loadingLabel={t('detail.saving')}
          >
            {t('common:actions.saveChanges')}
          </Button>
        </div>
      </form>

      <div className="space-y-3">
        <h2 className="text-lg font-semibold text-fg">
          {t('deliveries.title')}
        </h2>
        <QueryState
          query={history}
          loading={t('common:status.loading')}
          failed={t('deliveries.loadFailed')}
          empty={
            !deliveries.length && <EmptyState title={t('deliveries.empty')} />
          }
        >
          <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('deliveries.event')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('deliveries.status')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('deliveries.result')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('deliveries.duration')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('deliveries.time')}
                  </th>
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
                          d.success
                            ? 'bg-success-soft text-success-fg'
                            : 'bg-danger-soft text-danger-fg'
                        }`}
                      >
                        {d.success
                          ? t('deliveries.success')
                          : t('deliveries.failed')}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {d.duration != null
                        ? format.number(d.duration, {
                            style: 'unit',
                            unit: 'millisecond',
                            unitDisplay: 'narrow',
                          })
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
        </QueryState>
      </div>

      {(deliveryPage > 0 || (deliveryResults?.length ?? 0) > PAGE_SIZE) && (
        <PaginationControls
          page={deliveryPage}
          hasPrev={deliveryPage > 0}
          hasNext={(deliveryResults?.length ?? 0) > PAGE_SIZE}
          onPageChange={setDeliveryPage}
        />
      )}

      <ConfirmDialog
        open={confirmUpdate}
        title={t('detail.confirmUpdate')}
        message={
          <>
            {form.secret && t('detail.replaceSecret')}{' '}
            {webhook.enabled && !form.enabled && t('detail.disable')}
          </>
        }
        confirmText={t('common:actions.saveChanges')}
        confirmDisabled={!canWrite}
        onConfirm={() => updateMutation.mutateAsync()}
        onClose={() => setConfirmUpdate(false)}
      />
      <ConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteTitle')}
        message={t('detail.deleteMessage')}
        confirmDisabled={!canWrite}
        onConfirm={() => deleteMutation.mutateAsync()}
        onClose={() => setShowDelete(false)}
      />
    </div>
  );
}
