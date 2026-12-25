import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  createFederationMapper,
  updateFederationMapper,
  deleteFederationMapper,
  type FederationMapperPayload,
} from '../../api/userFederation';
import { useNotify } from '../../hooks/useNotify';
import ActionConfirmDialog from '../identity-providers/ActionConfirmDialog';
import type { UserFederationMapper } from '../../types';
import { useActionMutation } from '../../hooks/useActionMutation';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useFormFeedback } from '../identity-providers/useFormFeedback';
import { useT, type Translator } from '../../i18n';
import { Button, EmptyState, Ltr } from '../../components/ui';

const ATTRIBUTE = 'user-attribute-ldap-mapper';
const GROUP = 'group-ldap-mapper';

const inputClass =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';
const labelClass = 'mb-1.5 block text-sm font-medium text-muted';

const emptyForm = {
  name: '',
  mapperType: ATTRIBUTE,
  ldapAttribute: '',
  userAttribute: '',
  groupsDn: '',
  groupsFilter: '',
  groupObjectClass: 'groupOfNames',
  groupNameLdapAttr: 'cn',
  retrieveStrategy: 'member',
  membershipAttrType: 'DN',
  /** 'true' or '': resolve nested group membership. */
  nestedGroups: '',
};

function describeMapper(
  m: UserFederationMapper,
  t: Translator<'user-federation'>['t'],
): string {
  if (m.mapperType === GROUP) {
    const c = m.config ?? {};
    const strategy =
      c['retrieveStrategy'] === 'memberOf'
        ? 'memberOf'
        : m.ldapAttribute || 'member';
    const dn = String(c['groupsDn'] ?? '');
    return c['nestedGroups'] === true
      ? t('mappers.groupMappingNested', { dn, strategy })
      : t('mappers.groupMapping', { dn, strategy });
  }
  return t('mappers.attributeMapping', {
    from: m.ldapAttribute,
    to: m.userAttribute,
  });
}

export default function FederationMappers({
  realmName,
  federationId,
  mappers,
  canWrite,
}: {
  realmName: string;
  federationId: string;
  mappers: UserFederationMapper[];
  canWrite: boolean;
}) {
  const { t, rich } = useT('user-federation');
  const queryClient = useQueryClient();
  const notify = useNotify();
  const [editor, setEditor] = useState<UserFederationMapper | 'new' | null>(
    null,
  );
  const editing = editor === 'new' ? null : editor;
  const [form, setForm] = useState(emptyForm);
  const [toDelete, setToDelete] = useState<UserFederationMapper | null>(null);

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: ['user-federation', realmName, federationId],
    });

  const save = useActionMutation({
    success: [
      'user-federation',
      editing ? 'mappers.updated' : 'mappers.created',
    ],
    mutationFn: (payload: FederationMapperPayload) =>
      editing
        ? updateFederationMapper(realmName, federationId, editing.id, payload)
        : createFederationMapper(realmName, federationId, payload),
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
      deleteFederationMapper(realmName, federationId, mapperId),
    onSuccess: () => {
      notify('success', ['user-federation', 'mappers.deleted']);
      return refresh();
    },
  });

  function openEditor(mapper?: UserFederationMapper) {
    save.reset();
    setEditor(mapper ?? 'new');
    const config = mapper?.config ?? {};
    setForm(
      mapper
        ? {
            name: mapper.name,
            mapperType: mapper.mapperType,
            ldapAttribute: mapper.ldapAttribute,
            userAttribute: mapper.userAttribute,
            groupsDn: String(config.groupsDn ?? ''),
            groupsFilter: String(config.groupsFilter ?? ''),
            groupObjectClass: String(
              config.groupObjectClass ?? emptyForm.groupObjectClass,
            ),
            groupNameLdapAttr: String(
              config.groupNameLdapAttr ?? emptyForm.groupNameLdapAttr,
            ),
            retrieveStrategy: String(
              config.retrieveStrategy ?? emptyForm.retrieveStrategy,
            ),
            membershipAttrType: String(
              config.membershipAttrType ?? emptyForm.membershipAttrType,
            ),
            nestedGroups: config.nestedGroups === true ? 'true' : '',
          }
        : emptyForm,
    );
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite || !editor) return;
    const payload: FederationMapperPayload =
      form.mapperType === GROUP
        ? {
            name: form.name,
            mapperType: GROUP,
            ldapAttribute:
              form.ldapAttribute ||
              (form.retrieveStrategy === 'memberOf' ? 'memberOf' : 'member'),
            config: {
              ...editing?.config,
              groupsDn: form.groupsDn,
              groupsFilter: form.groupsFilter || undefined,
              groupObjectClass: form.groupObjectClass,
              groupNameLdapAttr: form.groupNameLdapAttr,
              retrieveStrategy: form.retrieveStrategy,
              membershipAttrType: form.membershipAttrType,
              nestedGroups:
                form.nestedGroups === 'true' &&
                !(
                  form.retrieveStrategy === 'member' &&
                  form.membershipAttrType === 'UID'
                ),
            },
          }
        : {
            name: form.name,
            mapperType: ATTRIBUTE,
            ldapAttribute: form.ldapAttribute,
            userAttribute: form.userAttribute,
            ...(editing?.mapperType === GROUP ? { config: {} } : {}),
          };
    save.mutate(payload);
  }

  const set = (field: keyof typeof emptyForm, value: string) =>
    setForm((f) => ({ ...f, [field]: value }));

  return (
    <section
      className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
      aria-labelledby="mappers-heading"
    >
      <div className="flex items-center justify-between">
        <div>
          <h2 id="mappers-heading" className="text-lg font-semibold text-fg">
            {t('mappers.title')}
          </h2>
          <p className="mt-1 text-xs text-subtle">{t('mappers.description')}</p>
        </div>
        {canWrite && !editor && (
          <button
            type="button"
            onClick={() => openEditor()}
            className="rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('mappers.add')}
          </button>
        )}
      </div>

      {mappers.length === 0 ? (
        <EmptyState title={t('mappers.empty')} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-start text-xs uppercase text-subtle">
                <th className="py-2 font-medium">{t('mappers.col.name')}</th>
                <th className="py-2 font-medium">{t('mappers.col.type')}</th>
                <th className="py-2 font-medium">{t('mappers.col.mapping')}</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {mappers.map((m) => (
                <tr key={m.id} className="border-t border-line">
                  <td className="py-2 text-fg">{m.name}</td>
                  <td className="py-2 text-muted">
                    {m.mapperType === GROUP
                      ? t('mappers.type.groups')
                      : t('mappers.type.attribute')}
                  </td>
                  <td className="py-2 text-xs text-muted">
                    <Ltr className="font-mono">{describeMapper(m, t)}</Ltr>
                  </td>
                  <td className="py-2 text-end">
                    {canWrite && !editor && (
                      <div className="flex justify-end gap-3">
                        <button
                          type="button"
                          className="text-xs font-medium text-accent hover:underline"
                          onClick={() => openEditor(m)}
                          aria-label={t('mappers.editLabel', { name: m.name })}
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
              : t('mappers.addFormLabel')
          }
        >
          <fieldset className="space-y-4" disabled={save.isPending}>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="field-mapper-name" className={labelClass}>
                  {t('mappers.form.name')}
                </label>
                <input
                  {...feedback.field('name')}
                  id="field-mapper-name"
                  required
                  value={form.name}
                  onChange={(e) => set('name', e.target.value)}
                  className={inputClass}
                />
                {feedback.message('name')}
              </div>
              <div>
                <label htmlFor="field-mapper-type" className={labelClass}>
                  {t('mappers.col.type')}
                </label>
                <select
                  {...feedback.field('mapperType')}
                  id="field-mapper-type"
                  value={form.mapperType}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      mapperType: e.target.value,
                      ldapAttribute: '',
                    })
                  }
                  className={inputClass}
                >
                  <option value={ATTRIBUTE}>
                    {t('mappers.type.attribute')}
                  </option>
                  <option value={GROUP}>{t('mappers.type.groups')}</option>
                </select>
                {feedback.message('mapperType')}
              </div>
            </div>

            {form.mapperType === ATTRIBUTE ? (
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="field-mapper-ldapAttribute"
                    className={labelClass}
                  >
                    {t('mappers.form.ldapAttribute')}
                  </label>
                  <input
                    {...feedback.field('ldapAttribute')}
                    id="field-mapper-ldapAttribute"
                    required
                    value={form.ldapAttribute}
                    onChange={(e) => set('ldapAttribute', e.target.value)}
                    placeholder={t('mappers.form.ldapAttributePlaceholder')}
                    dir="ltr"
                    className={inputClass}
                  />
                  {feedback.message('ldapAttribute')}
                </div>
                <div>
                  <label
                    htmlFor="field-mapper-userAttribute"
                    className={labelClass}
                  >
                    {t('mappers.form.userAttribute')}
                  </label>
                  <input
                    {...feedback.field('userAttribute')}
                    id="field-mapper-userAttribute"
                    required
                    value={form.userAttribute}
                    onChange={(e) => set('userAttribute', e.target.value)}
                    placeholder={t('mappers.form.userAttributePlaceholder')}
                    dir="ltr"
                    className={inputClass}
                  />
                  {feedback.message('userAttribute')}
                </div>
              </div>
            ) : (
              <>
                <div>
                  <label htmlFor="field-mapper-groupsDn" className={labelClass}>
                    {t('mappers.form.groupsDn')}
                  </label>
                  <input
                    {...feedback.field('config.groupsDn')}
                    id="field-mapper-groupsDn"
                    required
                    value={form.groupsDn}
                    onChange={(e) => set('groupsDn', e.target.value)}
                    placeholder="ou=groups,dc=example,dc=org"
                    dir="ltr"
                    className={inputClass}
                  />
                  {feedback.message('config.groupsDn')}
                </div>
                <div>
                  <label
                    htmlFor="field-mapper-groupsFilter"
                    className={labelClass}
                  >
                    {t('mappers.form.groupsFilter')}
                  </label>
                  <input
                    {...feedback.field(
                      'config.groupsFilter',
                      'field-mapper-groupsFilter-hint',
                    )}
                    id="field-mapper-groupsFilter"
                    value={form.groupsFilter}
                    onChange={(e) => set('groupsFilter', e.target.value)}
                    dir="ltr"
                    className={inputClass}
                  />
                  {feedback.message('config.groupsFilter')}
                  <p
                    id="field-mapper-groupsFilter-hint"
                    className="mt-1 text-xs text-subtle"
                  >
                    {rich('mappers.form.groupsFilterHint', {
                      example: <Ltr className="font-mono">(cn=team-*)</Ltr>,
                    })}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="field-mapper-groupObjectClass"
                      className={labelClass}
                    >
                      {t('mappers.form.groupObjectClass')}
                    </label>
                    <input
                      {...feedback.field('config.groupObjectClass')}
                      id="field-mapper-groupObjectClass"
                      value={form.groupObjectClass}
                      onChange={(e) => set('groupObjectClass', e.target.value)}
                      dir="ltr"
                      className={inputClass}
                    />
                    {feedback.message('config.groupObjectClass')}
                  </div>
                  <div>
                    <label
                      htmlFor="field-mapper-groupNameLdapAttr"
                      className={labelClass}
                    >
                      {t('mappers.form.groupNameAttribute')}
                    </label>
                    <input
                      {...feedback.field('config.groupNameLdapAttr')}
                      id="field-mapper-groupNameLdapAttr"
                      value={form.groupNameLdapAttr}
                      onChange={(e) => set('groupNameLdapAttr', e.target.value)}
                      dir="ltr"
                      className={inputClass}
                    />
                    {feedback.message('config.groupNameLdapAttr')}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="field-mapper-retrieveStrategy"
                      className={labelClass}
                    >
                      {t('mappers.form.membershipsFrom')}
                    </label>
                    <select
                      {...feedback.field('config.retrieveStrategy')}
                      id="field-mapper-retrieveStrategy"
                      value={form.retrieveStrategy}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          retrieveStrategy: e.target.value,
                          ldapAttribute: '',
                        })
                      }
                      className={inputClass}
                    >
                      <option value="member">
                        {t('mappers.form.membershipsFromMember')}
                      </option>
                      <option value="memberOf">
                        {t('mappers.form.membershipsFromMemberOf')}
                      </option>
                    </select>
                    {feedback.message('config.retrieveStrategy')}
                  </div>
                  {form.retrieveStrategy === 'member' && (
                    <div>
                      <label
                        htmlFor="field-mapper-membershipAttr"
                        className={labelClass}
                      >
                        {t('mappers.form.membershipAttribute')}
                      </label>
                      <input
                        {...feedback.field('ldapAttribute')}
                        id="field-mapper-membershipAttr"
                        value={form.ldapAttribute}
                        onChange={(e) => set('ldapAttribute', e.target.value)}
                        placeholder={t(
                          'mappers.form.membershipAttributePlaceholder',
                        )}
                        dir="ltr"
                        className={inputClass}
                      />
                      {feedback.message('ldapAttribute')}
                    </div>
                  )}
                </div>
                {form.retrieveStrategy === 'member' && (
                  <div>
                    <label
                      htmlFor="field-mapper-membershipAttrType"
                      className={labelClass}
                    >
                      {t('mappers.form.membershipValues')}
                    </label>
                    <select
                      {...feedback.field('config.membershipAttrType')}
                      id="field-mapper-membershipAttrType"
                      value={form.membershipAttrType}
                      onChange={(e) =>
                        set('membershipAttrType', e.target.value)
                      }
                      className={inputClass}
                    >
                      <option value="DN">
                        {t('mappers.form.membershipValuesDn')}
                      </option>
                      <option value="UID">
                        {t('mappers.form.membershipValuesUid')}
                      </option>
                    </select>
                    {feedback.message('config.membershipAttrType')}
                  </div>
                )}
                {!(
                  form.retrieveStrategy === 'member' &&
                  form.membershipAttrType === 'UID'
                ) && (
                  <div className="flex items-start gap-2">
                    <input
                      {...feedback.field('config.nestedGroups')}
                      type="checkbox"
                      id="field-mapper-nestedGroups"
                      checked={form.nestedGroups === 'true'}
                      onChange={(e) =>
                        set('nestedGroups', e.target.checked ? 'true' : '')
                      }
                      className="mt-0.5 h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                    />
                    {feedback.message('config.nestedGroups')}
                    <label
                      htmlFor="field-mapper-nestedGroups"
                      className="text-sm text-muted"
                    >
                      {t('mappers.form.nestedGroups')}
                    </label>
                  </div>
                )}
              </>
            )}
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
              loadingLabel={editing ? t('detail.saving') : t('mappers.adding')}
            >
              {editing ? t('mappers.save') : t('common:actions.add')}
            </Button>
          </div>
        </form>
      )}

      <ActionConfirmDialog
        isOpen={toDelete !== null}
        title={t('mappers.deleteTitle')}
        message={t('mappers.deleteMessage', { name: toDelete?.name ?? '' })}
        onConfirm={() => deleteMutation.mutateAsync(toDelete!.id)}
        onClose={() => setToDelete(null)}
      />
    </section>
  );
}
