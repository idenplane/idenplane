import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { getLoginAssessment } from '../../api/loginRisk';
import { Card, EmptyState, Ltr, QueryState } from '../../components/ui';
import { useFormat, useT, type TranslationKey } from '../../i18n';

export default function LoginRiskDetailPage() {
  const { name, id } = useParams<{ name: string; id: string }>();
  const { t } = useT('login-risk');
  const format = useFormat();
  const query = useQuery({
    queryKey: ['login-assessment', name, id],
    queryFn: () => getLoginAssessment(name!, id!),
    enabled: !!name && !!id,
    meta: { feedback: 'local' },
  });
  const { data } = query;
  return (
    <div className="space-y-6">
      <Link
        className="text-sm font-medium text-accent hover:underline"
        to={`/console/realms/${name}/login-risk`}
      >
        {t('title')}
      </Link>
      <h1 className="text-2xl font-bold text-fg">{t('detail')}</h1>
      <QueryState
        query={query}
        loading={t('loading')}
        failed={t('detailFailed')}
        notFound={t('notFound')}
      >
        {data && (
          <>
            <Card>
              <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {Object.entries({
                  time: format.dateTime(data.createdAt),
                  riskLevel: t(data.riskLevel),
                  riskScore: format.number(data.riskScore),
                  action: t(data.action),
                  userId: data.userId,
                  loginEventId: data.loginEventId,
                  ipAddress: data.ipAddress,
                  geoLocation: data.geoLocation,
                  deviceFingerprint: data.deviceFingerprint,
                  userAgent: data.userAgent,
                  id: data.id,
                }).map(([key, value]) => (
                  <div key={key}>
                    <dt className="text-sm text-muted">
                      {t(key as TranslationKey<'login-risk'>)}
                    </dt>
                    <dd className="break-words font-medium text-fg">
                      <bdi>{value ?? '—'}</bdi>
                    </dd>
                  </div>
                ))}
              </dl>
            </Card>
            <h2 className="text-lg font-semibold text-fg">{t('signals')}</h2>
            {data.signals.length === 0 ? (
              <EmptyState title={t('noSignals')} />
            ) : (
              <Card padding="none" className="overflow-x-auto">
                <table className="w-full text-sm text-fg">
                  <thead className="bg-sunken text-muted">
                    <tr>
                      {(
                        [
                          'signal',
                          'triggered',
                          'riskScore',
                          'weight',
                          'reason',
                        ] as const
                      ).map((key) => (
                        <th key={key} className="p-4 text-start">
                          {t(key)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {data.signals.map((signal) => (
                      <tr key={signal.name}>
                        <td className="p-4">
                          <Ltr>{signal.name}</Ltr>
                        </td>
                        <td className="p-4">
                          {t(
                            signal.triggered
                              ? 'common:status.yes'
                              : 'common:status.no',
                          )}
                        </td>
                        <td className="p-4">{format.number(signal.score)}</td>
                        <td className="p-4">{format.number(signal.weight)}</td>
                        <td className="p-4">
                          <bdi>{signal.reason}</bdi>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            )}
          </>
        )}
      </QueryState>
    </div>
  );
}
