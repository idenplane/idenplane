import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { listAuditStreams } from '../../api/auditStreams';
import { CanWrite } from '../../components/PermissionGate';
import { Badge, Card, EmptyState, Ltr, QueryState } from '../../components/ui';
import { useFormat, useT } from '../../i18n';

export default function AuditStreamsPage() {
  const { name } = useParams<{ name: string }>();
  const { t } = useT('audit-streams');
  const format = useFormat();
  const query = useQuery({
    queryKey: ['audit-streams', name],
    queryFn: () => listAuditStreams(name!),
    enabled: !!name,
    meta: { feedback: 'local' },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-fg">{t('title')}</h1>
        <CanWrite>
          <Link
            to="new"
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-on-accent hover:bg-accent-hover"
          >
            {t('create')}
          </Link>
        </CanWrite>
      </div>
      <p className="text-sm text-muted">{t('description')}</p>
      <QueryState
        query={query}
        loading={t('loading')}
        failed={t('failed')}
        empty={query.data?.length === 0 && <EmptyState title={t('empty')} />}
      >
        <Card padding="none" className="overflow-x-auto">
          <table className="w-full text-start text-sm text-fg">
            <thead className="bg-sunken text-muted">
              <tr>
                {(['name', 'type', 'status', 'updated'] as const).map((key) => (
                  <th key={key} className="px-4 py-3 text-start">
                    {t(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {query.data?.map((stream) => (
                <tr key={stream.id} className="hover:bg-hover">
                  <td className="p-4">
                    <Link
                      className="font-medium text-accent hover:underline"
                      to={encodeURIComponent(stream.id)}
                    >
                      <bdi>{stream.name || stream.id}</bdi>
                    </Link>
                  </td>
                  <td className="p-4">
                    <Ltr>{t(stream.streamType)}</Ltr>
                  </td>
                  <td className="p-4">
                    <Badge variant={stream.enabled ? 'success' : 'neutral'}>
                      {stream.enabled
                        ? t('common:status.enabled')
                        : t('common:status.disabled')}
                    </Badge>
                  </td>
                  <td className="p-4">{format.dateTime(stream.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </QueryState>
    </div>
  );
}
