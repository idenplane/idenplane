import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { getOrganizations } from '../../api/organizations';
import { CanWrite } from '../../components/PermissionGate';
import { useFormat, useT } from '../../i18n';
import OrganizationPortalSetting from './OrganizationPortalSetting';
import { EmptyState, QueryState } from '../../components/ui';

export default function OrganizationListPage() {
  const { t } = useT('organizations');
  const format = useFormat();
  const { name } = useParams<{ name: string }>();

  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['organizations', name],
    queryFn: () => getOrganizations(name!),
    enabled: !!name,
  });
  const organizations = query.data ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-fg">{t('list.title')}</h1>
        <CanWrite>
          <Link
            to={`/console/realms/${name}/organizations/new`}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('list.create')}
          </Link>
        </CanWrite>
      </div>

      {name && <OrganizationPortalSetting key={name} realmName={name} />}

      <QueryState
        query={query}
        loading={t('list.loading')}
        failed={t('list.loadFailed')}
        empty={
          organizations.length === 0 && <EmptyState title={t('list.empty')} />
        }
      >
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.name')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.displayName')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.members')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.status')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.created')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {organizations.map((org) => (
                <tr key={org.id} className="hover:bg-hover">
                  <td className="whitespace-nowrap px-6 py-4">
                    <Link
                      to={`/console/realms/${name}/organizations/${org.slug}`}
                      className="font-medium text-accent hover:text-accent"
                    >
                      {org.name}
                    </Link>
                  </td>
                  <td className="px-6 py-4 text-sm text-subtle">
                    {org.displayName || '-'}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    -
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        org.enabled
                          ? 'bg-success-soft text-success-fg'
                          : 'bg-danger-soft text-danger-fg'
                      }`}
                    >
                      {org.enabled
                        ? t('common:status.enabled')
                        : t('common:status.disabled')}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.date(org.createdAt)}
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
