import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { getSamlSps } from '../../api/samlServiceProviders';
import { CanWrite } from '../../components/PermissionGate';
import { useT } from '../../i18n';
import { normalizeApiError } from '../../api/errors';
import { useActionMutation } from '../../hooks/useActionMutation';
import {
  Alert,
  Button,
  EmptyState,
  Ltr,
  QueryState,
} from '../../components/ui';

export default function SamlSpListPage() {
  const { t } = useT('saml');
  const { name } = useParams<{ name: string }>();

  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['saml-service-providers', name],
    queryFn: () => getSamlSps(name!),
    enabled: !!name,
  });
  const providers = query.data ?? [];

  const samlPath = `/realms/${encodeURIComponent(name ?? '')}/protocol/saml`;
  const fingerprints = useQuery<{
    metadataUrl: string;
    sha256: string;
    sha1: string;
  }>({
    meta: { feedback: 'local' },
    queryKey: ['saml-idp-certificate', name],
    enabled: !!name,
    queryFn: async () => {
      const response = await fetch(`${samlPath}/certificate/fingerprints`);
      if (!response.ok) throw response;
      return response.json();
    },
  });

  const download = useActionMutation({
    feedback: 'local',
    mutationFn: async () => {
      const response = await fetch(`${samlPath}/certificate`);
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw Object.assign(new Error(), {
          status: response.status,
          data,
        });
      }
      const href = URL.createObjectURL(await response.blob());
      try {
        const link = document.createElement('a');
        link.href = href;
        link.download = 'saml-signing-certificate.pem';
        link.click();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(href), 0);
      }
    },
  });
  const certificate = fingerprints.data;
  const metadataUrl =
    certificate?.metadataUrl ??
    `${window.location.origin}${samlPath}/descriptor`;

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
            <a
              className="break-all text-accent hover:underline"
              href={metadataUrl}
            >
              <Ltr>{metadataUrl}</Ltr>
            </a>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => download.mutate()}
            loading={download.isPending}
          >
            {t('list.downloadCertificate')}
          </Button>
          {download.isSuccess && (
            <p role="status">{t('list.downloadStarted')}</p>
          )}
          {download.isError && (
            <Alert>
              {
                normalizeApiError(download.error, {
                  fallback: t('list.downloadFailed'),
                }).message
              }
            </Alert>
          )}
          <QueryState
            query={fingerprints}
            loading={t('common:status.loading')}
            failed={t('list.fingerprintsFailed')}
          >
            {certificate && (
              <dl className="space-y-1">
                <dt>{t('list.fingerprintSha256')}</dt>
                <dd className="break-all">
                  <Ltr>{certificate.sha256}</Ltr>
                </dd>
                <dt>{t('list.fingerprintSha1')}</dt>
                <dd className="break-all">
                  <Ltr>{certificate.sha1}</Ltr>
                </dd>
              </dl>
            )}
          </QueryState>
        </div>
      )}

      <QueryState
        query={query}
        loading={t('list.loading')}
        failed={t('list.loadFailed')}
        empty={providers.length === 0 && <EmptyState title={t('list.empty')} />}
      >
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.name')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.entityId')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.enabled')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                  {t('list.columns.acsUrl')}
                </th>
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
                      {sp.enabled
                        ? t('common:status.enabled')
                        : t('common:status.disabled')}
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
      </QueryState>
    </div>
  );
}
