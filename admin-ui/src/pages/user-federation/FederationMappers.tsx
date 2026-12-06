import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  createFederationMapper,
  deleteFederationMapper,
  type FederationMapperPayload,
} from '../../api/userFederation';
import ConfirmDialog from '../../components/ConfirmDialog';
import type { UserFederationMapper } from '../../types';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useT, type Translator } from '../../i18n';
import { Ltr } from '../../components/ui';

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
  groupObjectClass: 'groupOfNames',
  groupNameLdapAttr: 'cn',
  retrieveStrategy: 'member',
  membershipAttrType: 'DN',
  /** 'true' or '': resolve nested group membership. */
  nestedGroups: '',
};

function describeMapper(m: UserFederationMapper, t: Translator<'user-federation'>['t']): string {
  if (m.mapperType === GROUP) {
    const c = m.config ?? {};
    const strategy = c['retrieveStrategy'] === 'memberOf' ? 'memberOf' : m.ldapAttribute || 'member';
    const dn = String(c['groupsDn'] ?? '');
    return c['nestedGroups'] === true
      ? t('mappers.groupMappingNested', { dn, strategy })
      : t('mappers.groupMapping', { dn, strategy });
  }
  return t('mappers.attributeMapping', { from: m.ldapAttribute, to: m.userAttribute });
}

/** The provider's LDAP mappers: listed, added and deleted. */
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
  const { t } = useT('user-federation');
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [toDelete, setToDelete] = useState<UserFederationMapper | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: ['user-federation', realmName, federationId],
    });

  const createMutation = useMutation({
    mutationFn: (payload: FederationMapperPayload) =>
      createFederationMapper(realmName, federationId, payload),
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
      deleteFederationMapper(realmName, federationId, mapperId),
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
    const payload: FederationMapperPayload =
      form.mapperType === GROUP
        ? {
            name: form.name,
            mapperType: GROUP,
            ldapAttribute:
              form.retrieveStrategy === 'memberOf'
                ? 'memberOf'
                : form.ldapAttribute || 'member',
            config: {
              groupsDn: form.groupsDn,
              groupObjectClass: form.groupObjectClass,
              groupNameLdapAttr: form.groupNameLdapAttr,
              retrieveStrategy: form.retrieveStrategy,
              membershipAttrType: form.membershipAttrType,
              nestedGroups:
                form.nestedGroups === 'true' &&
                !(form.retrieveStrategy === 'member' && form.membershipAttrType === 'UID'),
            },
          }
        : {
            name: form.name,
            mapperType: ATTRIBUTE,
            ldapAttribute: form.ldapAttribute,
            userAttribute: form.userAttribute,
          };
    createMutation.mutate(payload);
  }

  const set = (field: keyof typeof emptyForm, value: string) =>
    setForm((f) => ({ ...f, [field]: value }));

  return (
    <section className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm" aria-labelledby="mappers-heading">
      <div className="flex items-center justify-between">
        <div>
          <h2 id="mappers-heading" className="text-lg font-semibold text-fg">{t('mappers.title')}</h2>
          <p className="mt-1 text-xs text-subtle">
            {t('mappers.description')}
          </p>
        </div>
        {canWrite && !adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('mappers.add')}
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">{error}</div>
      )}

      {mappers.length === 0 ? (
        <p className="text-sm text-subtle">{t('mappers.empty')}</p>
      ) : (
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
                <td className="py-2 text-muted">{m.mapperType === GROUP ? t('mappers.type.groups') : t('mappers.type.attribute')}</td>
                <td className="py-2 text-xs text-muted">
                  <Ltr className="font-mono">{describeMapper(m, t)}</Ltr>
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
      )}

      {adding && (
        <form onSubmit={handleSubmit} className="space-y-4 border-t border-line pt-4" aria-label={t('mappers.addFormLabel')}>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-mapper-name" className={labelClass}>{t('mappers.form.name')}</label>
              <input id="field-mapper-name" required value={form.name} onChange={(e) => set('name', e.target.value)} className={inputClass} />
            </div>
            <div>
              <label htmlFor="field-mapper-type" className={labelClass}>{t('mappers.col.type')}</label>
              <select id="field-mapper-type" value={form.mapperType} onChange={(e) => set('mapperType', e.target.value)} className={inputClass}>
                <option value={ATTRIBUTE}>{t('mappers.type.attribute')}</option>
                <option value={GROUP}>{t('mappers.type.groups')}</option>
              </select>
            </div>
          </div>

          {form.mapperType === ATTRIBUTE ? (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="field-mapper-ldapAttribute" className={labelClass}>{t('mappers.form.ldapAttribute')}</label>
                <input id="field-mapper-ldapAttribute" required value={form.ldapAttribute} onChange={(e) => set('ldapAttribute', e.target.value)} placeholder={t('mappers.form.ldapAttributePlaceholder')} dir="ltr" className={inputClass} />
              </div>
              <div>
                <label htmlFor="field-mapper-userAttribute" className={labelClass}>{t('mappers.form.userAttribute')}</label>
                <input id="field-mapper-userAttribute" required value={form.userAttribute} onChange={(e) => set('userAttribute', e.target.value)} placeholder={t('mappers.form.userAttributePlaceholder')} dir="ltr" className={inputClass} />
              </div>
            </div>
          ) : (
            <>
              <div>
                <label htmlFor="field-mapper-groupsDn" className={labelClass}>{t('mappers.form.groupsDn')}</label>
                <input id="field-mapper-groupsDn" required value={form.groupsDn} onChange={(e) => set('groupsDn', e.target.value)} placeholder="ou=groups,dc=example,dc=org" dir="ltr" className={inputClass} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="field-mapper-groupObjectClass" className={labelClass}>{t('mappers.form.groupObjectClass')}</label>
                  <input id="field-mapper-groupObjectClass" value={form.groupObjectClass} onChange={(e) => set('groupObjectClass', e.target.value)} dir="ltr" className={inputClass} />
                </div>
                <div>
                  <label htmlFor="field-mapper-groupNameLdapAttr" className={labelClass}>{t('mappers.form.groupNameAttribute')}</label>
                  <input id="field-mapper-groupNameLdapAttr" value={form.groupNameLdapAttr} onChange={(e) => set('groupNameLdapAttr', e.target.value)} dir="ltr" className={inputClass} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="field-mapper-retrieveStrategy" className={labelClass}>{t('mappers.form.membershipsFrom')}</label>
                  <select id="field-mapper-retrieveStrategy" value={form.retrieveStrategy} onChange={(e) => set('retrieveStrategy', e.target.value)} className={inputClass}>
                    <option value="member">{t('mappers.form.membershipsFromMember')}</option>
                    <option value="memberOf">{t('mappers.form.membershipsFromMemberOf')}</option>
                  </select>
                </div>
                {form.retrieveStrategy === 'member' && (
                  <div>
                    <label htmlFor="field-mapper-membershipAttr" className={labelClass}>{t('mappers.form.membershipAttribute')}</label>
                    <input id="field-mapper-membershipAttr" value={form.ldapAttribute} onChange={(e) => set('ldapAttribute', e.target.value)} placeholder={t('mappers.form.membershipAttributePlaceholder')} dir="ltr" className={inputClass} />
                  </div>
                )}
              </div>
              {form.retrieveStrategy === 'member' && (
                <div>
                  <label htmlFor="field-mapper-membershipAttrType" className={labelClass}>{t('mappers.form.membershipValues')}</label>
                  <select id="field-mapper-membershipAttrType" value={form.membershipAttrType} onChange={(e) => set('membershipAttrType', e.target.value)} className={inputClass}>
                    <option value="DN">{t('mappers.form.membershipValuesDn')}</option>
                    <option value="UID">{t('mappers.form.membershipValuesUid')}</option>
                  </select>
                </div>
              )}
              {!(form.retrieveStrategy === 'member' && form.membershipAttrType === 'UID') && (
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    id="field-mapper-nestedGroups"
                    checked={form.nestedGroups === 'true'}
                    onChange={(e) => set('nestedGroups', e.target.checked ? 'true' : '')}
                    className="mt-0.5 h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                  />
                  <label htmlFor="field-mapper-nestedGroups" className="text-sm text-muted">
                    {t('mappers.form.nestedGroups')}
                  </label>
                </div>
              )}
            </>
          )}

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
              {createMutation.isPending ? t('mappers.adding') : t('common:actions.add')}
            </button>
          </div>
        </form>
      )}

      <ConfirmDialog
        isOpen={toDelete !== null}
        title={t('mappers.deleteTitle')}
        message={t('mappers.deleteMessage', { name: toDelete?.name ?? '' })}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        onCancel={() => setToDelete(null)}
      />
    </section>
  );
}
