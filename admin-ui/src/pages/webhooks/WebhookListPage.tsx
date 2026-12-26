import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { getWebhooks } from '../../api/webhooks';
import { CanWrite } from '../../components/PermissionGate';
import { EmptyState, Ltr, QueryState } from '../../components/ui';
import { useFormat, useT } from '../../i18n';

export default function WebhookListPage() {
  const { name } = useParams<{ name: string }>();
  const { t } = useT('webhooks');
  const format = useFormat();

  const webhooks = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['webhooks', name],
    queryFn: () => getWebhooks(name!),
    enabled: !!name,
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-fg">{t('list.title')}</h1>
        <CanWrite>
          <Link
            to={`/console/realms/${name}/webhooks/new`}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('list.add')}
          </Link>
        </CanWrite>
      </div>

      <QueryState
        query={webhooks}
        loading={t('list.loading')}
        failed={t('list.loadFailed')}
        empty={
          webhooks.data?.length === 0 && <EmptyState title={t('list.empty')} />
        }
      >
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.url')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.description')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.events')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.status')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.created')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {webhooks.data?.map((webhook) => (
                <tr key={webhook.id} className="hover:bg-hover">
                  <td className="whitespace-nowrap px-6 py-4">
                    <Link
                      to={`/console/realms/${name}/webhooks/${webhook.id}`}
                      className="font-medium text-accent hover:text-accent"
                    >
                      <Ltr>{webhook.url}</Ltr>
                    </Link>
                  </td>
                  <td className="px-6 py-4 text-sm text-subtle">
                    {webhook.description || '-'}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span className="inline-flex rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-muted">
                      {t('list.eventCount', {
                        count: webhook.eventTypes.length,
                      })}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        webhook.enabled
                          ? 'bg-success-soft text-success-fg'
                          : 'bg-danger-soft text-danger-fg'
                      }`}
                    >
                      {webhook.enabled
                        ? t('common:status.enabled')
                        : t('common:status.disabled')}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.date(webhook.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </QueryState>
    </div>
  );
}
