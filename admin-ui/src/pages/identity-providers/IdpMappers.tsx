import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createIdpMapper,
  updateIdpMapper,
  deleteIdpMapper,
  getIdpMappers,
  type IdpMapperPayload,
} from '../../api/identityProviders';
import { useNotify } from '../../hooks/useNotify';
import ActionConfirmDialog from './ActionConfirmDialog';
import { Button, EmptyState, Ltr, QueryState } from '../../components/ui';
import type { IdentityProviderMapper } from '../../types';
import { useActionMutation } from '../../hooks/useActionMutation';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useFormFeedback } from './useFormFeedback';
import { useT, type TranslationKey, type Translator } from '../../i18n';

type Translate = Translator<'identity-providers'>['t'];

const inputClass =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';
const labelClass = 'mb-1.5 block text-sm font-medium text-muted';

const TYPE_LABELS: Record<string, TranslationKey<'identity-providers'>> = {
  role: 'mappers.types.role',
  group: 'mappers.types.group',
  attribute: 'mappers.types.attribute',
};

const emptyForm = {
  name: '',
  mapperType: 'role',
  syncMode: 'FORCE',
  claim: '',
  claimValue: '',
  claimValueRegex: false,
  target: '',
  targetClientId: '',
};

/** What a mapper does, in one line. */
function describeIdpMapper(m: IdentityProviderMapper, t: Translate): string {
  const target =
    m.mapperType === 'role'
      ? m.targetClientId
        ? t('mappers.describe.clientRole', {
            client: m.targetClientId,
            role: m.target,
          })
        : t('mappers.describe.role', { role: m.target })
      : m.mapperType === 'group'
        ? t('mappers.describe.group', { group: m.target })
        : m.target;
  const claim = m.claim ?? '';
  if (m.mapperType === 'attribute') {
    return m.claimValueRegex && m.claimValue
      ? t('mappers.describe.attributeMatching', {
          claim,
          pattern: m.claimValue,
          target,
        })
      : t('mappers.describe.attribute', { claim, target });
  }
  if (!m.claim) return t('mappers.describe.always', { target });
  if (!m.claimValue) return t('mappers.describe.anyValue', { claim, target });
  if (m.claimValueRegex) {
    return t('mappers.describe.matches', {
      claim,
      pattern: m.claimValue,
      target,
    });
  }
  return t('mappers.describe.equals', { claim, value: m.claimValue, target });
}

export default function IdpMappers({
  realmName,
  alias,
  saml,
  canWrite,
}: {
  realmName: string;
  alias: string;
  saml: boolean;
  canWrite: boolean;
}) {
  const { t, rich } = useT('identity-providers');
  const queryClient = useQueryClient();
  const notify = useNotify();
  const [editor, setEditor] = useState<IdentityProviderMapper | 'new' | null>(
    null,
  );
  const editing = editor === 'new' ? null : editor;
  const [form, setForm] = useState(emptyForm);
  const [toDelete, setToDelete] = useState<IdentityProviderMapper | null>(null);
  const queryKey = ['identity-provider-mappers', realmName, alias];

  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey,
    queryFn: () => getIdpMappers(realmName, alias),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey });

  const save = useActionMutation({
    success: [
      'identity-providers',
      editing ? 'mappers.updated' : 'mappers.created',
    ],
    mutationFn: (payload: IdpMapperPayload) =>
      editing
        ? updateIdpMapper(realmName, alias, editing.id, payload)
        : createIdpMapper(realmName, alias, payload),
    onError: markInlineFeedback,
    onSuccess: async () => {
      await refresh();
      setEditor(null);
    },
  });
  const feedback = useFormFeedback(save.error);

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (mapperId: string) =>
      deleteIdpMapper(realmName, alias, mapperId),
    onSuccess: () => {
      notify('success', ['identity-providers', 'mappers.deleted']);
      return refresh();
    },
  });

  function openEditor(mapper?: IdentityProviderMapper) {
    save.reset();
    setEditor(mapper ?? 'new');
    setForm(
      mapper
        ? {
            name: mapper.name,
            mapperType: mapper.mapperType,
            syncMode: mapper.syncMode,
            claim: mapper.claim ?? '',
            claimValue: mapper.claimValue ?? '',
            claimValueRegex: mapper.claimValueRegex ?? false,
            target: mapper.target,
            targetClientId: mapper.targetClientId ?? '',
          }
        : emptyForm,
    );
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite || !editor) return;
    const isAttribute = form.mapperType === 'attribute';
    save.mutate({
      name: form.name,
      mapperType: form.mapperType,
      syncMode: form.syncMode,
      claim: form.claim || null,
      claimValue:
        isAttribute && !form.claimValueRegex ? null : form.claimValue || null,
      claimValueRegex: form.claimValueRegex,
      target: form.target,
      targetClientId:
        form.mapperType === 'role' ? form.targetClientId || null : null,
    });
  }

  const set = (
    field: Exclude<keyof typeof emptyForm, 'claimValueRegex'>,
    value: string,
  ) => setForm((f) => ({ ...f, [field]: value }));
  const showValue = form.mapperType !== 'attribute' || form.claimValueRegex;

  const claimLabel = saml
    ? t('mappers.form.attributeName')
    : t('mappers.form.claim');
  const list = query.data ?? [];

  return (
    <section
      className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
      aria-labelledby="idp-mappers-heading"
    >
      <div className="flex items-center justify-between">
        <div>
          <h2
            id="idp-mappers-heading"
            className="text-lg font-semibold text-fg"
          >
            {t('mappers.title')}
          </h2>
          <p className="mt-1 text-xs text-subtle">
            {saml ? t('mappers.intro.saml') : t('mappers.intro.oidc')}
          </p>
        </div>
        {canWrite && query.isSuccess && !editor && (
          <button
            type="button"
            onClick={() => openEditor()}
            className="shrink-0 rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('mappers.add')}
          </button>
        )}
      </div>

      <QueryState
        query={query}
        loading={t('common:status.loading')}
        failed={t('mappers.loadFailed')}
        empty={
          !editor &&
          list.length === 0 && <EmptyState title={t('mappers.empty')} />
        }
      >
        {list.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-start text-xs uppercase text-subtle">
                  <th className="py-2 font-medium">
                    {t('mappers.columns.name')}
                  </th>
                  <th className="py-2 font-medium">
                    {t('mappers.columns.type')}
                  </th>
                  <th className="py-2 font-medium">
                    {t('mappers.columns.sync')}
                  </th>
                  <th className="py-2 font-medium">
                    {t('mappers.columns.mapping')}
                  </th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {list.map((m) => (
                  <tr key={m.id} className="border-t border-line">
                    <td className="py-2 text-fg">
                      <Ltr>{m.name}</Ltr>
                    </td>
                    <td className="py-2 text-muted">
                      {TYPE_LABELS[m.mapperType]
                        ? t(TYPE_LABELS[m.mapperType])
                        : m.mapperType}
                    </td>
                    <td className="py-2 text-muted">{m.syncMode}</td>
                    <td className="py-2 font-mono text-xs break-all text-muted">
                      {describeIdpMapper(m, t)}
                    </td>
                    <td className="py-2 text-end">
                      {canWrite && !editor && (
                        <div className="flex justify-end gap-3">
                          <button
                            type="button"
                            className="text-xs font-medium text-accent hover:underline"
                            onClick={() => openEditor(m)}
                            aria-label={t('mappers.editLabel', {
                              name: m.name,
                            })}
                          >
                            {t('common:actions.edit')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setToDelete(m)}
                            aria-label={t('mappers.deleteLabel', {
                              name: m.name,
                            })}
                            className="text-xs font-medium text-danger-fg hover:underline"
                          >
                            {t('common:actions.delete')}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {canWrite && editor && (
          <form
            onSubmit={handleSubmit}
            className="space-y-4 border-t border-line pt-4"
            aria-label={
              editing
                ? t('mappers.editLabel', { name: editing.name })
                : t('mappers.form.label')
            }
          >
            <fieldset className="space-y-4" disabled={save.isPending}>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label htmlFor="field-idp-mapper-name" className={labelClass}>
                    {t('mappers.form.name')} *
                  </label>
                  <input
                    {...feedback.field('name')}
                    id="field-idp-mapper-name"
                    required
                    value={form.name}
                    onChange={(e) => set('name', e.target.value)}
                    className={inputClass}
                  />
                  {feedback.message('name')}
                </div>
                <div>
                  <label htmlFor="field-idp-mapper-type" className={labelClass}>
                    {t('mappers.form.type')}
                  </label>
                  <select
                    {...feedback.field('mapperType')}
                    id="field-idp-mapper-type"
                    value={form.mapperType}
                    onChange={(e) => set('mapperType', e.target.value)}
                    className={inputClass}
                  >
                    <option value="role">{t('mappers.types.role')}</option>
                    <option value="group">{t('mappers.types.group')}</option>
                    <option value="attribute">
                      {t('mappers.types.attribute')}
                    </option>
                  </select>
                  {feedback.message('mapperType')}
                </div>
                <div>
                  <label htmlFor="field-idp-mapper-sync" className={labelClass}>
                    {t('mappers.form.syncMode')}
                  </label>
                  <select
                    {...feedback.field('syncMode')}
                    id="field-idp-mapper-sync"
                    value={form.syncMode}
                    onChange={(e) => set('syncMode', e.target.value)}
                    className={inputClass}
                  >
                    <option value="FORCE">
                      {t('mappers.form.syncModes.force')}
                    </option>
                    <option value="IMPORT">
                      {t('mappers.form.syncModes.import')}
                    </option>
                  </select>
                  {feedback.message('syncMode')}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="field-idp-mapper-claim"
                    className={labelClass}
                  >
                    {claimLabel}
                    {form.mapperType === 'attribute' ? ' *' : ''}
                  </label>
                  <input
                    {...feedback.field('claim')}
                    id="field-idp-mapper-claim"
                    required={form.mapperType === 'attribute'}
                    value={form.claim}
                    onChange={(e) => set('claim', e.target.value)}
                    placeholder={
                      saml
                        ? 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups'
                        : t('mappers.form.claimPlaceholder')
                    }
                    dir="ltr"
                    className={inputClass}
                  />
                  {feedback.message('claim')}
                  {form.mapperType !== 'attribute' && (
                    <p className="mt-1 text-xs text-subtle">
                      {t('mappers.form.claimHint')}
                    </p>
                  )}
                </div>
                {showValue && (
                  <div>
                    <label
                      htmlFor="field-idp-mapper-value"
                      className={labelClass}
                    >
                      {form.claimValueRegex
                        ? t('mappers.form.pattern')
                        : t('mappers.form.value')}
                      {form.claimValueRegex ? ' *' : ''}
                    </label>
                    <input
                      {...feedback.field('claimValue')}
                      id="field-idp-mapper-value"
                      required={form.claimValueRegex}
                      maxLength={form.claimValueRegex ? 256 : undefined}
                      value={form.claimValue}
                      onChange={(e) => set('claimValue', e.target.value)}
                      placeholder={
                        form.claimValueRegex
                          ? t('mappers.form.patternPlaceholder')
                          : t('mappers.form.valuePlaceholder')
                      }
                      dir="ltr"
                      className={inputClass}
                    />
                    {feedback.message('claimValue')}
                    <p className="mt-1 text-xs text-subtle">
                      {form.claimValueRegex
                        ? form.mapperType === 'attribute'
                          ? t('mappers.form.patternHintAttribute')
                          : t('mappers.form.patternHint')
                        : t('mappers.form.valueHint')}
                    </p>
                  </div>
                )}
              </div>

              <div className="flex items-start gap-2">
                <input
                  {...feedback.field(
                    'claimValueRegex',
                    'field-idp-mapper-regex-help',
                  )}
                  id="field-idp-mapper-regex"
                  type="checkbox"
                  checked={form.claimValueRegex}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      claimValueRegex: e.target.checked,
                    }))
                  }
                  className="mt-0.5 h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                />
                {feedback.message('claimValueRegex')}
                <div>
                  <label
                    htmlFor="field-idp-mapper-regex"
                    className="text-sm text-muted"
                  >
                    {t('mappers.form.regex')}
                  </label>
                  <p
                    id="field-idp-mapper-regex-help"
                    className="text-xs text-subtle"
                  >
                    {rich('mappers.form.regexHelp', {
                      example1: <code>eng-.*</code>,
                      example2: <code>(sales|support)</code>,
                    })}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="field-idp-mapper-target"
                    className={labelClass}
                  >
                    {form.mapperType === 'role'
                      ? t('mappers.form.targetRole')
                      : form.mapperType === 'group'
                        ? t('mappers.form.targetGroup')
                        : t('mappers.form.targetAttribute')}{' '}
                    *
                  </label>
                  <input
                    {...feedback.field('target')}
                    id="field-idp-mapper-target"
                    required
                    value={form.target}
                    onChange={(e) => set('target', e.target.value)}
                    placeholder={
                      form.mapperType === 'attribute'
                        ? t('mappers.form.targetAttributePlaceholder')
                        : form.mapperType === 'group'
                          ? t('mappers.form.targetGroupPlaceholder')
                          : t('mappers.form.targetRolePlaceholder')
                    }
                    className={inputClass}
                  />
                  {feedback.message('target')}
                </div>
                {form.mapperType === 'role' && (
                  <div>
                    <label
                      htmlFor="field-idp-mapper-client"
                      className={labelClass}
                    >
                      {t('mappers.form.client')}
                    </label>
                    <input
                      {...feedback.field('targetClientId')}
                      id="field-idp-mapper-client"
                      value={form.targetClientId}
                      onChange={(e) => set('targetClientId', e.target.value)}
                      placeholder={t('mappers.form.clientPlaceholder')}
                      className={inputClass}
                    />
                    {feedback.message('targetClientId')}
                  </div>
                )}
              </div>
            </fieldset>
            {feedback.summary}
            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                disabled={save.isPending}
                onClick={() => setEditor(null)}
              >
                {t('common:actions.cancel')}
              </Button>
              <Button
                type="submit"
                loading={save.isPending}
                loadingLabel={
                  editing ? t('detail.saving') : t('mappers.form.adding')
                }
              >
                {editing ? t('mappers.save') : t('common:actions.add')}
              </Button>
            </div>
          </form>
        )}

        <ActionConfirmDialog
          isOpen={toDelete !== null}
          title={t('mappers.deleteTitle')}
          message={rich('mappers.deleteMessage', {
            name: <Ltr>{toDelete?.name ?? ''}</Ltr>,
          })}
          onConfirm={() => deleteMutation.mutateAsync(toDelete!.id)}
          onClose={() => setToDelete(null)}
        />
      </QueryState>
    </section>
  );
}
