import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { getFederations } from '../../api/userFederation';
import { CanWrite } from '../../components/PermissionGate';
import { useT, useFormat } from '../../i18n';
import { EmptyState, Ltr, QueryState } from '../../components/ui';

export default function FederationListPage() {
  const { t } = useT('user-federation');
  const format = useFormat();
  const { name } = useParams<{ name: string }>();

  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['user-federations', name],
    queryFn: () => getFederations(name!),
    enabled: !!name,
  });
  const federations = query.data ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-fg">{t('list.title')}</h1>
        <CanWrite>
          <Link
            to={`/console/realms/${name}/user-federation/create`}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('list.addProvider')}
          </Link>
        </CanWrite>
      </div>

      <QueryState
        query={query}
        loading={t('list.loading')}
        failed={t('list.loadFailed')}
        empty={
          federations.length === 0 && <EmptyState title={t('list.empty')} />
        }
      >
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.col.name')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.col.providerType')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.col.enabled')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.col.priority')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.col.lastSync')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {federations.map((fed) => (
                <tr key={fed.id} className="hover:bg-hover">
                  <td className="whitespace-nowrap px-6 py-4">
                    <Link
                      to={`/console/realms/${name}/user-federation/${fed.id}`}
                      className="font-medium text-accent hover:text-accent"
                    >
                      {fed.name}
                    </Link>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span className="inline-flex rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-muted">
                      <Ltr>{fed.providerType.toUpperCase()}</Ltr>
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        fed.enabled
                          ? 'bg-success-soft text-success-fg'
                          : 'bg-danger-soft text-danger-fg'
                      }`}
                    >
                      {fed.enabled
                        ? t('common:status.enabled')
                        : t('common:status.disabled')}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.number(fed.priority)}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {fed.lastSyncAt
                      ? format.dateTime(fed.lastSyncAt)
                      : t('list.never')}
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
