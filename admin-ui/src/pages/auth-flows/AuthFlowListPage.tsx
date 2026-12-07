import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import {
  getAuthFlows,
  createAuthFlow,
  deleteAuthFlow,
  getFlowBindingConflicts,
  type AuthFlow,
  type FlowStep,
} from '../../api/authFlows';
import { getErrorMessage } from '../../utils/getErrorMessage';
import ConfirmDialog from '../../components/ConfirmDialog';
import FlowBindingsPanel from './FlowBindingsPanel';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useFormat, useT } from '../../i18n';

/** A new flow starts valid: the server rejects flows without an identifying first step. */
const NEW_FLOW_STEPS: FlowStep[] = [
  {
    id: 'step-password',
    type: 'password',
    required: true,
    order: 1,
    condition: null,
    fallbackStepId: null,
    config: {},
  },
];

export default function AuthFlowListPage() {
  const canWrite = useCanWriteRealm();
  const { t, rich } = useT('auth-flows');
  const format = useFormat();
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [deleteTarget, setDeleteTarget] = useState<AuthFlow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newFlowName, setNewFlowName] = useState('');

  const { data: flows, isLoading, error } = useQuery({
    queryKey: ['auth-flows', name],
    queryFn: () => getAuthFlows(name!),
    enabled: !!name,
  });

  const createMutation = useMutation({
    mutationFn: (flowName: string) =>
      createAuthFlow(name!, {
        name: flowName,
        description: '',
        isDefault: false,
        steps: NEW_FLOW_STEPS,
      }),
    onSuccess: (flow) => {
      qc.invalidateQueries({ queryKey: ['auth-flows', name] });
      navigate(`/console/realms/${name}/auth-flows/${flow.id}`);
    },
    onError: (err) => setCreateError(getErrorMessage(err)),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteAuthFlow(name!, id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['auth-flows', name] });
      setDeleteTarget(null);
      setDeleteError(null);
    },
    onError: (err) => {
      const bindings = getFlowBindingConflicts(err);
      setDeleteError(
        bindings.length
          ? t('list.stillBound', {
              name: deleteTarget?.name ?? '',
              bindings: bindings
                .map((b) =>
                  b.kind === 'realm'
                    ? t('list.boundRealm', { name: b.realmName })
                    : t('list.boundClient', { clientId: b.clientId }),
                )
                .join(t('list.bindingSeparator')),
            })
          : getErrorMessage(err),
      );
      setDeleteTarget(null);
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: (flow: AuthFlow) =>
      createAuthFlow(name!, {
        name: t('list.copyName', { name: flow.name }),
        description: flow.description ?? '',
        isDefault: false,
        steps: flow.steps,
      }),
    onSuccess: (flow) => {
      qc.invalidateQueries({ queryKey: ['auth-flows', name] });
      navigate(`/console/realms/${name}/auth-flows/${flow.id}`);
    },
  });

  function handleCreate() {
    setNewFlowName('');
    setCreateError(null);
    setShowCreateModal(true);
  }

  function handleCreateConfirm() {
    if (!newFlowName.trim()) return;
    setCreateError(null);
    createMutation.mutate(newFlowName.trim(), {
      onSuccess: () => setShowCreateModal(false),
    });
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">{t('list.loading')}</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        {t('list.loadFailed')}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('list.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('list.subtitle', { realm: <span className="font-medium">{name}</span> })}
          </p>
        </div>
        {canWrite && (
          <button
            onClick={handleCreate}
            disabled={createMutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-60"
          >
            {createMutation.isPending ? t('list.creating') : t('list.create')}
          </button>
        )}
      </div>

      {createError && (
        <div className="mb-4 rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {createError}
        </div>
      )}

      {deleteError && (
        <div role="alert" className="mb-4 rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {deleteError}
        </div>
      )}

      {name && <FlowBindingsPanel realmName={name} flows={flows ?? []} />}

      <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
        <table className="min-w-full divide-y divide-line">
          <thead className="bg-sunken">
            <tr>
              <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.name')}
              </th>
              <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.description')}
              </th>
              <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.steps')}
              </th>
              <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                <span title={t('list.defaultHint')}>
                  {t('defaultDeprecated')}
                </span>
              </th>
              <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('list.lastModified')}
              </th>
              <th className="px-6 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {flows && flows.length > 0 ? (
              flows.map((flow) => (
                <tr
                  key={flow.id}
                  className="hover:bg-hover"
                >
                  <td className="whitespace-nowrap px-6 py-4">
                    <button
                      onClick={() => navigate(`/console/realms/${name}/auth-flows/${flow.id}`)}
                      className="text-sm font-medium text-accent hover:text-accent"
                    >
                      {flow.name}
                    </button>
                  </td>
                  <td className="px-6 py-4 text-sm text-subtle max-w-xs truncate">
                    {flow.description || '-'}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                    {format.number(flow.steps.length)}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    {flow.isDefault && (
                      <span className="inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">
                        {t('list.default')}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                    {format.date(flow.updatedAt)}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-end text-sm">
                    <div className="flex justify-end gap-2">
                      <button
                        onClick={() => navigate(`/console/realms/${name}/auth-flows/${flow.id}`)}
                        className="rounded px-2 py-1 text-xs font-medium text-accent hover:bg-accent-soft"
                      >
                        {t('common:actions.edit')}
                      </button>
                      {canWrite && (
                        <button
                          onClick={() => duplicateMutation.mutate(flow)}
                          disabled={duplicateMutation.isPending}
                          className="rounded px-2 py-1 text-xs font-medium text-muted hover:bg-hover"
                        >
                          {t('list.duplicate')}
                        </button>
                      )}
                      {canWrite && (
                        <button
                          onClick={() => setDeleteTarget(flow)}
                          className="rounded px-2 py-1 text-xs font-medium text-danger hover:bg-danger-soft"
                        >
                          {t('common:actions.delete')}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={6} className="px-6 py-8 text-center text-sm text-subtle">
                  {t('list.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <ConfirmDialog
        isOpen={deleteTarget !== null}
        title={t('list.deleteTitle')}
        message={t('list.deleteMessage', { name: deleteTarget?.name ?? '' })}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
        onCancel={() => setDeleteTarget(null)}
      />

      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setShowCreateModal(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-flow-dialog-title"
            className="relative z-10 w-full max-w-md rounded-lg bg-surface p-6 shadow-xl"
          >
            <h3 id="create-flow-dialog-title" className="text-lg font-semibold text-fg">
              {t('list.createTitle')}
            </h3>
            <div className="mt-4">
              <label htmlFor="new-flow-name" className="mb-1.5 block text-sm font-medium text-muted">
                {t('list.flowName')}
              </label>
              <input
                id="new-flow-name"
                type="text"
                value={newFlowName}
                onChange={(e) => setNewFlowName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleCreateConfirm()}
                autoFocus
                placeholder={t('list.flowNamePlaceholder')}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            {createError && (
              <p className="mt-2 text-sm text-danger">{createError}</p>
            )}
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
              >
                {t('common:actions.cancel')}
              </button>
              <button
                type="button"
                onClick={handleCreateConfirm}
                disabled={!newFlowName.trim() || createMutation.isPending}
                className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-60"
              >
                {createMutation.isPending ? t('list.creating') : t('common:actions.create')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
