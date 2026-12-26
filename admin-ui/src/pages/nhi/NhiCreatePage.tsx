import { useState, type FormEvent } from 'react';
import { Link, useParams, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { createNhiIdentity } from '../../api/nhi';
import type { NhiIdentityType } from '../../types';
import { useT } from '../../i18n';
import { identityTypeLabelKeys, NHI_IDENTITY_TYPES } from './labels';
import { Button } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { toList } from './listFields';
import { useFormFailure } from './useFormFailure';

export default function NhiCreatePage() {
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t, rich } = useT('nhi');

  const [form, setForm] = useState({
    name: '',
    identityType: 'MACHINE_TO_MACHINE' as NhiIdentityType,
    description: '',
    agentPurpose: '',
    permissionScopes: '',
    tags: '',
  });

  const notify = useNotify();
  const mutation = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      createNhiIdentity(name!, {
        name: form.name,
        identityType: form.identityType,
        description: form.description || undefined,
        agentPurpose: form.agentPurpose || undefined,
        permissionScopes: form.permissionScopes
          ? toList(form.permissionScopes)
          : undefined,
        tags: form.tags ? toList(form.tags) : undefined,
      }),
    onSuccess: (result) => {
      notify('success', ['nhi', 'create.success']);
      queryClient.invalidateQueries({ queryKey: ['nhi-identities', name] });
      navigate(`/console/realms/${name}/nhi/${result.id}`);
    },
  });

  const failure = useFormFailure(mutation.error, t('create.failed'));

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  const set = (field: string, value: string) =>
    setForm((f) => ({ ...f, [field]: value }));

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-fg">{t('create.title')}</h1>
        <p className="mt-1 text-sm text-subtle">
          {rich('create.subtitle', {
            realm: <span className="font-medium">{name}</span>,
          })}
        </p>
        <p className="mt-2 text-sm text-muted">{t('activationHint')}</p>
      </div>

      <form
        id={failure.id}
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="field-nhi-name"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('create.nameRequired')}
              </label>
              <input
                id="field-nhi-name"
                {...failure.field('name')}
                type="text"
                required
                placeholder={t('create.namePlaceholder')}
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="field-nhi-type"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('create.identityType')}
              </label>
              <select
                id="field-nhi-type"
                {...failure.field('identityType')}
                value={form.identityType}
                onChange={(e) => set('identityType', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                {NHI_IDENTITY_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {t(identityTypeLabelKeys[type])}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="field-nhi-description"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('create.description')}
            </label>
            <textarea
              id="field-nhi-description"
              {...failure.field('description')}
              rows={2}
              value={form.description}
              onChange={(e) => set('description', e.target.value)}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          {form.identityType === 'AI_AGENT' && (
            <div>
              <label
                htmlFor="field-nhi-purpose"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('create.agentPurpose')}
              </label>
              <input
                id="field-nhi-purpose"
                {...failure.field('agentPurpose')}
                type="text"
                placeholder={t('create.agentPurposePlaceholder')}
                value={form.agentPurpose}
                onChange={(e) => set('agentPurpose', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="field-nhi-scopes"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('create.permissionScopes')}
            </label>
            <input
              id="field-nhi-scopes"
              {...failure.field('permissionScopes')}
              type="text"
              dir="ltr"
              translate="no"
              placeholder="scope-a, scope-b"
              value={form.permissionScopes}
              onChange={(e) => set('permissionScopes', e.target.value)}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p className="mt-1 text-xs text-subtle">
              {t('create.commaSeparated')}
            </p>
          </div>

          <div>
            <label
              htmlFor="field-nhi-tags"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('create.tags')}
            </label>
            <input
              id="field-nhi-tags"
              {...failure.field('tags')}
              type="text"
              dir="ltr"
              translate="no"
              placeholder="prod, region-eu"
              value={form.tags}
              onChange={(e) => set('tags', e.target.value)}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p className="mt-1 text-xs text-subtle">
              {t('create.commaSeparated')}
            </p>
          </div>
        </div>

        {failure.alert}

        <div className="flex justify-end gap-3 border-t border-line pt-4">
          <Link
            to={`/console/realms/${name}/nhi`}
            className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('common:actions.cancel')}
          </Link>
          <Button
            type="submit"
            loading={mutation.isPending}
            loadingLabel={t('create.creating')}
          >
            {t('create.submit')}
          </Button>
        </div>
      </form>
    </div>
  );
}
