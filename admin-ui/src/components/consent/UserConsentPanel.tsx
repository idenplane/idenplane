import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getUserConsents, getUserConsentHistory, type UserConsent } from '../../api/consent';
import { useFormat, useT } from '../../i18n';
import { Ltr } from '../ui';

interface UserConsentPanelProps {
  realmName: string;
  userId: string;
  username: string;
}

const PAGE_SIZE = 20;

const DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
};

type ActionKey = 'granted' | 'revoked' | 'updated' | 'expired';
const ACTIONS: readonly ActionKey[] = ['granted', 'revoked', 'updated', 'expired'];

export default function UserConsentPanel({ realmName, userId, username }: UserConsentPanelProps) {
  const { t, rich } = useT('consent');
  const format = useFormat();
  const [activeTab, setActiveTab] = useState<'current' | 'history'>('current');
  const [historyPage, setHistoryPage] = useState(1);

  const { data: consents, isLoading: loadingConsents } = useQuery({
    queryKey: ['userConsents', realmName, userId],
    queryFn: () => getUserConsents(realmName, userId),
    enabled: !!realmName && !!userId,
  });

  const { data: historyData, isLoading: loadingHistory } = useQuery({
    queryKey: ['userConsentHistory', realmName, userId, historyPage],
    queryFn: () => getUserConsentHistory(realmName, userId, historyPage, PAGE_SIZE),
    enabled: !!realmName && !!userId,
  });

  const formatAction = (action: string): string => {
    const a = action.toLowerCase() as ActionKey;
    return ACTIONS.includes(a) ? t(`userPanel.action.${a}`) : action;
  };

  if (loadingConsents && loadingHistory) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">{t('userPanel.loading')}</div>
      </div>
    );
  }

  const hasConsents = consents && consents.length > 0;
  const hasHistory = historyData && historyData.history.length > 0;
  const pageSize = historyData?.pageSize ?? PAGE_SIZE;
  const total = historyData?.total ?? 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-fg">{t('userPanel.title')}</h2>
          <p className="mt-1 text-sm text-subtle">
            {rich('userPanel.subtitle', { username: <Ltr>{username}</Ltr> })}
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-line">
        <nav className="-mb-px flex space-x-8">
          <button
            onClick={() => setActiveTab('current')}
            className={`border-b-2 px-1 pb-4 text-sm font-medium ${
              activeTab === 'current'
                ? 'border-accent text-accent'
                : 'border-transparent text-subtle hover:border-line-strong hover:text-fg'
            }`}
          >
            {t('userPanel.currentTab', { n: format.number(consents?.length ?? 0) })}
          </button>
          <button
            onClick={() => setActiveTab('history')}
            className={`border-b-2 px-1 pb-4 text-sm font-medium ${
              activeTab === 'history'
                ? 'border-accent text-accent'
                : 'border-transparent text-subtle hover:border-line-strong hover:text-fg'
            }`}
          >
            {t('userPanel.historyTab')}
          </button>
        </nav>
      </div>

      {/* Current Consents Tab — one card per client, listing granted scopes */}
      {activeTab === 'current' && (
        <div className="space-y-4">
          {hasConsents ? (
            <div className="space-y-4">
              {consents.map((consent: UserConsent) => (
                <div
                  key={consent.id}
                  className="rounded-lg border border-line bg-surface p-4 shadow-sm"
                >
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-base font-medium text-fg">
                      {consent.clientName}
                    </h3>
                    <span className="inline-flex rounded-full bg-success-soft px-2.5 py-0.5 text-xs font-medium text-success-fg">
                      {t('userPanel.active')}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {consent.scopes.length > 0 ? (
                      consent.scopes.map((scope) => (
                        <Ltr
                          key={scope}
                          className="inline-flex rounded-md bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent"
                        >
                          {scope}
                        </Ltr>
                      ))
                    ) : (
                      <span className="text-xs text-subtle">{t('userPanel.noScopes')}</span>
                    )}
                  </div>
                  <p className="mt-3 text-xs text-subtle">
                    {t('userPanel.granted', { date: format.date(consent.createdAt, DATE_OPTIONS) })}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              title={t('userPanel.empty.title')}
              message={t('userPanel.empty.message')}
            />
          )}
        </div>
      )}

      {/* Consent History Tab */}
      {activeTab === 'history' && (
        <div className="space-y-4">
          {hasHistory ? (
            <>
              <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
                <table className="min-w-full divide-y divide-line">
                  <thead className="bg-sunken">
                    <tr>
                      <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                        {t('userPanel.history.action')}
                      </th>
                      <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                        {t('userPanel.history.client')}
                      </th>
                      <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                        {t('userPanel.history.scopes')}
                      </th>
                      <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                        {t('userPanel.history.date')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {historyData.history.map((entry) => (
                      <tr key={entry.id} className="hover:bg-hover">
                        <td className="whitespace-nowrap px-4 py-3 text-sm">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${actionClass(
                              entry.action,
                            )}`}
                          >
                            {formatAction(entry.action)}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-sm text-muted">
                          {entry.clientName}
                        </td>
                        <td className="px-4 py-3 text-sm text-subtle">
                          {entry.scopes.length > 0 ? <Ltr>{entry.scopes.join(', ')}</Ltr> : '-'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-sm text-subtle">
                          {format.date(entry.createdAt, DATE_OPTIONS)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              <div className="flex items-center justify-between">
                <p className="text-sm text-subtle">
                  {t('userPanel.pagination', {
                    from: format.number((historyPage - 1) * pageSize + 1),
                    to: format.number(Math.min(historyPage * pageSize, total)),
                    total: format.number(total),
                  })}
                </p>
                <div className="flex gap-2">
                  <button
                    onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                    disabled={historyPage === 1}
                    className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover disabled:opacity-50"
                  >
                    {t('common:actions.previous')}
                  </button>
                  <button
                    onClick={() => setHistoryPage((p) => p + 1)}
                    disabled={historyPage * pageSize >= total}
                    className="rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover disabled:opacity-50"
                  >
                    {t('common:actions.next')}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <EmptyState
              title={t('userPanel.emptyHistory.title')}
              message={t('userPanel.emptyHistory.message')}
            />
          )}
        </div>
      )}
    </div>
  );
}

function EmptyState({ title, message }: { title: string; message: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-8 text-center shadow-sm">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-sunken">
        <svg className="h-6 w-6 text-subtle" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
          />
        </svg>
      </div>
      <h3 className="mt-4 text-sm font-medium text-fg">{title}</h3>
      <p className="mt-1 text-sm text-subtle">{message}</p>
    </div>
  );
}

function actionClass(action: string): string {
  const a = action.toLowerCase();
  if (a === 'granted') return 'bg-success-soft text-success-fg';
  if (a === 'revoked') return 'bg-danger-soft text-danger-fg';
  return 'bg-info-soft text-info-fg';
}
