import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getUserConsents,
  getUserConsentHistory,
  revokeUserConsents,
  type UserConsent,
} from '../../api/consent';
import { useFormat, useT } from '../../i18n';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import ConfirmDialog from '../ConfirmDialog';
import { Alert, Button, EmptyState, Ltr, QueryState } from '../ui';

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
const ACTIONS: readonly ActionKey[] = [
  'granted',
  'revoked',
  'updated',
  'expired',
];

export default function UserConsentPanel({
  realmName,
  userId,
  username,
}: UserConsentPanelProps) {
  const { t, rich } = useT('consent');
  const format = useFormat();
  const [activeTab, setActiveTab] = useState<'current' | 'history'>('current');
  const [historyPage, setHistoryPage] = useState(1);

  const canWrite = useCanWriteRealm(realmName);
  const notify = useNotify();
  const cache = useQueryClient();
  const [target, setTarget] = useState<UserConsent | 'all' | null>(null);
  const current = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['userConsents', realmName, userId],
    queryFn: () => getUserConsents(realmName, userId),
    enabled: !!realmName && !!userId,
  });

  const history = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['userConsentHistory', realmName, userId, historyPage],
    queryFn: () =>
      getUserConsentHistory(realmName, userId, historyPage, PAGE_SIZE),
    enabled: activeTab === 'history' && !!realmName && !!userId,
  });
  const revoke = useActionMutation({
    feedback: 'local',
    mutationFn: (selected: UserConsent | 'all') =>
      revokeUserConsents(
        realmName,
        userId,
        selected === 'all' ? null : selected.clientId,
      ),
    onSuccess: ({ revoked }, selected) => {
      if (revoked === 0)
        notify('info', ['consent', 'userPanel.alreadyRevoked']);
      else if (selected !== 'all')
        notify('success', ['consent', 'userPanel.revoked']);
    },
    // The bulk operation can have recorded some revocations before a failure.
    onSettled: () => {
      setHistoryPage(1);
      cache.invalidateQueries({
        queryKey: ['userConsents', realmName, userId],
      });
      cache.invalidateQueries({
        queryKey: ['userConsentHistory', realmName, userId],
      });
      cache.invalidateQueries({ queryKey: ['consentStatistics', realmName] });
      cache.invalidateQueries({
        queryKey: ['consentCategoryStats', realmName],
      });
    },
  });

  const formatAction = (action: string): string => {
    const a = action.toLowerCase() as ActionKey;
    return ACTIONS.includes(a) ? t(`userPanel.action.${a}`) : action;
  };

  const consents = current.data ?? [];
  const historyData = history.data;
  const pageSize = historyData?.pageSize ?? PAGE_SIZE;
  const total = historyData?.total ?? 0;

  return (
    <div className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-fg">
            {t('userPanel.title')}
          </h2>
          <p className="mt-1 text-sm text-subtle">
            {rich('userPanel.subtitle', { username: <Ltr>{username}</Ltr> })}
          </p>
        </div>
      </div>

      {revoke.isSuccess &&
        revoke.variables === 'all' &&
        revoke.data.revoked > 0 && (
          <Alert variant="success" role="status">
            {t('userPanel.allRevoked', { count: revoke.data.revoked })}
          </Alert>
        )}

      {/* Tabs */}
      <div className="border-b border-line">
        <nav className="-mb-px flex gap-8">
          <button
            onClick={() => setActiveTab('current')}
            className={`border-b-2 px-1 pb-4 text-sm font-medium ${
              activeTab === 'current'
                ? 'border-accent text-accent'
                : 'border-transparent text-subtle hover:border-line-strong hover:text-fg'
            }`}
          >
            {current.data && !current.isError
              ? t('userPanel.currentTab', { n: format.number(consents.length) })
              : t('userPanel.current')}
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
        <QueryState
          query={current}
          loading={t('userPanel.loading')}
          failed={t('userPanel.loadFailed')}
          empty={
            !consents.length && (
              <EmptyState
                title={t('userPanel.empty.title')}
                hint={t('userPanel.empty.message')}
              />
            )
          }
        >
          {canWrite && (
            <Button
              size="sm"
              variant="danger"
              loading={revoke.isPending && target === 'all'}
              onClick={() => setTarget('all')}
            >
              {t('userPanel.revokeAll')}
            </Button>
          )}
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
                    <span className="text-xs text-subtle">
                      {t('userPanel.noScopes')}
                    </span>
                  )}
                </div>
                <p className="mt-3 text-xs text-subtle">
                  {t('userPanel.granted', {
                    date: format.date(consent.createdAt, DATE_OPTIONS),
                  })}
                </p>
                {canWrite && (
                  <Button
                    className="mt-3"
                    variant="danger"
                    size="sm"
                    aria-label={t('userPanel.revokeLabel', {
                      client: consent.clientName,
                    })}
                    loading={
                      revoke.isPending &&
                      target !== 'all' &&
                      target?.id === consent.id
                    }
                    onClick={() => setTarget(consent)}
                  >
                    {t('userPanel.revoke')}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </QueryState>
      )}
      {target && canWrite && (
        <ConfirmDialog
          isOpen
          title={
            target === 'all' ? t('userPanel.revokeAll') : t('userPanel.revoke')
          }
          message={
            target === 'all'
              ? t('userPanel.confirmAll', { username })
              : t('userPanel.confirm', { username, client: target.clientName })
          }
          onClose={() => setTarget(null)}
          onConfirm={() => revoke.mutateAsync(target)}
        />
      )}

      {/* Consent History Tab */}
      {activeTab === 'history' && (
        <QueryState
          query={history}
          loading={t('userPanel.loading')}
          failed={t('userPanel.historyFailed')}
          empty={
            !historyData?.history.length && (
              <EmptyState
                title={t('userPanel.emptyHistory.title')}
                hint={t('userPanel.emptyHistory.message')}
              />
            )
          }
        >
          {historyData && (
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
                          {entry.scopes.length > 0 ? (
                            <Ltr>{entry.scopes.join(', ')}</Ltr>
                          ) : (
                            '-'
                          )}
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
          )}
        </QueryState>
      )}
    </div>
  );
}

function actionClass(action: string): string {
  const a = action.toLowerCase();
  if (a === 'granted') return 'bg-success-soft text-success-fg';
  if (a === 'revoked') return 'bg-danger-soft text-danger-fg';
  return 'bg-info-soft text-info-fg';
}
