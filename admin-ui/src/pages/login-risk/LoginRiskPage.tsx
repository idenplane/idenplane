import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import {
  getLoginAssessments,
  getLoginRiskDashboard,
  riskLevels,
  riskActions,
} from '../../api/loginRisk';
import PaginationControls from '../../components/PaginationControls';
import {
  Button,
  Card,
  EmptyState,
  Input,
  Ltr,
  QueryState,
} from '../../components/ui';
import { useFormat, useT } from '../../i18n';

const PAGE_SIZE = 50;

function RiskSummary({ realm }: { realm: string }) {
  const { t } = useT('login-risk');
  const format = useFormat();
  const query = useQuery({
    queryKey: ['login-risk-dashboard', realm],
    queryFn: () => getLoginRiskDashboard(realm),
    meta: { feedback: 'local' },
  });
  const { data } = query;

  return (
    <Card className="space-y-4">
      <h2 className="text-lg font-semibold text-fg">{t('overview')}</h2>
      <QueryState
        query={query}
        loading={t('loading')}
        failed={t('dashboardFailed')}
        empty={data?.total === 0 && <EmptyState title={t('noRecent')} />}
      >
        {data && (
          <>
            <p className="text-sm text-muted">
              {t('period', {
                from: format.dateTime(data.period.from),
                to: format.dateTime(data.period.to),
              })}
            </p>
            <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              {(['total', 'avgRiskScore', 'blocked', 'stepUp'] as const).map(
                (key) => (
                  <div key={key}>
                    <dt className="text-sm text-muted">{t(key)}</dt>
                    <dd className="text-2xl font-semibold text-fg">
                      {format.number(data[key])}
                    </dd>
                  </div>
                ),
              )}
            </dl>
            <h3 className="text-sm font-semibold text-fg">
              {t('distribution')}
            </h3>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {riskLevels.map((level) => (
                <div key={level} className="rounded-lg bg-sunken p-3">
                  <div className="flex justify-between text-sm text-fg">
                    <dt>{t(level)}</dt>
                    <dd>{format.number(data.distribution[level])}</dd>
                  </div>
                  <div
                    aria-hidden="true"
                    className="mt-2 h-1.5 overflow-hidden rounded-full bg-line"
                  >
                    <div
                      className="h-full bg-accent"
                      style={{
                        width: `${(100 * data.distribution[level]) / data.total}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </dl>
            <details>
              <summary className="cursor-pointer text-sm font-medium text-accent">
                {t('trend')}
              </summary>
              <div className="mt-2 max-h-64 overflow-auto">
                <table className="w-full text-sm text-fg">
                  <thead className="sticky top-0 bg-sunken">
                    <tr>
                      {(['day', 'total', 'blocked', 'stepUp'] as const).map(
                        (key) => (
                          <th key={key} className="p-2 text-start">
                            {t(key)}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {data.trend.map((day) => (
                      <tr key={day.date} className="border-b border-line">
                        <td className="p-2">
                          <Ltr>{day.date}</Ltr>
                        </td>
                        <td className="p-2">{format.number(day.total)}</td>
                        <td className="p-2">{format.number(day.blocked)}</td>
                        <td className="p-2">{format.number(day.stepUp)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
      </QueryState>
    </Card>
  );
}

const defaults = { userId: '', riskLevel: '', action: '' };

export default function LoginRiskPage() {
  const { name } = useParams<{ name: string }>();
  const { t } = useT('login-risk');
  const format = useFormat();
  const [filters, setFilters] = useState(defaults);
  const [page, setPage] = useState(0);
  function change(next: typeof defaults) {
    setFilters(next);
    setPage(0);
  }
  const query = useQuery({
    queryKey: ['login-risk', name, filters, page],
    queryFn: () =>
      getLoginAssessments(name!, {
        first: page * PAGE_SIZE,
        max: PAGE_SIZE,
        userId: filters.userId.trim() || undefined,
        riskLevel: filters.riskLevel || undefined,
        action: filters.action || undefined,
      }),
    enabled: !!name,
    meta: { feedback: 'local' },
  });
  const { data } = query;
  const total = data?.total ?? 0;
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-fg">{t('title')}</h1>
      {name && <RiskSummary realm={name} />}
      <h2 className="text-lg font-semibold text-fg">{t('assessments')}</h2>
      <div className="flex flex-wrap items-end gap-3">
        <Input
          label={t('userId')}
          dir="ltr"
          value={filters.userId}
          onChange={(e) => change({ ...filters, userId: e.target.value })}
        />
        {(['riskLevel', 'action'] as const).map((field) => (
          <label key={field} className="text-sm text-fg">
            {t(field)}
            <select
              className="mt-1.5 block h-[38px] w-full rounded-lg border border-line-strong bg-surface px-3"
              value={filters[field]}
              onChange={(e) => change({ ...filters, [field]: e.target.value })}
            >
              <option value="">{t('all')}</option>
              {(field === 'riskLevel' ? riskLevels : riskActions).map(
                (value) => (
                  <option key={value} value={value}>
                    {t(value)}
                  </option>
                ),
              )}
            </select>
          </label>
        ))}
        {Object.values(filters).some(Boolean) && (
          <Button variant="secondary" onClick={() => change(defaults)}>
            {t('clear')}
          </Button>
        )}
      </div>
      <QueryState
        query={query}
        loading={t('loading')}
        failed={t('failed')}
        empty={data?.items.length === 0 && <EmptyState title={t('empty')} />}
      >
        <Card padding="none" className="overflow-x-auto">
          <table className="w-full text-sm text-fg">
            <thead className="bg-sunken text-muted">
              <tr>
                {(
                  [
                    'time',
                    'userId',
                    'ipAddress',
                    'riskLevel',
                    'riskScore',
                    'action',
                  ] as const
                ).map((key) => (
                  <th key={key} className="p-4 text-start">
                    {t(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data?.items.map((row) => (
                <tr key={row.id} className="hover:bg-hover">
                  <td className="whitespace-nowrap p-4">
                    <Link
                      to={encodeURIComponent(row.id)}
                      className="font-medium text-accent hover:underline"
                    >
                      {format.dateTime(row.createdAt)}
                    </Link>
                  </td>
                  <td className="p-4">
                    <Ltr>{row.userId}</Ltr>
                  </td>
                  <td className="p-4">
                    <Ltr>{row.ipAddress ?? '—'}</Ltr>
                  </td>
                  <td className="p-4">{t(row.riskLevel)}</td>
                  <td className="p-4">{format.number(row.riskScore)}</td>
                  <td className="p-4">{t(row.action)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </QueryState>
      {(page > 0 || total > PAGE_SIZE) && (
        <PaginationControls
          page={page}
          totalPages={Math.ceil(total / PAGE_SIZE)}
          hasPrev={page > 0}
          hasNext={(page + 1) * PAGE_SIZE < total}
          onPageChange={setPage}
        />
      )}
    </div>
  );
}
