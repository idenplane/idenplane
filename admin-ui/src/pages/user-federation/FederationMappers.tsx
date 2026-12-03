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

function describeMapper(m: UserFederationMapper): string {
  if (m.mapperType === GROUP) {
    const c = m.config ?? {};
    const strategy = c['retrieveStrategy'] === 'memberOf' ? 'memberOf' : m.ldapAttribute || 'member';
    return `${String(c['groupsDn'] ?? '')} (${strategy}${c['nestedGroups'] === true ? ', nested' : ''})`;
  }
  return `${m.ldapAttribute} → ${m.userAttribute}`;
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
      setError(getErrorMessage(err, 'Failed to add the mapper.')),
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
      setError(getErrorMessage(err, 'Failed to delete the mapper.'));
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
          <h2 id="mappers-heading" className="text-lg font-semibold text-fg">Mappers</h2>
          <p className="mt-1 text-xs text-subtle">
            What a sync and a first sign-in copy from LDAP: attributes to user fields or custom attributes, and LDAP groups to realm groups.
          </p>
        </div>
        {canWrite && !adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover"
          >
            Add Mapper
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">{error}</div>
      )}

      {mappers.length === 0 ? (
        <p className="text-sm text-subtle">No mappers: a sync imports usernames only.</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase text-subtle">
              <th className="py-2 font-medium">Name</th>
              <th className="py-2 font-medium">Type</th>
              <th className="py-2 font-medium">Mapping</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {mappers.map((m) => (
              <tr key={m.id} className="border-t border-line">
                <td className="py-2 text-fg">{m.name}</td>
                <td className="py-2 text-muted">{m.mapperType === GROUP ? 'Groups' : 'Attribute'}</td>
                <td className="py-2 font-mono text-xs text-muted">{describeMapper(m)}</td>
                <td className="py-2 text-right">
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => setToDelete(m)}
                      aria-label={`Delete mapper ${m.name}`}
                      className="text-xs font-medium text-danger-fg hover:underline"
                    >
                      Delete
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {adding && (
        <form onSubmit={handleSubmit} className="space-y-4 border-t border-line pt-4" aria-label="Add mapper">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-mapper-name" className={labelClass}>Mapper Name *</label>
              <input id="field-mapper-name" required value={form.name} onChange={(e) => set('name', e.target.value)} className={inputClass} />
            </div>
            <div>
              <label htmlFor="field-mapper-type" className={labelClass}>Type</label>
              <select id="field-mapper-type" value={form.mapperType} onChange={(e) => set('mapperType', e.target.value)} className={inputClass}>
                <option value={ATTRIBUTE}>Attribute</option>
                <option value={GROUP}>Groups</option>
              </select>
            </div>
          </div>

          {form.mapperType === ATTRIBUTE ? (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="field-mapper-ldapAttribute" className={labelClass}>LDAP Attribute *</label>
                <input id="field-mapper-ldapAttribute" required value={form.ldapAttribute} onChange={(e) => set('ldapAttribute', e.target.value)} placeholder="departmentNumber" className={inputClass} />
              </div>
              <div>
                <label htmlFor="field-mapper-userAttribute" className={labelClass}>User Attribute *</label>
                <input id="field-mapper-userAttribute" required value={form.userAttribute} onChange={(e) => set('userAttribute', e.target.value)} placeholder="email, firstName, lastName or a custom attribute" className={inputClass} />
              </div>
            </div>
          ) : (
            <>
              <div>
                <label htmlFor="field-mapper-groupsDn" className={labelClass}>Groups DN *</label>
                <input id="field-mapper-groupsDn" required value={form.groupsDn} onChange={(e) => set('groupsDn', e.target.value)} placeholder="ou=groups,dc=example,dc=org" className={inputClass} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="field-mapper-groupObjectClass" className={labelClass}>Group Object Class</label>
                  <input id="field-mapper-groupObjectClass" value={form.groupObjectClass} onChange={(e) => set('groupObjectClass', e.target.value)} className={inputClass} />
                </div>
                <div>
                  <label htmlFor="field-mapper-groupNameLdapAttr" className={labelClass}>Group Name Attribute</label>
                  <input id="field-mapper-groupNameLdapAttr" value={form.groupNameLdapAttr} onChange={(e) => set('groupNameLdapAttr', e.target.value)} className={inputClass} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="field-mapper-retrieveStrategy" className={labelClass}>Memberships From</label>
                  <select id="field-mapper-retrieveStrategy" value={form.retrieveStrategy} onChange={(e) => set('retrieveStrategy', e.target.value)} className={inputClass}>
                    <option value="member">The groups&apos; member attribute</option>
                    <option value="memberOf">The users&apos; memberOf attribute</option>
                  </select>
                </div>
                {form.retrieveStrategy === 'member' && (
                  <div>
                    <label htmlFor="field-mapper-membershipAttr" className={labelClass}>Membership Attribute</label>
                    <input id="field-mapper-membershipAttr" value={form.ldapAttribute} onChange={(e) => set('ldapAttribute', e.target.value)} placeholder="member" className={inputClass} />
                  </div>
                )}
              </div>
              {form.retrieveStrategy === 'member' && (
                <div>
                  <label htmlFor="field-mapper-membershipAttrType" className={labelClass}>Membership Values Are</label>
                  <select id="field-mapper-membershipAttrType" value={form.membershipAttrType} onChange={(e) => set('membershipAttrType', e.target.value)} className={inputClass}>
                    <option value="DN">User DNs (member, uniqueMember)</option>
                    <option value="UID">Usernames (memberUid)</option>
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
                    Nested groups: a member of a group inside another group is a member of both
                    (LDAP_MATCHING_RULE_IN_CHAIN on Active Directory, up to 20 levels elsewhere)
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
              Cancel
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {createMutation.isPending ? 'Adding...' : 'Add'}
            </button>
          </div>
        </form>
      )}

      <ConfirmDialog
        isOpen={toDelete !== null}
        title="Delete Mapper"
        message={`Delete mapper "${toDelete?.name ?? ''}"? The next sync no longer copies what it maps; values already copied stay.`}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        onCancel={() => setToDelete(null)}
      />
    </section>
  );
}
