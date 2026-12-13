import PaginationControls from '../../components/PaginationControls';
import { useState } from 'react';
import { useParams } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getPendingRegistrations, approveRegistration, rejectRegistration } from '../../api/registration';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { Ltr } from '../../components/ui';
import { useFormat, useT } from '../../i18n';
import { getErrorMessage } from '../../utils/getErrorMessage';

export default function PendingRegistrationsPage() {
  const canWrite = useCanWriteRealm();
  const { t } = useT('registration');
  const format = useFormat();
  const { name } = useParams<{ name: string }>();
  const queryClient = useQueryClient();
  const PAGE_SIZE = 20;
  const [page, setPage] = useState(0);
  const [rejectReason, setRejectReason] = useState('');
  const [pendingReject, setPendingReject] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['pending-registrations', name, page],
    queryFn: () => getPendingRegistrations(name!, page * PAGE_SIZE, PAGE_SIZE),
    enabled: !!name,
  });

  // Approving or rejecting the last entry on a page can remove that page.
  if (data && page * PAGE_SIZE >= data.total && page > 0) {
    setPage(Math.max(0, Math.ceil(data.total / PAGE_SIZE) - 1));
  }

  const approveMutation = useMutation({
    mutationFn: (userId: string) => approveRegistration(name!, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pending-registrations', name] });
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (userId: string) => rejectRegistration(name!, userId, rejectReason || undefined),
    onSuccess: () => {
      setPendingReject(null);
      setRejectReason('');
      queryClient.invalidateQueries({ queryKey: ['pending-registrations', name] });
    },
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-32">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-accent"></div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-danger-soft border border-danger-soft rounded-lg p-4 text-danger-fg">
        {t('pending.loadFailed', { message: getErrorMessage(error) })}
      </div>
    );
  }

  const { users = [], total = 0 } = data || {};

  return (
    <div>
      <div className="sm:flex sm:items-center sm:justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('pending.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {t('pending.count', { count: total })}
          </p>
        </div>
      </div>

      {users.length === 0 ? (
        <div className="bg-surface rounded-lg border border-line p-8 text-center">
          <svg className="mx-auto h-12 w-12 text-subtle" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <h3 className="mt-2 text-sm font-medium text-fg">{t('pending.empty')}</h3>
          <p className="mt-1 text-sm text-subtle">{t('pending.emptyHint')}</p>
        </div>
      ) : (
        <div className="bg-surface shadow-sm rounded-lg border border-line overflow-hidden">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">
                  {t('pending.col.username')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">
                  {t('pending.col.email')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">
                  {t('pending.col.name')}
                </th>
                <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">
                  {t('pending.col.registered')}
                </th>
                <th className="px-6 py-3 text-end text-xs font-medium text-subtle uppercase tracking-wider">
                  {t('pending.col.actions')}
                </th>
              </tr>
            </thead>
            <tbody className="bg-surface divide-y divide-line">
              {users.map((user) => (
                <tr key={user.id} className="hover:bg-hover">
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm font-medium text-fg">{user.username}</div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm text-subtle">{user.email ? <Ltr>{user.email}</Ltr> : '—'}</div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm text-subtle">
                      {[user.firstName, user.lastName].filter(Boolean).join(' ') || '—'}
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm text-subtle">
                      {format.date(user.createdAt)}
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-end text-sm font-medium">
                    {canWrite && (
                      <button
                        onClick={() => approveMutation.mutate(user.id)}
                        disabled={approveMutation.isPending}
                        className="text-success hover:text-green-900 me-4 disabled:opacity-50"
                      >
                        {approveMutation.isPending && approveMutation.variables === user.id ? t('pending.approving') : t('pending.approve')}
                      </button>
                    )}
                    {canWrite && (
                      <button
                        onClick={() => setPendingReject(user.id)}
                        disabled={rejectMutation.isPending}
                        className="text-danger hover:text-danger-fg disabled:opacity-50"
                      >
                        {t('pending.reject')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(page > 0 || total > PAGE_SIZE) && (
        <PaginationControls
          page={page}
          totalPages={Math.ceil(total / PAGE_SIZE)}
          hasPrev={page > 0}
          hasNext={(page + 1) * PAGE_SIZE < total}
          onPageChange={setPage}
        />
      )}

      <ConfirmDialog
        open={pendingReject !== null}
        onClose={() => setPendingReject(null)}
        onConfirm={() => pendingReject && rejectMutation.mutate(pendingReject)}
        title={t('pending.rejectTitle')}
        message={
          <div className="space-y-3">
            <p>{t('pending.rejectMessage')}</p>
            <div>
              <label className="block text-sm font-medium text-muted mb-1">{t('pending.reason')}</label>
              <textarea
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                rows={3}
                placeholder={t('pending.reasonPlaceholder')}
              />
            </div>
          </div>
        }
        confirmText={rejectMutation.isPending ? t('pending.rejecting') : t('pending.reject')}
        confirmDisabled={rejectMutation.isPending}
      />
    </div>
  );
}