import { useQuery } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import { getProxyApplications } from '../../api/proxyApplications';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { CanWrite } from '../../components/PermissionGate';
import { Ltr } from '../../components/ui';
import { useT } from '../../i18n';

export default function ProxyApplicationListPage() {
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const { t, rich } = useT('proxy-applications');

  const {
    data: applications,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['proxy-applications', name],
    queryFn: () => getProxyApplications(name!),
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
        {getErrorMessage(error, t('list.loadFailed'))}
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
              realm: (
                <span className="font-medium">
                  <Ltr>{name}</Ltr>
                </span>
              ),
            })}
          </p>
        </div>
        <CanWrite>
          <button
            onClick={() =>
              navigate(`/console/realms/${name}/proxy-applications/new`)
            }
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('list.add')}
          </button>
        </CanWrite>
      </div>

      <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
        <table
          className="min-w-full divide-y divide-line"
          aria-label={t('list.tableLabel')}
        >
          <thead className="bg-sunken">
            <tr>
              <th
                scope="col"
                className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
              >
                {t('list.table.slug')}
              </th>
              <th
                scope="col"
                className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
              >
                {t('list.table.name')}
              </th>
              <th
                scope="col"
                className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
              >
                {t('list.table.cookieDomain')}
              </th>
              <th
                scope="col"
                className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
              >
                {t('list.table.enabled')}
              </th>
              <th
                scope="col"
                className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle"
              >
                {t('list.table.callback')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {applications && applications.length > 0 ? (
              applications.map(
                ({ application, callbackRegistered }) => (
                  <tr
                    key={application.id}
                    onClick={() =>
                      navigate(
                        `/console/realms/${name}/proxy-applications/${application.slug}`,
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        navigate(
                          `/console/realms/${name}/proxy-applications/${application.slug}`,
                        );
                      }
                    }}
                    tabIndex={0}
                    role="button"
                    aria-label={t('list.viewLabel', { name: application.name || application.slug })}
                    className="cursor-pointer hover:bg-hover focus:outline-none focus:ring-2 focus:ring-inset focus:ring-accent"
                  >
                    <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-accent">
                      <Ltr>{application.slug}</Ltr>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                      {application.name || '-'}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                      <Ltr>{application.cookieDomain}</Ltr>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                          application.enabled
                            ? 'bg-success-soft text-success-fg'
                            : 'bg-danger-soft text-danger-fg'
                        }`}
                      >
                        {application.enabled ? t('common:status.enabled') : t('common:status.disabled')}
                      </span>
                    </td>
                    {/*
                      Surfaced in the list, not just on the detail page: an
                      unregistered callback means login fails at the very last
                      step, and an admin should be able to see that at a glance
                      rather than after a user reports it.
                    */}
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      {callbackRegistered ? (
                        <span className="inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">
                          {t('list.registered')}
                        </span>
                      ) : (
                        <span
                          className="inline-flex rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-fg"
                          title={t('list.notRegisteredHint')}
                        >
                          {t('list.notRegistered')}
                        </span>
                      )}
                    </td>
                  </tr>
                ),
              )
            ) : (
              <tr>
                <td
                  colSpan={5}
                  className="px-6 py-12 text-center text-sm text-subtle"
                >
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
