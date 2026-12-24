import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useParams, Link } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  createRiskPolicy, deleteRiskPolicy, getRiskPolicies, toggleRiskPolicy, updateRiskPolicy,
  type RiskCondition, type RiskPolicy, type RiskPolicyInput,
} from '../../api/continuousVerification';
import PolicyConditions, { type ConditionDraft } from './PolicyConditions';
import PolicyTest from './PolicyTest';
import ConfirmDialog from '../../components/ConfirmDialog';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT, useFormat } from '../../i18n';
import { Ltr } from '../../components/ui';
import { ActionBadge } from './RiskBadges';

type PolicyDraft = Omit<RiskPolicyInput, 'conditions'> & { conditions: ConditionDraft };

function isComplete(node: ConditionDraft): node is RiskCondition {
  if ('signal' in node) return node.signal !== '';
  const children = 'all' in node ? node.all : node.any;
  return children.length > 0 && children.every(isComplete);
}

function draftFor(policy?: RiskPolicy): PolicyDraft {
  return {
    name: policy?.name ?? '',
    description: policy?.description ?? '',
    clientId: policy?.clientId ?? null,
    priority: policy?.priority ?? 0,
    conditions: policy && !policy.neverMatches ? policy.conditions : { all: [] },
    action: policy?.action ?? 'NO_ACTION',
    riskScoreContribution: policy?.riskScoreContribution ?? 0,
    cooldownSeconds: policy?.cooldownSeconds ?? 300,
  };
}

export default function RiskPolicyListPage() {
  const { name } = useParams<{ name: string }>();
  return name ? <RealmRiskPolicies key={name} realmName={name} /> : null;
}

function RealmRiskPolicies({ realmName }: { realmName: string }) {
  const { t, rich } = useT('continuous-verification');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const queryClient = useQueryClient();

  const [draft, setDraft] = useState<PolicyDraft | null>(null);
  const [editing, setEditing] = useState<RiskPolicy | null>(null);
  const [testing, setTesting] = useState<RiskPolicy | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RiskPolicy | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);

  const { data: policies, isLoading, error } = useQuery<RiskPolicy[]>({
    queryKey: ['riskPolicies', realmName],
    queryFn: () => getRiskPolicies(realmName),
  });

  function closePanel() {
    setDraft(null);
    setEditing(null);
    setTesting(null);
  }

  useEffect(() => {
    if (!draft && !testing) opener.current?.focus();
  }, [draft, testing]);

  const save = useMutation({
    mutationFn: (input: RiskPolicyInput) => editing
      ? updateRiskPolicy(realmName, editing.id, input)
      : createRiskPolicy(realmName, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['riskPolicies', realmName] });
      closePanel();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteRiskPolicy(realmName, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['riskPolicies', realmName] });
      if (deleteTarget?.id === testing?.id) closePanel();
    },
    onSettled: () => setDeleteTarget(null),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      toggleRiskPolicy(realmName, id, enabled),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['riskPolicies', realmName] });
    },
  });

  function openEditor(button: HTMLButtonElement, policy?: RiskPolicy) {
    opener.current = button;
    save.reset();
    setTesting(null);
    setEditing(policy ?? null);
    setDraft(draftFor(policy));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canWrite || !draft?.name.trim() || !isComplete(draft.conditions) || save.isPending) return;
    save.mutate({ ...draft, conditions: draft.conditions });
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
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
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
              onClick={(event) => openEditor(event.currentTarget)}
              disabled={!!draft}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
            >
              {t('policies.create')}
            </button>
          )}
        </div>
      </div>

      {canWrite && testing && (
        <div key={testing.id} className="mb-6 space-y-3 rounded-lg border border-line bg-surface p-5">
          <h2 className="font-semibold text-fg">{testing.name}</h2>
          <button type="button" autoFocus onClick={closePanel} className="text-sm text-accent">
            {t('common:actions.close')}
          </button>
          <PolicyTest realm={realmName} target={{ policyId: testing.id }} />
        </div>
      )}

      {canWrite && draft && (
        <form
          key={editing?.id ?? 'new'}
          onSubmit={submit}
          className="mb-6 space-y-4 rounded-lg border border-line bg-surface p-3 shadow-sm sm:p-6"
        >
          <h2 className="text-lg font-semibold text-fg">{editing ? t('policies.editTitle') : t('policies.newTitle')}</h2>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="policy-name" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.name')} <span className="text-danger">*</span>
              </label>
              <input
                id="policy-name"
                autoFocus
                type="text"
                required
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder={t('policies.form.namePlaceholder')}
                className="w-full rounded-md border border-line-strong bg-surface text-fg px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="policy-action" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.action')}
              </label>
              <select
                id="policy-action"
                aria-describedby="policy-actions-hint"
                value={draft.action}
                onChange={(e) => setDraft({ ...draft, action: e.target.value as RiskPolicyInput['action'] })}
                className="w-full rounded-md border border-line-strong bg-surface text-fg px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="NO_ACTION">{t('action.noAction')}</option>
                <option value="NOTIFY">{t('action.notify')}</option>
                <option value="STEP_UP">{t('action.stepUp')}</option>
                <option value="TERMINATE">{t('action.terminate')}</option>
              </select>
            </div>
          </div>
          <p id="policy-actions-hint" className="text-sm text-subtle">{t('policies.form.actionsHint')}</p>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="policy-description" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.description')}
              </label>
              <input
                id="policy-description"
                type="text"
                value={draft.description ?? ''}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder={t('policies.form.descriptionPlaceholder')}
                className="w-full rounded-md border border-line-strong bg-surface text-fg px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="policy-client" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.clientId')}
              </label>
              <input
                id="policy-client"
                type="text"
                value={draft.clientId ?? ''}
                onChange={(e) => setDraft({ ...draft, clientId: e.target.value || null })}
                placeholder={t('policies.form.clientIdPlaceholder')}
                dir="ltr"
                className="w-full rounded-md border border-line-strong bg-surface text-fg px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="policy-priority" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.priority')}
              </label>
              <input
                id="policy-priority"
                type="number"
                min="-2147483648"
                max="2147483647"
                value={draft.priority ?? 0}
                onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value) })}
                className="w-full rounded-md border border-line-strong bg-surface text-fg px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="policy-risk-contribution" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.riskContribution')}
              </label>
              <input
                id="policy-risk-contribution"
                type="number"
                value={draft.riskScoreContribution ?? 0}
                onChange={(e) => setDraft({ ...draft, riskScoreContribution: Number(e.target.value) })}
                min="0"
                max="100"
                step="1"
                className="w-full rounded-md border border-line-strong bg-surface text-fg px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="policy-cooldown" className="mb-1.5 block text-sm font-medium text-muted">
                {t('policies.form.cooldownSeconds')}
              </label>
              <input
                id="policy-cooldown"
                type="number"
                max="2147483647"
                value={draft.cooldownSeconds ?? 300}
                onChange={(e) => setDraft({ ...draft, cooldownSeconds: Number(e.target.value) })}
                min="0"
                className="w-full rounded-md border border-line-strong bg-surface text-fg px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <p className="text-sm text-subtle">{t('policies.form.scoreHint')}</p>
          {editing?.neverMatches && (
            <p className="rounded-md bg-warning-soft p-3 text-sm text-warning-fg">
              {t('conditions.neverMatches')}
            </p>
          )}
          <PolicyConditions value={draft.conditions}
            onChange={(conditions) => setDraft({ ...draft, conditions })} />
          <PolicyTest realm={realmName} target={isComplete(draft.conditions)
            ? { conditions: draft.conditions, clientId: draft.clientId } : null} />

          {save.isError && (
            <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
              {getErrorMessage(save.error, editing ? t('policies.updateFailed') : t('policies.createFailed'))}
            </div>
          )}

          <div className="flex justify-end gap-3">
            <button type="button" disabled={save.isPending} onClick={closePanel}
              className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover">
              {t('common:actions.cancel')}
            </button>
            <button type="submit" disabled={!draft.name.trim() || !isComplete(draft.conditions) || save.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50">
              {save.isPending ? t('common:status.saving')
                : editing ? t('common:actions.saveChanges') : t('common:actions.create')}
            </button>
          </div>
        </form>
      )}

      {(toggleMutation.isError || deleteMutation.isError) && (
        <p role="alert" className="mb-3 text-sm text-danger-fg">{t('policies.updateFailed')}</p>
      )}
      {/* Policy table */}
      <div className="overflow-x-auto rounded-lg border border-line bg-surface shadow-sm">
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
                    {policy.neverMatches && (
                      <p className="mt-1 rounded bg-warning-soft p-2 text-xs text-warning-fg">{t('conditions.neverMatches')}</p>
                    )}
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
                      disabled={!canWrite || !!draft || toggleMutation.isPending || (policy.neverMatches && !policy.enabled)}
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
                          disabled={!!draft}
                          onClick={(event) => {
                            opener.current = event.currentTarget;
                            setTesting(policy);
                          }}
                          className="text-sm font-medium text-accent disabled:opacity-50"
                        >
                          {t('test.title')}
                        </button>
                      )}
                      {canWrite && (
                        <button
                          disabled={!!draft}
                          onClick={(event) => openEditor(event.currentTarget, policy)}
                          className="text-sm font-medium text-accent hover:text-accent"
                        >
                          {t('common:actions.edit')}
                        </button>
                      )}
                      {canWrite && (
                        <button
                          disabled={!!draft}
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

      <ConfirmDialog
        isOpen={!!deleteTarget}
        title={t('policies.deleteTitle')}
        message={
          deleteTarget
            ? t('policies.deleteMessage', { name: deleteTarget.name })
            : ''
        }
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
        confirmDisabled={deleteMutation.isPending}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
