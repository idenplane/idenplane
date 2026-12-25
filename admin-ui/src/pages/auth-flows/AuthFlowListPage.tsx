import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import {
  getAuthFlows,
  createAuthFlow,
  seedDefaultFlows,
  deleteAuthFlow,
  getFlowBindingConflicts,
  type AuthFlow,
  type FlowStep,
} from '../../api/authFlows';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { Alert, Button, QueryState, EmptyState } from '../../components/ui';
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
  const { name } = useParams<{ name: string }>();
  return name ? <FlowList key={name} name={name} /> : null;
}

function FlowList({ name }: { name: string }) {
  const canWrite = useCanWriteRealm(name);
  const { t, rich } = useT('auth-flows');
  const format = useFormat();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [deleteTarget, setDeleteTarget] = useState<AuthFlow | null>(null);
  const notify = useNotify();
  const [showSeed, setShowSeed] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newFlowName, setNewFlowName] = useState('');

  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['auth-flows', name],
    queryFn: () => getAuthFlows(name),
  });

  const flows = query.data ?? [];
  const refresh = () =>
    qc.invalidateQueries({ queryKey: ['auth-flows', name] });
  const seed = useActionMutation({
    feedback: 'local',
    mutationFn: () => seedDefaultFlows(name),
    onSuccess: () => {
      notify('success', ['auth-flows', 'list.seeded']);
      return refresh();
    },
  });
  const createMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (flowName: string) =>
      createAuthFlow(name, {
        name: flowName,
        description: '',
        isDefault: false,
        steps: NEW_FLOW_STEPS,
      }),
    onSuccess: (flow) => {
      notify('success', ['auth-flows', 'list.created']);
      void refresh();
      navigate(`/console/realms/${name}/auth-flows/${flow.id}`);
    },
    onError: (err) => {
      if (!isAuthInterruption(err))
        document.getElementById('new-flow-name')?.focus();
    },
  });
  const createError =
    createMutation.error && !isAuthInterruption(createMutation.error)
      ? normalizeApiError(createMutation.error, {})
      : null;
  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (id: string) => deleteAuthFlow(name, id),
    onSuccess: () => {
      notify('success', ['auth-flows', 'list.deleted']);
      void refresh();
    },
  });
  const conflicts = getFlowBindingConflicts(deleteMutation.error);
  function handleCreate() {
    setNewFlowName('');
    createMutation.reset();
    setShowCreateModal(true);
  }

  function handleCreateConfirm() {
    if (!canWrite || !newFlowName.trim()) return;
    createMutation.mutate(newFlowName.trim(), {
      onSuccess: () => setShowCreateModal(false),
    });
  }

  const bindings = <FlowBindingsPanel realmName={name} flows={flows} />;
  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('list.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('list.subtitle', {
              realm: <span className="font-medium">{name}</span>,
            })}
          </p>
        </div>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setShowSeed(true)}>
              {t('list.seed')}
            </Button>
            <Button onClick={handleCreate}>{t('list.create')}</Button>
          </div>
        )}
      </div>
      <ConfirmDialog
        isOpen={showSeed}
        title={t('list.seed')}
        message={t('list.seedMessage')}
        onConfirm={() => seed.mutateAsync()}
        onClose={() => setShowSeed(false)}
      />
      <QueryState
        query={query}
        loading={t('list.loading')}
        failed={t('list.loadFailed')}
        empty={
          flows.length === 0 && (
            <>
              {bindings}
              <EmptyState title={t('list.empty')} />
            </>
          )
        }
      >
        {bindings}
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
              {flows.map((flow) => (
                <tr key={flow.id} className="hover:bg-hover">
                  <td className="whitespace-nowrap px-6 py-4">
                    <button
                      onClick={() =>
                        navigate(
                          `/console/realms/${name}/auth-flows/${flow.id}`,
                        )
                      }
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
                        onClick={() =>
                          navigate(
                            `/console/realms/${name}/auth-flows/${flow.id}`,
                          )
                        }
                        className="rounded px-2 py-1 text-xs font-medium text-accent hover:bg-accent-soft"
                      >
                        {t('common:actions.edit')}
                      </button>
                      {canWrite && <DuplicateFlow flow={flow} realm={name} />}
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
              ))}
            </tbody>
          </table>
        </div>
      </QueryState>

      {deleteTarget && (
        <ConfirmDialog
          isOpen
          title={t('list.deleteTitle')}
          message={
            conflicts.length
              ? t('list.stillBound', {
                  name: deleteTarget.name,
                  bindings: conflicts
                    .map((b) =>
                      b.kind === 'realm'
                        ? t('list.boundRealm', { name: b.realmName })
                        : t('list.boundClient', { clientId: b.clientId }),
                    )
                    .join(t('list.bindingSeparator')),
                })
              : t('list.deleteMessage', { name: deleteTarget.name })
          }
          onConfirm={() => deleteMutation.mutateAsync(deleteTarget.id)}
          onClose={() => {
            setDeleteTarget(null);
            deleteMutation.reset();
          }}
        />
      )}

      {canWrite && showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() =>
              !createMutation.isPending && setShowCreateModal(false)
            }
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-flow-dialog-title"
            className="relative z-10 w-full max-w-md rounded-lg bg-surface p-6 shadow-xl"
          >
            <h3
              id="create-flow-dialog-title"
              className="text-lg font-semibold text-fg"
            >
              {t('list.createTitle')}
            </h3>
            <div className="mt-4">
              <label
                htmlFor="new-flow-name"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('list.flowName')}
              </label>
              <input
                id="new-flow-name"
                readOnly={createMutation.isPending}
                aria-invalid={!!createError}
                aria-describedby={createError ? 'flow-name-error' : undefined}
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
              <Alert id="flow-name-error" className="mt-2">
                {createError.message}
              </Alert>
            )}
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                disabled={createMutation.isPending}
                onClick={() => setShowCreateModal(false)}
                className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
              >
                {t('common:actions.cancel')}
              </button>
              <Button
                onClick={handleCreateConfirm}
                disabled={!newFlowName.trim()}
                loading={createMutation.isPending}
              >
                {t('common:actions.create')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function DuplicateFlow({ realm, flow }: { realm: string; flow: AuthFlow }) {
  const { t } = useT('auth-flows');
  const qc = useQueryClient();
  const navigate = useNavigate();
  const duplicate = useActionMutation({
    success: ['auth-flows', 'list.duplicated'],
    mutationFn: () =>
      createAuthFlow(realm, {
        name: t('list.copyName', { name: flow.name }),
        description: flow.description ?? '',
        isDefault: false,
        steps: flow.steps,
      }),
    onSuccess: (created) => {
      qc.invalidateQueries({ queryKey: ['auth-flows', realm] });
      navigate('/console/realms/' + realm + '/auth-flows/' + created.id);
    },
  });
  return (
    <Button
      size="xs"
      variant="ghost"
      onClick={() => duplicate.mutate()}
      loading={duplicate.isPending}
    >
      {t('list.duplicate')}
    </Button>
  );
}
