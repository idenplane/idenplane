import { useQuery } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import type { ClientScope } from '../../types';
import { getClientScopes } from '../../api/clientScopes';
import { CanWrite } from '../../components/PermissionGate';
import { useFormat, useT } from '../../i18n';
import { Ltr } from '../../components/ui';

export default function ClientScopeListPage() {
  const { t, rich } = useT('client-scopes');
  const format = useFormat();
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();

  const { data: clientScopes, isLoading, error } = useQuery({
    queryKey: ['clientScopes', name],
    queryFn: () => getClientScopes(name!),
    enabled: !!name,
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">{t('list.loading')}</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        {t('list.loadFailed')}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('list.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('list.subtitle', {
              realm: <Ltr>{name}</Ltr>,
              b: (chunks) => <span className="font-medium">{chunks}</span>,
            })}
          </p>
        </div>
        <CanWrite>
          <button
            onClick={() => navigate(`/console/realms/${name}/client-scopes/create`)}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('list.create')}
          </button>
        </CanWrite>
      </div>

      <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
        <table className="min-w-full divide-y divide-line">
          <thead className="bg-sunken">
            <tr>
              <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.columns.name')}
              </th>
              <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.columns.description')}
              </th>
              <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.columns.protocol')}
              </th>
              <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.columns.builtIn')}
              </th>
              <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.columns.created')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {clientScopes && clientScopes.length > 0 ? (
              clientScopes.map((scope: ClientScope) => (
                <tr
                  key={scope.id}
                  onClick={() => navigate(`/console/realms/${name}/client-scopes/${scope.id}`)}
                  className="cursor-pointer hover:bg-hover"
                >
                  <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-accent">
                    {scope.name}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                    {scope.description || '-'}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                    {scope.protocol}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        scope.builtIn
                          ? 'bg-success-soft text-success-fg'
                          : 'bg-sunken text-muted'
                      }`}
                    >
                      {scope.builtIn ? t('common:status.yes') : t('common:status.no')}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.date(scope.createdAt)}
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={5} className="px-6 py-8 text-center text-sm text-subtle">
                  {t('list.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
