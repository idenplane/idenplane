import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getInstanceUsage } from '../../api/usage';
import { Card, EmptyState, Input, Ltr, QueryState } from '../../components/ui';
import { useFormat, useT } from '../../i18n';

export default function InstanceUsagePanel() {
  const { t } = useT('system');
  const format = useFormat();
  const currentMonth = new Date().toISOString().slice(0, 7);
  const [month, setMonth] = useState(currentMonth);
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month <= currentMonth;
  const query = useQuery({
    queryKey: ['system-usage', month],
    queryFn: () => getInstanceUsage(month),
    enabled: valid,
    meta: { feedback: 'local' },
  });
  const { data } = query;
  function active(value: number) {
    if (data?.period.pruned) return t('usage.unavailable');
    const number = format.number(value);
    return data?.period.complete ? number : t('usage.minimum', { number });
  }
  return (
    <Card className="mt-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-lg font-semibold text-fg">{t('usage.title')}</h2>
        <Input
          label={t('usage.month')}
          type="month"
          required
          max={currentMonth}
          value={month}
          error={!valid ? t('usage.invalid') : undefined}
          onChange={(e) => setMonth(e.target.value)}
        />
      </div>
      <p className="text-sm text-muted">{t('usage.hint')}</p>
      {valid && (
        <QueryState
          query={query}
          loading={t('usage.loading')}
          failed={t('usage.failed')}
        >
          {data && (
            <>
              <dl className="grid gap-3 sm:grid-cols-3">
                {(['monthlyActiveUsers', 'users', 'realms'] as const).map(
                  (key) => (
                    <div key={key} className="rounded-lg bg-sunken p-4">
                      <dt className="text-sm text-muted">
                        {t(`usage.${key}`)}
                      </dt>
                      <dd className="text-xl font-semibold text-fg">
                        {key === 'monthlyActiveUsers'
                          ? active(data.totals[key])
                          : format.number(data.totals[key])}
                      </dd>
                    </div>
                  ),
                )}
              </dl>
              <div className="space-y-1 text-sm text-muted">
                {data.period.pruned ? (
                  <p className="text-warning-fg">{t('usage.pruned')}</p>
                ) : (
                  <>
                    {!data.period.closed && <p>{t('usage.open')}</p>}
                    {!data.period.complete && (
                      <p className="text-warning-fg">{t('usage.partial')}</p>
                    )}
                  </>
                )}
                {data.tracking.since && (
                  <p>
                    {t('usage.since', {
                      time: format.dateTime(data.tracking.since),
                    })}
                  </p>
                )}
                {data.retention.oldestMonth && (
                  <p>
                    {t('usage.oldest', { month: data.retention.oldestMonth })}
                  </p>
                )}
              </div>
              {data.realms.length === 0 ? (
                <EmptyState title={t('usage.empty')} />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-fg">
                    <thead className="bg-sunken text-muted">
                      <tr>
                        <th className="p-3 text-start">{t('usage.realm')}</th>
                        <th className="p-3 text-end">
                          {t('usage.monthlyActiveUsers')}
                        </th>
                        <th className="p-3 text-end">{t('usage.users')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {data.realms.map((realm) => (
                        <tr key={realm.id}>
                          <th
                            scope="row"
                            className="p-3 text-start font-medium"
                          >
                            <Ltr>{realm.name ?? realm.id}</Ltr>{' '}
                            {realm.deleted && t('usage.deleted')}
                          </th>
                          <td className="p-3 text-end">
                            {active(realm.monthlyActiveUsers)}
                          </td>
                          <td className="p-3 text-end">
                            {format.number(realm.users)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </QueryState>
      )}
    </Card>
  );
}
