import { useQuery } from '@tanstack/react-query';
import { getFailedLoginHeatmap } from '../../api/stats';
import { EmptyState, QueryState, Card } from '../ui';
import { useFormat, useT } from '../../i18n';

const HOUR_MARKERS = [0, 6, 12, 18];

interface FailedLoginHeatmapProps {
  realmName: string;
}

export default function FailedLoginHeatmap({
  realmName,
}: FailedLoginHeatmapProps) {
  const { t } = useT('dashboard');
  const format = useFormat();
  const dayLabels = format.weekdays('short');
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['failedLoginHeatmap', realmName],
    queryFn: () => getFailedLoginHeatmap(realmName),
    staleTime: 60_000,
  });

  const { data } = query;
  return (
    <div>
      <h2 className="mb-3 text-base font-semibold text-fg">
        {t('heatmap.title')}
      </h2>
      <Card padding="sm">
        <QueryState
          query={query}
          loading={t('common:status.loading')}
          failed={t('heatmap.failed')}
          empty={
            data?.totalFailures === 0 && (
              <EmptyState
                title={t('heatmap.empty', {
                  days: t('heatmap.days', { count: data.windowDays }),
                })}
              />
            )
          }
        >
          {data && (
            <div className="overflow-x-auto">
              <div className="min-w-[640px]">
                {/* Hour axis */}
                <div
                  className="ms-10 mb-1 grid text-[10px] text-subtle"
                  style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}
                >
                  {Array.from({ length: 24 }, (_, hour) => (
                    <span key={hour} className="text-center">
                      {HOUR_MARKERS.includes(hour) ? hour : ''}
                    </span>
                  ))}
                </div>

                {data.heatmap.map((row, day) => {
                  const max = Math.max(1, ...data.heatmap.flat());
                  return (
                    <div key={day} className="flex items-center gap-0">
                      <span className="w-10 shrink-0 text-[11px] font-medium text-subtle">
                        {dayLabels[day]}
                      </span>
                      <div
                        className="grid flex-1 gap-px"
                        style={{
                          gridTemplateColumns: 'repeat(24, minmax(0, 1fr))',
                        }}
                      >
                        {row.map((count, hour) => (
                          <div
                            key={hour}
                            role="img"
                            aria-label={t('heatmap.cellLabel', {
                              day: dayLabels[day],
                              hour,
                              failures: t('heatmap.failures', { count }),
                            })}
                            title={t('heatmap.cellTitle', {
                              day: dayLabels[day],
                              hour,
                              failures: t('heatmap.failures', { count }),
                            })}
                            className="aspect-square rounded-[2px] bg-danger"
                            style={{
                              opacity:
                                count === 0
                                  ? 0.06
                                  : 0.15 + 0.85 * (count / max),
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })}

                <p className="mt-3 text-xs text-subtle">
                  {t('heatmap.summary', {
                    failures: t('heatmap.failures', {
                      count: data.totalFailures,
                    }),
                    days: t('heatmap.days', { count: data.windowDays }),
                  })}
                </p>
              </div>
            </div>
          )}
        </QueryState>
      </Card>
    </div>
  );
}
