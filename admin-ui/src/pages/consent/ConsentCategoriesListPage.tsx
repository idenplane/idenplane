import { EmptyState, QueryState, Ltr } from '../../components/ui';
import { useQuery } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import { getConsentCategories } from '../../api/consent';
import { CanWrite } from '../../components/PermissionGate';
import { useFormat, useT } from '../../i18n';

export default function ConsentCategoriesListPage() {
  const { t, rich } = useT('consent');
  const format = useFormat();
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();

  const consentCategoriesQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['consentCategories', name],
    queryFn: () => getConsentCategories(name!, true),
    enabled: !!name,
  });
  const { data: consentCategories } = consentCategoriesQuery;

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
            onClick={() =>
              navigate(`/console/realms/${name}/consent-categories/new`)
            }
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('list.create')}
          </button>
        </CanWrite>
      </div>

      <QueryState
        query={consentCategoriesQuery}
        loading={t('list.loading')}
        failed={t('list.loadFailed')}
        empty={
          consentCategories?.length === 0 && (
            <EmptyState title={t('list.empty')} />
          )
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
                  {t('list.columns.key')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.description')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.required')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('detail.version')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.created')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {consentCategories?.map((category) => (
                <tr
                  key={category.id}
                  onClick={() =>
                    navigate(
                      `/console/realms/${name}/consent-categories/${category.id}`,
                    )
                  }
                  className="cursor-pointer hover:bg-hover"
                >
                  <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-accent">
                    {category.displayName}{' '}
                    {category.enabled === false && (
                      <span className="text-subtle">
                        {t('common:status.disabled')}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <code className="rounded bg-sunken px-1.5 py-0.5 text-xs text-muted">
                      {category.key}
                    </code>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                    {category.description || '-'}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        category.required
                          ? 'bg-warning-soft text-warning-fg'
                          : 'bg-sunken text-muted'
                      }`}
                    >
                      {category.required
                        ? t('common:status.yes')
                        : t('common:status.no')}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    <Ltr>{category.policyVersion ?? '-'}</Ltr>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.date(category.createdAt)}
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
