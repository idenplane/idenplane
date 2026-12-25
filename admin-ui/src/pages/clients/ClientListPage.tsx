import { useQuery } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import { getClients } from '../../api/clients';
import { CanWrite } from '../../components/PermissionGate';
import { Ltr, QueryState, EmptyState } from '../../components/ui';
import { useFormat, useT } from '../../i18n';

export default function ClientListPage() {
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const { t, rich } = useT('clients');
  const format = useFormat();

  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['clients', name],
    queryFn: () => getClients(name!),
    enabled: !!name,
  });

  const clients = query.data ?? [];
  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('list.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('list.subtitle', {
              realm: <Ltr className="font-medium">{name}</Ltr>,
            })}
          </p>
        </div>
        <CanWrite>
          <button
            onClick={() => navigate(`/console/realms/${name}/clients/new`)}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('list.create')}
          </button>
        </CanWrite>
      </div>

      <QueryState
        query={query}
        loading={t('list.loading')}
        failed={t('list.loadFailed')}
        empty={!clients.length && <EmptyState title={t('list.empty')} />}
      >
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table
            className="min-w-full divide-y divide-line"
            aria-label={t('list.title')}
          >
            <thead className="bg-sunken">
              <tr>
                <th
                  scope="col"
                  className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                >
                  {t('list.columns.clientId')}
                </th>
                <th
                  scope="col"
                  className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                >
                  {t('list.columns.name')}
                </th>
                <th
                  scope="col"
                  className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                >
                  {t('list.columns.type')}
                </th>
                <th
                  scope="col"
                  className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                >
                  {t('list.columns.enabled')}
                </th>
                <th
                  scope="col"
                  className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
                >
                  {t('list.columns.created')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {clients.map((client) => (
                <tr
                  key={client.id}
                  onClick={() =>
                    navigate(
                      `/console/realms/${name}/clients/${client.clientId}`,
                    )
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigate(
                        `/console/realms/${name}/clients/${client.clientId}`,
                      );
                    }
                  }}
                  tabIndex={0}
                  role="button"
                  aria-label={t('list.viewClient', {
                    name: client.name || client.clientId,
                  })}
                  className="cursor-pointer hover:bg-hover focus:outline-none focus:ring-2 focus:ring-inset focus:ring-accent"
                >
                  <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-accent">
                    {client.clientId}
                    {client.dynamicallyRegistered && (
                      <span className="ms-2 inline-flex rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-fg">
                        {t('list.registered')}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                    {client.name || '-'}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        client.clientType === 'CONFIDENTIAL'
                          ? 'bg-purple-100 text-purple-700'
                          : 'bg-info-soft text-info-fg'
                      }`}
                    >
                      {client.clientType === 'CONFIDENTIAL'
                        ? t('clientType.confidential')
                        : client.clientType === 'PUBLIC'
                          ? t('clientType.public')
                          : client.clientType}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        client.enabled
                          ? 'bg-success-soft text-success-fg'
                          : 'bg-sunken text-muted'
                      }`}
                    >
                      {client.enabled
                        ? t('common:status.yes')
                        : t('common:status.no')}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.date(client.createdAt)}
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
