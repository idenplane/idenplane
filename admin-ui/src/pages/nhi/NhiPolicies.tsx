import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createNhiCredentialPolicy,
  deleteNhiCredentialPolicy,
  getNhiCredentialPolicies,
  updateNhiCredentialPolicy,
  type CreateNhiCredentialPolicyDto,
  type NhiCredentialPolicy,
  type NhiCredentialType,
} from '../../api/nhi';
import ConfirmDialog from '../../components/ConfirmDialog';
import { Button, EmptyState, Input, QueryState } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormat, useT } from '../../i18n';
import { credentialTypeKeys } from './labels';
import { useFormFailure } from './useFormFailure';

const numberFields = [
  ['priority', 0, 2147483647, 0],
  ['rotationIntervalDays', 1, 365, 90],
  ['rotationBeforeDays', 1, 30, 7],
  ['maxCredentialAgeDays', 1, 730, 365],
  ['rotationOverlapSeconds', 0, 2592000, 86400],
  ['rateLimitPerMinute', 1, 2147483647, null],
  ['maxRequestsPerDay', 1, 2147483647, null],
  ['maxRequestsPerMonth', 1, 2147483647, null],
] as const;
const flags = [
  'enabled',
  'autoRotate',
  'requireCertificate',
  'requireIpRestriction',
  'requireAuditLogging',
] as const;

function PolicyEditor({
  realm,
  policy,
  onClose,
  onSaved,
}: {
  realm: string;
  policy?: NhiCredentialPolicy;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useT('nhi');
  const notify = useNotify();
  const save = useActionMutation({
    mutationKey: ['nhi-save-policy', realm],
    feedback: 'local',
    mutationFn: (body: CreateNhiCredentialPolicyDto) =>
      policy
        ? updateNhiCredentialPolicy(realm, policy.id, body)
        : createNhiCredentialPolicy(realm, body),
    onSuccess: () => {
      notify('success', [
        'nhi',
        policy ? 'policies.updated' : 'policies.created',
      ]);
      onSaved();
      onClose();
    },
  });
  const failure = useFormFailure(save.error, t('common:errors.saveFailed'));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    const data = new FormData(event.currentTarget);
    const description = String(data.get('description'));
    const body: CreateNhiCredentialPolicyDto = {
      name: String(data.get('name')),
      description: description || (policy?.description ? '' : undefined),
      credentialType: data.get('credentialType') as NhiCredentialType,
    };
    for (const [key] of numberFields) {
      const value = data.get(key);
      if (value) body[key] = Number(value);
      else if (
        key === 'maxRequestsPerDay' ||
        key === 'maxRequestsPerMonth' ||
        key === 'rateLimitPerMinute'
      ) {
        body[key] = null;
      }
    }
    for (const key of flags) body[key] = data.has(key);
    save.mutate(body);
  }

  return (
    <form
      id={failure.id}
      onSubmit={submit}
      className="space-y-4 rounded-lg border border-line p-4"
    >
      <h3 className="font-semibold text-fg">
        {t(policy ? 'policies.edit' : 'policies.create')}
      </h3>
      <fieldset
        disabled={save.isPending}
        className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3"
      >
        <Input
          label={t('detail.name')}
          name="name"
          autoFocus
          required
          pattern=".*\S.*"
          defaultValue={policy?.name}
          {...failure.field('name')}
        />
        <Input
          label={t('detail.description')}
          name="description"
          defaultValue={policy?.description ?? ''}
          {...failure.field('description')}
        />
        <label className="flex flex-col gap-1.5 text-sm text-fg">
          {t('credentialForm.type')}
          <select
            name="credentialType"
            defaultValue={policy?.credentialType ?? 'API_KEY'}
            {...failure.field('credentialType')}
            className="rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg"
          >
            {Object.entries(credentialTypeKeys).map(([type, key]) => (
              <option key={type} value={type}>
                {t(key)}
              </option>
            ))}
          </select>
        </label>
        {numberFields.map(([key, min, max, initial]) => (
          <Input
            key={key}
            name={key}
            label={t(`policies.${key}`)}
            type="number"
            dir="ltr"
            min={min}
            max={max}
            required={initial !== null}
            defaultValue={policy?.[key] ?? initial ?? ''}
            {...failure.field(key)}
          />
        ))}
        {flags.map((key) => (
          <label className="flex items-center gap-2 text-sm text-fg" key={key}>
            <input
              type="checkbox"
              name={key}
              defaultChecked={
                policy?.[key] ??
                (key === 'enabled' || key === 'requireAuditLogging')
              }
              {...failure.field(key)}
            />
            {t(`policies.${key}`)}
          </label>
        ))}
      </fieldset>
      <div className="space-y-1 text-sm text-muted">
        <p>{t('policies.limitsHint')}</p>
        <p>{t('policies.rotationHint')}</p>
        <p>{t('policies.auditHint')}</p>
      </div>
      {failure.alert}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" disabled={save.isPending} onClick={onClose}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" loading={save.isPending}>
          {t(policy ? 'common:actions.saveChanges' : 'common:actions.create')}
        </Button>
      </div>
    </form>
  );
}

export default function NhiPolicies({
  realm,
  canWrite,
}: {
  realm: string;
  canWrite: boolean;
}) {
  const { t } = useT('nhi');
  const format = useFormat();
  const notify = useNotify();
  const client = useQueryClient();
  const queryKey = ['nhi-policies', realm];
  const query = useQuery({
    queryKey,
    queryFn: () => getNhiCredentialPolicies(realm),
    meta: { feedback: 'local' },
  });
  const [editing, setEditing] = useState<NhiCredentialPolicy | 'new' | null>(
    null,
  );
  const [deleting, setDeleting] = useState<NhiCredentialPolicy | null>(null);
  function refresh() {
    client.invalidateQueries({ queryKey });
    client.invalidateQueries({ queryKey: ['nhi-rotation-status', realm] });
  }
  const remove = useActionMutation({
    feedback: 'local',
    mutationFn: (id: string) => deleteNhiCredentialPolicy(realm, id),
    onSuccess: () => {
      notify('success', ['nhi', 'policies.deleted']);
      refresh();
    },
  });
  const rows = query.data ?? [];
  return (
    <section className="mb-6 space-y-4 rounded-lg border border-line bg-surface p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-fg">{t('policies.title')}</h2>
        {canWrite && !editing && query.isSuccess && (
          <Button onClick={() => setEditing('new')}>
            {t('policies.create')}
          </Button>
        )}
      </div>
      <p className="text-sm text-muted">{t('policies.hint')}</p>
      <QueryState
        query={query}
        loading={t('policies.loading')}
        failed={t('policies.loadFailed')}
        empty={
          !rows.length && !editing && <EmptyState title={t('policies.empty')} />
        }
      >
        {canWrite && editing && (
          <PolicyEditor
            realm={realm}
            policy={editing === 'new' ? undefined : editing}
            onClose={() => setEditing(null)}
            onSaved={refresh}
          />
        )}
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table
              className="min-w-full divide-y divide-line text-start text-sm text-fg"
              aria-label={t('policies.title')}
            >
              <thead className="bg-sunken text-muted">
                <tr>
                  {(
                    [
                      'detail.name',
                      'credentialForm.type',
                      'policies.priority',
                      'policies.rotationIntervalDays',
                      'list.col.status',
                      'credentials.col.actions',
                    ] as const
                  ).map((key) => (
                    <th
                      key={key}
                      scope="col"
                      className="px-3 py-2 text-start font-medium"
                    >
                      {t(key)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((policy) => (
                  <tr key={policy.id}>
                    <td className="px-3 py-3">
                      <bdi>{policy.name}</bdi>
                      <p className="text-xs text-muted">{policy.description}</p>
                    </td>
                    <td className="px-3">
                      {t(credentialTypeKeys[policy.credentialType])}
                    </td>
                    <td className="px-3">{format.number(policy.priority)}</td>
                    <td className="px-3">
                      {format.number(policy.rotationIntervalDays)}
                    </td>
                    <td className="px-3">
                      {t(
                        policy.enabled
                          ? 'common:status.enabled'
                          : 'common:status.disabled',
                      )}
                    </td>
                    <td className="px-3">
                      {canWrite && (
                        <div className="flex gap-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={!!editing}
                            onClick={() => setEditing(policy)}
                          >
                            {t('common:actions.edit')}
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={!!editing}
                            loading={
                              remove.isPending && deleting?.id === policy.id
                            }
                            onClick={() => setDeleting(policy)}
                          >
                            {t('common:actions.delete')}
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {canWrite && deleting && (
          <ConfirmDialog
            isOpen
            title={t('policies.delete')}
            message={t('policies.deleteMessage', { name: deleting.name })}
            onClose={() => setDeleting(null)}
            onConfirm={() => remove.mutateAsync(deleting.id)}
          />
        )}
      </QueryState>
    </section>
  );
}
