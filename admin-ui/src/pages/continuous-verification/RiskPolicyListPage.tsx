import { useState, type FormEvent } from 'react';
import { useParams, Link } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import apiClient from '../../api/client';
import ConfirmDialog from '../../components/ConfirmDialog';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT, useFormat } from '../../i18n';
import { Ltr } from '../../components/ui';
import { ActionBadge } from './RiskBadges';

// ─── Types ───────────────────────────────────────────────────────────────────

interface RiskPolicy {
  id: string;
  realmId: string;
  clientId: string | null;
  name: string;
  description: string | null;
  enabled: boolean;
  priority: number;
  conditions: Record<string, unknown>;
  action: 'NO_ACTION' | 'STEP_UP' | 'TERMINATE' | 'NOTIFY';
  actionData: Record<string, unknown> | null;
  riskScoreContribution: number;
  cooldownSeconds: number;
  createdAt: string;
  updatedAt: string;
}

interface CreatePolicyDto {
  name: string;
  description?: string;
  clientId?: string;
  enabled?: boolean;
  priority?: number;
  conditions: Record<string, unknown>;
  action?: 'NO_ACTION' | 'STEP_UP' | 'TERMINATE' | 'NOTIFY';
  actionData?: Record<string, unknown>;
  riskScoreContribution?: number;
  cooldownSeconds?: number;
}

interface UpdatePolicyDto {
  name?: string;
  description?: string;
  clientId?: string | null;
  enabled?: boolean;
  priority?: number;
  conditions?: Record<string, unknown>;
  action?: 'NO_ACTION' | 'STEP_UP' | 'TERMINATE' | 'NOTIFY';
  actionData?: Record<string, unknown> | null;
  riskScoreContribution?: number;
  cooldownSeconds?: number;
}

// ─── API functions ────────────────────────────────────────────────────────────

async function getRiskPolicies(realmName: string): Promise<RiskPolicy[]> {
  const { data } = await apiClient.get<RiskPolicy[]>(
    `/realms/${realmName}/risk-policies`,
  );
  return data;
}

async function createRiskPolicy(
  realmName: string,
  dto: CreatePolicyDto,
): Promise<RiskPolicy> {
  const { data } = await apiClient.post<RiskPolicy>(
    `/realms/${realmName}/risk-policies`,
    dto,
  );
  return data;
}

async function updateRiskPolicy(
  realmName: string,
  id: string,
  dto: UpdatePolicyDto,
): Promise<RiskPolicy> {
  const { data } = await apiClient.put<RiskPolicy>(
    `/realms/${realmName}/risk-policies/${id}`,
    dto,
  );
  return data;
}

async function deleteRiskPolicy(
  realmName: string,
  id: string,
): Promise<void> {
  await apiClient.delete(`/realms/${realmName}/risk-policies/${id}`);
}

async function toggleRiskPolicy(
  realmName: string,
  id: string,
  enabled: boolean,
): Promise<RiskPolicy> {
  const { data } = await apiClient.patch<RiskPolicy>(
    `/realms/${realmName}/risk-policies/${id}/toggle`,
    { enabled },
  );
  return data;
}

// ─── Main Component ──────────────────────────────────────────────────────────

export default function RiskPolicyListPage() {
  const { t, rich } = useT('continuous-verification');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const { name: realmName } = useParams<{ name: string }>();
  const queryClient = useQueryClient();

  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RiskPolicy | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Create form state
  const [newPolicy, setNewPolicy] = useState<CreatePolicyDto>({
    name: '',
    description: '',
    conditions: {},
    action: 'NO_ACTION',
    riskScoreContribution: 0,
    cooldownSeconds: 300,
    enabled: true,
  });

  // Edit form state
  const [editPolicy, setEditPolicy] = useState<UpdatePolicyDto>({});

  const { data: policies, isLoading, error } = useQuery<RiskPolicy[]>({
    queryKey: ['riskPolicies', realmName],
    queryFn: () => getRiskPolicies(realmName!),
    enabled: !!realmName,
  });

  const createMutation = useMutation({
    mutationFn: () => createRiskPolicy(realmName!, newPolicy),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['riskPolicies', realmName] });
      setNewPolicy({
        name: '',
        description: '',
        conditions: {},
        action: 'NO_ACTION',
        riskScoreContribution: 0,
        cooldownSeconds: 300,
        enabled: true,
      });
      setShowCreate(false);
      setFormError(null);
    },
    onError: (err) => {
      setFormError(getErrorMessage(err, t('policies.createFailed')));
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, dto }: { id: string; dto: UpdatePolicyDto }) =>
      updateRiskPolicy(realmName!, id, dto),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['riskPolicies', realmName] });
      setEditingId(null);
      setEditPolicy({});
      setFormError(null);
    },
    onError: (err) => {
      setFormError(getErrorMessage(err, t('policies.updateFailed')));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteRiskPolicy(realmName!, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['riskPolicies', realmName] });
      setDeleteTarget(null);
    },
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      toggleRiskPolicy(realmName!, id, enabled),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['riskPolicies', realmName] });
    },
  });

  function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    createMutation.mutate();
  }

  function handleEditSubmit(e: FormEvent) {
    e.preventDefault();
    if (!editingId) return;
    setFormError(null);
    updateMutation.mutate({ id: editingId, dto: editPolicy });
  }

  function startEditing(policy: RiskPolicy) {
    setEditingId(policy.id);
    setEditPolicy({
      name: policy.name,
      description: policy.description ?? '',
      enabled: policy.enabled,
      priority: policy.priority,
      action: policy.action as 'NO_ACTION' | 'STEP_UP' | 'TERMINATE' | 'NOTIFY',
      riskScoreContribution: policy.riskScoreContribution,
      cooldownSeconds: policy.cooldownSeconds,
    });
  }

  function cancelEdit() {
    setEditingId(null);
    setEditPolicy({});
    setFormError(null);
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">{t('policies.loading')}</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        {t('policies.loadFailed')}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('policies.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('policies.subtitle', { realm: <Ltr className="font-medium">{realmName}</Ltr> })}
          </p>
        </div>
        <div className="flex gap-3">
          <Link
            to={`/console/realms/${realmName}/risk-dashboard`}
            className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('policies.dashboard')}
          </Link>
          {canWrite && (
            <button
              onClick={() => setShowCreate(true)}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
            >
              {t('policies.create')}
            </button>
          )}
        </div>
      </div>

      {/* Create policy inline form */}
      {showCreate && (
        <form
          onSubmit={handleCreateSubmit}
          className="mb-6 space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
        >
          <h2 className="text-lg font-semibold text-fg">{t('policies.newTitle')}</h2>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="policy-name" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.name')} <span className="text-danger">*</span>
              </label>
              <input
                id="policy-name"
                type="text"
                required
                value={newPolicy.name}
                onChange={(e) => setNewPolicy({ ...newPolicy, name: e.target.value })}
                placeholder={t('policies.form.namePlaceholder')}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="policy-action" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.action')}
              </label>
              <select
                id="policy-action"
                value={newPolicy.action}
                onChange={(e) => setNewPolicy({ ...newPolicy, action: e.target.value as CreatePolicyDto['action'] })}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="NO_ACTION">{t('action.noAction')}</option>
                <option value="NOTIFY">{t('action.notify')}</option>
                <option value="STEP_UP">{t('action.stepUp')}</option>
                <option value="TERMINATE">{t('action.terminate')}</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="policy-description" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.description')}
              </label>
              <input
                id="policy-description"
                type="text"
                value={newPolicy.description ?? ''}
                onChange={(e) => setNewPolicy({ ...newPolicy, description: e.target.value })}
                placeholder={t('policies.form.descriptionPlaceholder')}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="policy-client" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.clientId')}
              </label>
              <input
                id="policy-client"
                type="text"
                value={newPolicy.clientId ?? ''}
                onChange={(e) => setNewPolicy({ ...newPolicy, clientId: e.target.value || undefined })}
                placeholder={t('policies.form.clientIdPlaceholder')}
                dir="ltr"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div>
              <label htmlFor="policy-priority" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.priority')}
              </label>
              <input
                id="policy-priority"
                type="number"
                value={newPolicy.priority ?? 0}
                onChange={(e) => setNewPolicy({ ...newPolicy, priority: parseInt(e.target.value, 10) || 0 })}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="policy-risk-contribution" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.riskContribution')}
              </label>
              <input
                id="policy-risk-contribution"
                type="number"
                value={newPolicy.riskScoreContribution ?? 0}
                onChange={(e) => setNewPolicy({ ...newPolicy, riskScoreContribution: parseFloat(e.target.value) || 0 })}
                min="0"
                max="100"
                step="0.1"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="policy-cooldown" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.cooldownSeconds')}
              </label>
              <input
                id="policy-cooldown"
                type="number"
                value={newPolicy.cooldownSeconds ?? 300}
                onChange={(e) => setNewPolicy({ ...newPolicy, cooldownSeconds: parseInt(e.target.value, 10) || 300 })}
                min="0"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          {formError && showCreate && (
            <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
              {formError}
            </div>
          )}

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => {
                setShowCreate(false);
                setFormError(null);
              }}
              className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
            >
              {t('common:actions.cancel')}
            </button>
            <button
              type="submit"
              disabled={!canWrite || createMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {createMutation.isPending ? t('policies.creating') : t('common:actions.create')}
            </button>
          </div>
        </form>
      )}

      {/* Policy table */}
      <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
        <table className="min-w-full divide-y divide-line">
          <thead className="bg-sunken">
            <tr>
              <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('policies.col.name')}
              </th>
              <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('policies.col.action')}
              </th>
              <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('policies.col.priority')}
              </th>
              <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('col.riskScore')}
              </th>
              <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('policies.col.cooldown')}
              </th>
              <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('policies.col.enabled')}
              </th>
              <th className="px-4 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                {t('policies.col.updated')}
              </th>
              <th className="px-4 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
                {t('col.actions')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {policies && policies.length > 0 ? (
              policies.map((policy) => (
                <tr key={policy.id} className="hover:bg-hover">
                  <td className="px-4 py-4">
                    <div className="text-sm font-medium text-fg">{policy.name}</div>
                    {policy.description && (
                      <div className="text-xs text-subtle">{policy.description}</div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-4">
                    <ActionBadge action={policy.action} />
                  </td>
                  <td className="whitespace-nowrap px-4 py-4 text-sm text-muted">
                    {format.number(policy.priority)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-4 text-sm text-muted">
                    {format.number(policy.riskScoreContribution)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-4 text-sm text-muted">
                    {t('policies.cooldownValue', { seconds: format.number(policy.cooldownSeconds) })}
                  </td>
                  <td className="whitespace-nowrap px-4 py-4">
                    <button
                      onClick={() => toggleMutation.mutate({ id: policy.id, enabled: !policy.enabled })}
                      disabled={!canWrite || toggleMutation.isPending}
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        policy.enabled
                          ? 'bg-success-soft text-success-fg'
                          : 'bg-sunken text-subtle'
                      }`}
                    >
                      {policy.enabled ? t('common:status.enabled') : t('common:status.disabled')}
                    </button>
                  </td>
                  <td className="whitespace-nowrap px-4 py-4 text-sm text-subtle">
                    {format.date(policy.updatedAt)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-4 text-end">
                    <div className="flex justify-end gap-3">
                      {canWrite && (
                        <button
                          onClick={() => startEditing(policy)}
                          className="text-sm font-medium text-accent hover:text-accent"
                        >
                          {t('common:actions.edit')}
                        </button>
                      )}
                      {canWrite && (
                        <button
                          onClick={() => setDeleteTarget(policy)}
                          className="text-sm font-medium text-danger hover:text-danger-fg"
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
                <td colSpan={8} className="px-6 py-8 text-center text-sm text-subtle">
                  {t('policies.empty')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Edit policy modal */}
      {editingId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
          <div className="w-full max-w-lg rounded-lg bg-surface p-6 shadow-xl">
            <h2 className="mb-4 text-lg font-semibold text-fg">{t('policies.editTitle')}</h2>
            <form onSubmit={handleEditSubmit} className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="edit-name" className="mb-1.5 block text-sm font-medium text-muted">
                    {t('policies.form.name')} <span className="text-danger">*</span>
                  </label>
                  <input
                    id="edit-name"
                    type="text"
                    required
                    value={editPolicy.name ?? ''}
                    onChange={(e) => setEditPolicy({ ...editPolicy, name: e.target.value })}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="edit-action" className="mb-1.5 block text-sm font-medium text-muted">
                    {t('policies.form.action')}
                  </label>
                  <select
                    id="edit-action"
                    value={editPolicy.action ?? 'NO_ACTION'}
                    onChange={(e) => setEditPolicy({ ...editPolicy, action: e.target.value as UpdatePolicyDto['action'] })}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  >
                    <option value="NO_ACTION">{t('action.noAction')}</option>
                    <option value="NOTIFY">{t('action.notify')}</option>
                    <option value="STEP_UP">{t('action.stepUp')}</option>
                    <option value="TERMINATE">{t('action.terminate')}</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="edit-description" className="mb-1.5 block text-sm font-medium text-muted">
                  {t('policies.form.description')}
                </label>
                <input
                  id="edit-description"
                  type="text"
                  value={editPolicy.description ?? ''}
                  onChange={(e) => setEditPolicy({ ...editPolicy, description: e.target.value })}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label htmlFor="edit-priority" className="mb-1.5 block text-sm font-medium text-muted">
                    {t('policies.form.priority')}
                  </label>
                  <input
                    id="edit-priority"
                    type="number"
                    value={editPolicy.priority ?? 0}
                    onChange={(e) => setEditPolicy({ ...editPolicy, priority: parseInt(e.target.value, 10) || 0 })}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="edit-risk" className="mb-1.5 block text-sm font-medium text-muted">
                    {t('col.riskScore')}
                  </label>
                  <input
                    id="edit-risk"
                    type="number"
                    value={editPolicy.riskScoreContribution ?? 0}
                    onChange={(e) => setEditPolicy({ ...editPolicy, riskScoreContribution: parseFloat(e.target.value) || 0 })}
                    min="0"
                    max="100"
                    step="0.1"
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="edit-cooldown" className="mb-1.5 block text-sm font-medium text-muted">
                    {t('policies.form.cooldownShort')}
                  </label>
                  <input
                    id="edit-cooldown"
                    type="number"
                    value={editPolicy.cooldownSeconds ?? 300}
                    onChange={(e) => setEditPolicy({ ...editPolicy, cooldownSeconds: parseInt(e.target.value, 10) || 300 })}
                    min="0"
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                </div>
              </div>

              {formError && editingId && (
                <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
                  {formError}
                </div>
              )}

              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={cancelEdit}
                  className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
                >
                  {t('common:actions.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!canWrite || updateMutation.isPending}
                  className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {updateMutation.isPending ? t('common:status.saving') : t('common:actions.saveChanges')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={!!deleteTarget}
        title={t('policies.deleteTitle')}
        message={
          deleteTarget
            ? t('policies.deleteMessage', { name: deleteTarget.name })
            : ''
        }
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}