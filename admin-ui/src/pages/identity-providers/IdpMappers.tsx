import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createIdpMapper,
  deleteIdpMapper,
  getIdpMappers,
  type IdpMapperPayload,
} from '../../api/identityProviders';
import ConfirmDialog from '../../components/ConfirmDialog';
import { Ltr } from '../../components/ui';
import type { IdentityProviderMapper } from '../../types';
import { getErrorMessage } from '../../utils/getErrorMessage';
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
        ? t('mappers.describe.clientRole', { client: m.targetClientId, role: m.target })
        : t('mappers.describe.role', { role: m.target })
      : m.mapperType === 'group'
        ? t('mappers.describe.group', { group: m.target })
        : m.target;
  const claim = m.claim ?? '';
  if (m.mapperType === 'attribute') {
    return m.claimValueRegex && m.claimValue
      ? t('mappers.describe.attributeMatching', { claim, pattern: m.claimValue, target })
      : t('mappers.describe.attribute', { claim, target });
  }
  if (!m.claim) return t('mappers.describe.always', { target });
  if (!m.claimValue) return t('mappers.describe.anyValue', { claim, target });
  if (m.claimValueRegex) {
    return t('mappers.describe.matches', { claim, pattern: m.claimValue, target });
  }
  return t('mappers.describe.equals', { claim, value: m.claimValue, target });
}

/** The identity provider's mappers: listed, added and deleted. */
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
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [toDelete, setToDelete] = useState<IdentityProviderMapper | null>(null);
  const [error, setError] = useState<string | null>(null);
  const queryKey = ['identity-provider-mappers', realmName, alias];

  const { data: mappers, isError } = useQuery({
    queryKey,
    queryFn: () => getIdpMappers(realmName, alias),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey });

  const createMutation = useMutation({
    mutationFn: (payload: IdpMapperPayload) =>
      createIdpMapper(realmName, alias, payload),
    onSuccess: () => {
      setAdding(false);
      setForm(emptyForm);
      setError(null);
      void refresh();
    },
    onError: (err: unknown) =>
      setError(getErrorMessage(err, t('mappers.addFailed'))),
  });

  const deleteMutation = useMutation({
    mutationFn: (mapperId: string) =>
      deleteIdpMapper(realmName, alias, mapperId),
    onSuccess: () => {
      setToDelete(null);
      void refresh();
    },
    onError: (err: unknown) => {
      setToDelete(null);
      setError(getErrorMessage(err, t('mappers.deleteFailed')));
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const isAttribute = form.mapperType === 'attribute';
    createMutation.mutate({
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

  const claimLabel = saml ? t('mappers.form.attributeName') : t('mappers.form.claim');
  const list = mappers ?? [];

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
        {canWrite && !adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="shrink-0 rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('mappers.add')}
          </button>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg"
        >
          {error}
        </div>
      )}

      {isError ? (
        <p className="text-sm text-danger-fg">{t('mappers.loadFailed')}</p>
      ) : list.length === 0 ? (
        <p className="text-sm text-subtle">
          {t('mappers.empty')}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-start text-xs uppercase text-subtle">
                <th className="py-2 font-medium">{t('mappers.columns.name')}</th>
                <th className="py-2 font-medium">{t('mappers.columns.type')}</th>
                <th className="py-2 font-medium">{t('mappers.columns.sync')}</th>
                <th className="py-2 font-medium">{t('mappers.columns.mapping')}</th>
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
                    {TYPE_LABELS[m.mapperType] ? t(TYPE_LABELS[m.mapperType]) : m.mapperType}
                  </td>
                  <td className="py-2 text-muted">{m.syncMode}</td>
                  <td className="py-2 font-mono text-xs break-all text-muted">
                    {describeIdpMapper(m, t)}
                  </td>
                  <td className="py-2 text-end">
                    {canWrite && (
                      <button
                        type="button"
                        onClick={() => setToDelete(m)}
                        aria-label={t('mappers.deleteLabel', { name: m.name })}
                        className="text-xs font-medium text-danger-fg hover:underline"
                      >
                        {t('common:actions.delete')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {adding && (
        <form
          onSubmit={handleSubmit}
          className="space-y-4 border-t border-line pt-4"
          aria-label={t('mappers.form.label')}
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="field-idp-mapper-name" className={labelClass}>
                {t('mappers.form.name')} *
              </label>
              <input
                id="field-idp-mapper-name"
                required
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="field-idp-mapper-type" className={labelClass}>
                {t('mappers.form.type')}
              </label>
              <select
                id="field-idp-mapper-type"
                value={form.mapperType}
                onChange={(e) => set('mapperType', e.target.value)}
                className={inputClass}
              >
                <option value="role">{t('mappers.types.role')}</option>
                <option value="group">{t('mappers.types.group')}</option>
                <option value="attribute">{t('mappers.types.attribute')}</option>
              </select>
            </div>
            <div>
              <label htmlFor="field-idp-mapper-sync" className={labelClass}>
                {t('mappers.form.syncMode')}
              </label>
              <select
                id="field-idp-mapper-sync"
                value={form.syncMode}
                onChange={(e) => set('syncMode', e.target.value)}
                className={inputClass}
              >
                <option value="FORCE">{t('mappers.form.syncModes.force')}</option>
                <option value="IMPORT">{t('mappers.form.syncModes.import')}</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="field-idp-mapper-claim" className={labelClass}>
                {claimLabel}
                {form.mapperType === 'attribute' ? ' *' : ''}
              </label>
              <input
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
              {form.mapperType !== 'attribute' && (
                <p className="mt-1 text-xs text-subtle">
                  {t('mappers.form.claimHint')}
                </p>
              )}
            </div>
            {showValue && (
              <div>
                <label htmlFor="field-idp-mapper-value" className={labelClass}>
                  {form.claimValueRegex ? t('mappers.form.pattern') : t('mappers.form.value')}
                  {form.claimValueRegex ? ' *' : ''}
                </label>
                <input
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
              id="field-idp-mapper-regex"
              type="checkbox"
              checked={form.claimValueRegex}
              onChange={(e) =>
                setForm((f) => ({ ...f, claimValueRegex: e.target.checked }))
              }
              aria-describedby="field-idp-mapper-regex-help"
              className="mt-0.5 h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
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
              <label htmlFor="field-idp-mapper-target" className={labelClass}>
                {form.mapperType === 'role'
                  ? t('mappers.form.targetRole')
                  : form.mapperType === 'group'
                    ? t('mappers.form.targetGroup')
                    : t('mappers.form.targetAttribute')}{' '}
                *
              </label>
              <input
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
            </div>
            {form.mapperType === 'role' && (
              <div>
                <label htmlFor="field-idp-mapper-client" className={labelClass}>
                  {t('mappers.form.client')}
                </label>
                <input
                  id="field-idp-mapper-client"
                  value={form.targetClientId}
                  onChange={(e) => set('targetClientId', e.target.value)}
                  placeholder={t('mappers.form.clientPlaceholder')}
                  className={inputClass}
                />
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setAdding(false);
                setError(null);
              }}
              className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
            >
              {t('common:actions.cancel')}
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {createMutation.isPending ? t('mappers.form.adding') : t('common:actions.add')}
            </button>
          </div>
        </form>
      )}

      <ConfirmDialog
        isOpen={toDelete !== null}
        title={t('mappers.deleteTitle')}
        message={rich('mappers.deleteMessage', { name: <Ltr>{toDelete?.name ?? ''}</Ltr> })}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        onCancel={() => setToDelete(null)}
      />
    </section>
  );
}
