import { useQuery } from '@tanstack/react-query';
import type { ThemeVersion } from '../../types/theme';
import { getThemeVersions } from '../../api/themes';
import { useFormat, useT } from '../../i18n';
import { Button, EmptyState, QueryState } from '../../components/ui';

interface ThemeVersionHistoryProps {
  themeId: string;
  realmName: string;
  onRollback?: (version: ThemeVersion) => void;
  currentVersion?: number;
  restoring?: number;
  busy?: boolean;
}

export default function ThemeVersionHistory({
  themeId,
  realmName,
  onRollback,
  currentVersion,
  restoring,
  busy,
}: ThemeVersionHistoryProps) {
  const { t } = useT('theme-builder');
  const format = useFormat();
  const query = useQuery({
    queryKey: ['theme-versions', realmName, themeId],
    queryFn: () => getThemeVersions(realmName, themeId),
    enabled: !!themeId,
    meta: { feedback: 'local' },
  });
  const versions = query.data ?? [];

  const formatTimestamp = (timestamp: string): string => {
    const date = new Date(timestamp);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) {
      return t('history.justNow');
    } else if (diffDays < 7) {
      return format.relative(date, now);
    } else {
      return format.date(date, {
        month: 'short',
        day: 'numeric',
        year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
        hour: 'numeric',
        minute: '2-digit',
      });
    }
  };

  const formatFullDate = (timestamp: string): string => {
    return format.dateTime(timestamp, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  return (
    <div
      className="flex h-full flex-col bg-surface"
      data-testid="theme-version-history"
    >
      {/* Header */}
      <div className="border-b border-line px-4 py-3">
        <h2 className="text-base font-semibold text-fg">
          {t('history.title')}
        </h2>
        <p className="mt-1 text-sm text-subtle">{t('history.subtitle')}</p>
      </div>

      {/* Version list */}
      <div className="flex-1 overflow-y-auto">
        <QueryState
          query={query}
          loading={t('history.loading')}
          failed={t('history.loadFailed')}
          empty={
            versions.length === 0 && (
              <EmptyState
                title={t('history.empty')}
                hint={t('history.emptyHint')}
              />
            )
          }
        >
          <div className="divide-y divide-line">
            {versions.map((version, index) => {
              const isCurrent =
                currentVersion !== undefined &&
                version.version === currentVersion;

              return (
                <div
                  key={version.id}
                  className={`p-4 transition-colors ${
                    isCurrent ? 'bg-accent-soft' : 'hover:bg-hover'
                  }`}
                  data-testid={`version-item-${version.id}`}
                >
                  <div className="flex items-start justify-between">
                    <div className="flex items-start gap-3">
                      {/* Version badge */}
                      <div className="flex flex-col items-center">
                        <div
                          className={`flex h-8 w-8 items-center justify-center rounded-full ${
                            isCurrent
                              ? 'bg-accent text-white'
                              : 'bg-sunken text-muted'
                          }`}
                        >
                          <span className="text-sm font-semibold">
                            {t('history.versionBadge', {
                              version: version.version,
                            })}
                          </span>
                        </div>
                        {index < versions.length - 1 && (
                          <div className="h-4 w-0.5 bg-active" />
                        )}
                      </div>

                      {/* Version details */}
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-medium text-fg">
                            {t('history.version', { version: version.version })}
                          </h3>
                          {isCurrent && (
                            <span className="inline-flex items-center rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent">
                              {t('history.current')}
                            </span>
                          )}
                        </div>

                        {version.changes && (
                          <p className="mt-1 text-sm text-muted">
                            {version.changes}
                          </p>
                        )}

                        <div className="mt-2 flex items-center gap-3 text-xs text-subtle">
                          <span
                            className="flex items-center gap-1"
                            title={formatFullDate(version.createdAt)}
                          >
                            <svg
                              className="h-3.5 w-3.5"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                              />
                            </svg>
                            {formatTimestamp(version.createdAt)}
                          </span>

                          {version.createdBy && (
                            <span className="flex items-center gap-1">
                              <svg
                                className="h-3.5 w-3.5"
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  strokeWidth={2}
                                  d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"
                                />
                              </svg>
                              {version.createdBy}
                            </span>
                          )}
                        </div>

                        {/* Changes summary */}
                        <div className="mt-2 flex flex-wrap gap-2">
                          <span
                            className="inline-flex items-center rounded-full bg-sunken px-2 py-0.5 text-xs text-muted"
                            title={t('history.stylesChanged')}
                          >
                            <svg
                              className="me-1 h-3 w-3"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M7 21a4 4 0 01-4-4V5a2 2 0 012-2h4a2 2 0 012 2v12a4 4 0 01-4 4zm0 0h12a2 2 0 002-2v-4a2 2 0 00-2-2h-2.343M11 7.343l1.657-1.657a2 2 0 012.828 0l2.829 2.829a2 2 0 010 2.828l-8.486 8.485M7 17h.01"
                              />
                            </svg>
                            {t('history.styles')}
                          </span>
                          <span
                            className="inline-flex items-center rounded-full bg-sunken px-2 py-0.5 text-xs text-muted"
                            title={t('history.componentsChanged')}
                          >
                            <svg
                              className="me-1 h-3 w-3"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z"
                              />
                            </svg>
                            {t('history.components', {
                              count: version.components?.length || 0,
                            })}
                          </span>
                          <span
                            className="inline-flex items-center rounded-full bg-sunken px-2 py-0.5 text-xs text-muted"
                            title={t('history.settingsChanged')}
                          >
                            <svg
                              className="me-1 h-3 w-3"
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
                              />
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                              />
                            </svg>
                            {t('history.settings')}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Actions */}
                    {!isCurrent && onRollback && (
                      <Button
                        size="sm"
                        className="mt-2"
                        onClick={() => onRollback(version)}
                        disabled={busy}
                        loading={restoring === version.version}
                        loadingLabel={t('history.restoring')}
                        data-testid={`rollback-button-${version.id}`}
                      >
                        {t('history.restore')}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </QueryState>
      </div>

      {/* Footer with refresh */}
      <div className="border-t border-line px-4 py-3">
        <div className="flex items-center justify-between">
          <p className="text-xs text-subtle">
            {t('history.saved', { count: versions.length })}
          </p>
          <button
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            aria-busy={query.isFetching}
            className="flex items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-muted hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
            data-testid="refresh-versions"
          >
            <svg
              className={`h-4 w-4 ${query.isFetching ? 'animate-spin' : ''}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
            {t('common:actions.refresh')}
          </button>
        </div>
      </div>
    </div>
  );
}
