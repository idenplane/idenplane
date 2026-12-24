import { useQuery } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import { getNhiIdentities } from '../../api/nhi';
import type { NhiIdentityType, NhiLifecycleStatus } from '../../types';
import { CanWrite } from '../../components/PermissionGate';
import { useFormat, useT } from '../../i18n';
import { identityTypeBadgeKeys, lifecycleStatusKeys } from './labels';

const identityTypeColors: Record<NhiIdentityType, string> = {
  IOT_DEVICE: 'bg-info-soft text-info-fg',
  AI_AGENT: 'bg-purple-100 text-purple-700',
  SERVICE: 'bg-warning-soft text-warning-fg',
  MACHINE_TO_MACHINE: 'bg-success-soft text-success-fg',
};

const statusColors: Record<NhiLifecycleStatus, string> = {
  PROVISIONING: 'bg-warning-soft text-warning-fg',
  ACTIVE: 'bg-success-soft text-success-fg',
  SUSPENDED: 'bg-warning-soft text-warning-fg',
  DECOMMISSIONED: 'bg-sunken text-muted',
};

export default function NhiListPage() {
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const { t, rich } = useT('nhi');
  const format = useFormat();

  const { data: identities, isLoading, error } = useQuery({
    queryKey: ['nhi-identities', name],
    queryFn: () => getNhiIdentities(name!),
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
            {rich('list.subtitle', { realm: <span className="font-medium">{name}</span> })}
          </p>
        </div>
        <CanWrite>
          <button
            onClick={() => navigate(`/console/realms/${name}/nhi/new`)}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('list.create')}
          </button>
        </CanWrite>
      </div>

      <p className="mb-3 text-sm text-muted">{t('activationHint')}</p>
      <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
        <table className="min-w-full divide-y divide-line" aria-label={t('list.title')}>
          <thead className="bg-sunken">
            <tr>
              <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.col.name')}
              </th>
              <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.col.type')}
              </th>
              <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.col.status')}
              </th>
              <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.col.enabled')}
              </th>
              <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.col.certificate')}
              </th>
              <th scope="col" className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.col.created')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {Array.isArray(identities) && identities.length > 0 ? (
              identities.map((identity) => (
                <tr
                  key={identity.id}
                  onClick={() => navigate(`/console/realms/${name}/nhi/${identity.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigate(`/console/realms/${name}/nhi/${identity.id}`);
                    }
                  }}
                  tabIndex={0}
                  role="button"
                  aria-label={t('list.viewIdentity', { name: identity.name })}
                  className="cursor-pointer hover:bg-hover focus:outline-none focus:ring-2 focus:ring-inset focus:ring-accent"
                >
                  <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-accent">
                    {identity.name}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        identityTypeColors[identity.identityType]
                      }`}
                    >
                      {t(identityTypeBadgeKeys[identity.identityType])}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        statusColors[identity.lifecycleStatus]
                      }`}
                    >
                      {t(lifecycleStatusKeys[identity.lifecycleStatus])}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        identity.enabled
                          ? 'bg-success-soft text-success-fg'
                          : 'bg-sunken text-muted'
                      }`}
                    >
                      {identity.enabled ? t('common:status.yes') : t('common:status.no')}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {identity.certificateFingerprint ? (
                      <span className="text-success">{t('list.certificateActive')}</span>
                    ) : (
                      <span className="text-subtle">{t('common:status.none')}</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.date(identity.createdAt)}
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={6} className="px-6 py-8 text-center text-sm text-subtle">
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
