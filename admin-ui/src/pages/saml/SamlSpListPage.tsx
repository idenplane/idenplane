import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { getSamlSps } from '../../api/samlServiceProviders';
import { CanWrite } from '../../components/PermissionGate';
import { Ltr } from '../../components/ui';
import { useT } from '../../i18n';
import { getErrorMessage } from '../../utils/getErrorMessage';

export default function SamlSpListPage() {
  const { t } = useT('saml');
  const { name } = useParams<{ name: string }>();

  const { data: providers, isLoading, error } = useQuery({
    queryKey: ['saml-service-providers', name],
    queryFn: () => getSamlSps(name!),
    enabled: !!name,
  });

  const samlPath = `/realms/${encodeURIComponent(name ?? '')}/protocol/saml`;
  const { data: certificate } = useQuery<{ metadataUrl: string; sha256: string; sha1: string }>({
    queryKey: ['saml-idp-certificate', name],
    enabled: !!name,
    queryFn: async () => {
      const response = await fetch(`${samlPath}/certificate/fingerprints`);
      if (!response.ok) throw new Error(String(response.status));
      return response.json();
    },
  });

  const metadataUrl = certificate?.metadataUrl ?? `${window.location.origin}${samlPath}/descriptor`;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-fg">{t('list.title')}</h1>
        <CanWrite>
          <Link
            to={`/console/realms/${name}/saml-providers/create`}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('list.add')}
          </Link>
        </CanWrite>
      </div>

      {name && (
        <div className="space-y-2 rounded-md border border-line bg-surface p-4 text-sm">
          <div>
            <p className="font-medium">{t('list.idpMetadata')}</p>
            <a className="break-all text-accent hover:underline" href={metadataUrl}>
              <Ltr>{metadataUrl}</Ltr>
            </a>
          </div>
          <a className="inline-block text-accent hover:underline" href={`${samlPath}/certificate`} download>
            {t('list.downloadCertificate')}
          </a>
          {certificate && (
            <dl className="space-y-1">
              <dt>{t('list.fingerprintSha256')}</dt>
              <dd className="break-all"><Ltr>{certificate.sha256}</Ltr></dd>
              <dt>{t('list.fingerprintSha1')}</dt>
              <dd className="break-all"><Ltr>{certificate.sha1}</Ltr></dd>
            </dl>
          )}
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
          {t('list.loadFailed', { message: getErrorMessage(error) })}
        </div>
      )}

      {isLoading ? (
        <div className="text-subtle">{t('list.loading')}</div>
      ) : !providers || providers.length === 0 ? (
        <div className="rounded-md border border-line bg-surface p-8 text-center text-subtle">
          {t('list.empty')}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('list.columns.name')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('list.columns.entityId')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('list.columns.enabled')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('list.columns.acsUrl')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {providers.map((sp) => (
                <tr key={sp.id} className="hover:bg-hover">
                  <td className="whitespace-nowrap px-6 py-4">
                    <Link
                      to={`/console/realms/${name}/saml-providers/${sp.id}`}
                      className="font-medium text-accent hover:text-accent"
                    >
                      {sp.name}
                    </Link>
                  </td>
                  <td className="px-6 py-4 text-sm text-subtle">
                    <Ltr>{sp.entityId}</Ltr>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        sp.enabled
                          ? 'bg-success-soft text-success-fg'
                          : 'bg-danger-soft text-danger-fg'
                      }`}
                    >
                      {sp.enabled ? t('common:status.enabled') : t('common:status.disabled')}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-sm text-subtle truncate max-w-xs">
                    <Ltr>{sp.acsUrl}</Ltr>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
