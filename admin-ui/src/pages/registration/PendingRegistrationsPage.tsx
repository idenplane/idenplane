import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { EmptyState, QueryState, Ltr } from '../../components/ui';
import PaginationControls from '../../components/PaginationControls';
import { useState } from 'react';
import { useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getPendingRegistrations,
  approveRegistration,
  rejectRegistration,
} from '../../api/registration';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useFormat, useT } from '../../i18n';

export default function PendingRegistrationsPage() {
  const canWrite = useCanWriteRealm();
  const { t } = useT('registration');
  const format = useFormat();
  const { name } = useParams<{ name: string }>();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const PAGE_SIZE = 20;
  const [page, setPage] = useState(0);
  const [pendingApprove, setPendingApprove] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [pendingReject, setPendingReject] = useState<string | null>(null);

  const dataQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['pending-registrations', name, page],
    queryFn: () => getPendingRegistrations(name!, page * PAGE_SIZE, PAGE_SIZE),
    enabled: !!name,
  });
  const { data } = dataQuery;

  // Approving or rejecting the last entry on a page can remove that page.
  if (data && page * PAGE_SIZE >= data.total && page > 0) {
    setPage(Math.max(0, Math.ceil(data.total / PAGE_SIZE) - 1));
  }

  const approveMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (userId: string) => approveRegistration(name!, userId),
    onSuccess: () => {
      notify('success', ['registration', 'pending.approved']);
      queryClient.invalidateQueries({
        queryKey: ['pending-registrations', name],
      });
    },
  });

  const rejectMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (userId: string) =>
      rejectRegistration(name!, userId, rejectReason || undefined),
    onSuccess: () => {
      notify('success', ['registration', 'pending.rejected']);
      setPendingReject(null);
      setRejectReason('');
      queryClient.invalidateQueries({
        queryKey: ['pending-registrations', name],
      });
    },
  });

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

      <QueryState
        query={dataQuery}
        loading={t('common:status.loading')}
        failed={t('pending.loadFailed')}
        empty={
          users.length === 0 && (
            <EmptyState
              title={t('pending.empty')}
              hint={t('pending.emptyHint')}
            />
          )
        }
      >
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
                    <div className="text-sm font-medium text-fg">
                      {user.username}
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm text-subtle">
                      {user.email ? <Ltr>{user.email}</Ltr> : '—'}
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm text-subtle">
                      {[user.firstName, user.lastName]
                        .filter(Boolean)
                        .join(' ') || '—'}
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
                        onClick={() => setPendingApprove(user.id)}
                        disabled={approveMutation.isPending}
                        className="text-success hover:text-green-900 me-4 disabled:opacity-50"
                      >
                        {t('pending.approve')}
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

        {(page > 0 || total > PAGE_SIZE) && (
          <PaginationControls
            page={page}
            totalPages={Math.ceil(total / PAGE_SIZE)}
            hasPrev={page > 0}
            hasNext={(page + 1) * PAGE_SIZE < total}
            onPageChange={setPage}
          />
        )}
      </QueryState>
      <ConfirmDialog
        open={pendingApprove !== null}
        onClose={() => setPendingApprove(null)}
        onConfirm={() => approveMutation.mutateAsync(pendingApprove!)}
        title={t('pending.approveTitle')}
        message={t('pending.approveMessage')}
        confirmText={t('pending.approve')}
      />
      <ConfirmDialog
        open={pendingReject !== null}
        onClose={() => {
          setPendingReject(null);
          setRejectReason('');
        }}
        onConfirm={() => rejectMutation.mutateAsync(pendingReject!)}
        title={t('pending.rejectTitle')}
        message={
          <span className="block space-y-3">
            <span>{t('pending.rejectMessage')}</span>
            <span className="block">
              <label
                htmlFor="reason"
                className="block text-sm font-medium text-muted mb-1"
              >
                {t('pending.reason')}
              </label>
              <textarea
                id="reason"
                disabled={rejectMutation.isPending}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                className="w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                rows={3}
                placeholder={t('pending.reasonPlaceholder')}
              />
            </span>
          </span>
        }
        confirmText={t('pending.reject')}
      />
    </div>
  );
}
