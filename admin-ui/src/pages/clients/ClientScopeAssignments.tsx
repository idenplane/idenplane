import { useState } from 'react';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import {
  getClientDefaultScopes,
  getClientOptionalScopes,
  assignClientDefaultScope,
  removeClientDefaultScope,
  assignClientOptionalScope,
  removeClientOptionalScope,
} from '../../api/clientScopes';
import type { ClientScope } from '../../types';
import ConfirmDialog from '../../components/ConfirmDialog';
import { Alert, Button, QueryState } from '../../components/ui';
import { useT } from '../../i18n';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormError } from './useFormError';

interface Props {
  realm: string;
  id: string;
  canWrite: boolean;
  scopes: ClientScope[] | undefined;
}

export default function ClientScopeAssignments({
  realm,
  id,
  canWrite,
  scopes,
}: Props) {
  const { t } = useT('clients');
  const defaults = useQuery({
    queryKey: ['clientDefaultScopes', realm, id],
    queryFn: () => getClientDefaultScopes(realm, id),
    meta: { feedback: 'local' },
  });
  const optional = useQuery({
    queryKey: ['clientOptionalScopes', realm, id],
    queryFn: () => getClientOptionalScopes(realm, id),
    meta: { feedback: 'local' },
  });
  const assigned = new Set(
    [...(defaults.data ?? []), ...(optional.data ?? [])].map(
      (scope) => scope.id,
    ),
  );
  const available =
    defaults.isSuccess && optional.isSuccess
      ? scopes?.filter((s) => !assigned.has(s.id))
      : undefined;
  return (
    <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
      <h2 className="text-lg font-semibold text-fg">
        {t('detail.scopes.title')}
      </h2>
      <ScopeGroup
        realm={realm}
        id={id}
        canWrite={canWrite}
        scopes={available}
        query={defaults}
        isDefault
      />
      <ScopeGroup
        realm={realm}
        id={id}
        canWrite={canWrite}
        scopes={available}
        query={optional}
        isDefault={false}
      />
    </div>
  );
}

function ScopeGroup({
  realm,
  id,
  scopes,
  canWrite,
  query,
  isDefault,
}: Props & { query: UseQueryResult<ClientScope[]>; isDefault: boolean }) {
  const { t, rich } = useT('clients');
  const notify = useNotify();
  const [selected, setSelected] = useState('');
  const [removing, setRemoving] = useState<ClientScope | null>(null);
  const assign = useActionMutation({
    feedback: 'local',
    mutationFn: (scopeId: string) =>
      (isDefault ? assignClientDefaultScope : assignClientOptionalScope)(
        realm,
        id,
        scopeId,
      ),
    onSuccess: async () => {
      setSelected('');
      notify('success', ['clients', 'detail.scopes.assigned']);
      await query.refetch();
    },
  });
  const remove = useActionMutation({
    feedback: 'local',
    mutationFn: (scopeId: string) =>
      (isDefault ? removeClientDefaultScope : removeClientOptionalScope)(
        realm,
        id,
        scopeId,
      ),
    onSuccess: async () => {
      notify('success', ['clients', 'detail.scopes.removed']);
      await query.refetch();
    },
  });
  const feedback = useFormError(assign.error);
  const fieldId = isDefault
    ? 'field-client-addDefaultScope'
    : 'field-client-addOptionalScope';
  return (
    <div className="space-y-2 border-t border-line pt-4">
      <h3 className="text-sm font-medium text-muted">
        {t(isDefault ? 'detail.scopes.default' : 'detail.scopes.optional')}
      </h3>
      <p className="text-xs text-subtle">
        {isDefault
          ? t('detail.scopes.defaultHint')
          : rich('detail.scopes.optionalHint', { param: <code>scope</code> })}
      </p>
      <QueryState
        query={query}
        loading={t('common:status.loading')}
        failed={t('common:errors.loadFailed')}
        empty={
          !query.data?.length && (
            <p className="text-sm text-subtle">
              {t(
                isDefault
                  ? 'detail.scopes.noDefault'
                  : 'detail.scopes.noOptional',
              )}
            </p>
          )
        }
      >
        <div className="flex flex-wrap gap-2">
          {query.data?.map((scope) => (
            <span
              key={scope.id}
              className={
                isDefault
                  ? 'inline-flex items-center gap-1 rounded-full bg-accent-soft px-3 py-1 text-sm font-medium text-accent'
                  : 'inline-flex items-center gap-1 rounded-full bg-warning-soft px-3 py-1 text-sm font-medium text-warning-fg'
              }
            >
              {scope.name}
              {canWrite && (
                <button
                  type="button"
                  aria-label={t('detail.scopes.remove', { name: scope.name })}
                  onClick={() => setRemoving(scope)}
                  disabled={assign.isPending}
                >
                  <svg
                    className="h-3.5 w-3.5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M6 18L18 6M6 6l12 12"
                    />
                  </svg>
                </button>
              )}
            </span>
          ))}
        </div>
      </QueryState>
      {!!scopes?.length && (
        <div id={feedback.formId} className="flex items-end gap-3">
          <div className="flex-1">
            <label
              htmlFor={fieldId}
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t(
                isDefault
                  ? 'detail.scopes.addDefault'
                  : 'detail.scopes.addOptional',
              )}
            </label>
            <select
              id={fieldId}
              {...feedback.field(
                'clientScopeId',
                feedback.error?.kind === 'validation',
              )}
              value={selected}
              disabled={!canWrite || assign.isPending}
              onChange={(e) => {
                assign.reset();
                setSelected(e.target.value);
              }}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            >
              <option value="">{t('detail.scopes.select')}</option>
              {scopes.map((scope) => (
                <option key={scope.id} value={scope.id}>
                  {scope.name}
                </option>
              ))}
            </select>
          </div>
          <Button
            onClick={() => assign.mutate(selected)}
            loading={assign.isPending}
            disabled={!canWrite || !scopes.some((s) => s.id === selected)}
          >
            {t('detail.scopes.assign')}
          </Button>
        </div>
      )}
      {feedback.error && (
        <Alert id={feedback.id}>{feedback.error.message}</Alert>
      )}
      {removing && (
        <ConfirmDialog
          isOpen
          title={t('detail.scopes.remove', { name: removing.name })}
          message={t('detail.scopes.removeConfirm', { name: removing.name })}
          onConfirm={() => remove.mutateAsync(removing.id)}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}
