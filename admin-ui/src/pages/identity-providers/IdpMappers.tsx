import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createIdpMapper,
  deleteIdpMapper,
  getIdpMappers,
  type IdpMapperPayload,
} from '../../api/identityProviders';
import ConfirmDialog from '../../components/ConfirmDialog';
import type { IdentityProviderMapper } from '../../types';
import { getErrorMessage } from '../../utils/getErrorMessage';

const inputClass =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';
const labelClass = 'mb-1.5 block text-sm font-medium text-muted';

const TYPE_LABELS: Record<string, string> = {
  role: 'Role',
  group: 'Group',
  attribute: 'Attribute',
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
function describeIdpMapper(m: IdentityProviderMapper): string {
  const target =
    m.mapperType === 'role'
      ? m.targetClientId
        ? `client role ${m.targetClientId}/${m.target}`
        : `role ${m.target}`
      : m.mapperType === 'group'
        ? `group ${m.target}`
        : m.target;
  if (m.mapperType === 'attribute') {
    return m.claimValueRegex && m.claimValue
      ? `${m.claim ?? ''} (matching /${m.claimValue}/) → ${target}`
      : `${m.claim ?? ''} → ${target}`;
  }
  if (!m.claim) return `always → ${target}`;
  if (!m.claimValue) return `${m.claim} (any value) → ${target}`;
  if (m.claimValueRegex) return `${m.claim} matches /${m.claimValue}/ → ${target}`;
  return `${m.claim} = ${m.claimValue} → ${target}`;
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
      setError(getErrorMessage(err, 'Failed to add the mapper.')),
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
      setError(getErrorMessage(err, 'Failed to delete the mapper.'));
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

  const claimLabel = saml ? 'Attribute Name' : 'Claim';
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
            Mappers
          </h2>
          <p className="mt-1 text-xs text-subtle">
            Turn what the provider sends (
            {saml ? 'SAML attributes' : 'ID token and userinfo claims'}) into
            roles, group memberships and user attributes. FORCE mappers apply at
            every sign-in and take back what they gave when the{' '}
            {saml ? 'attribute' : 'claim'} no longer matches; IMPORT mappers
            apply at the first sign-in only.
          </p>
        </div>
        {canWrite && !adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="shrink-0 rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover"
          >
            Add Mapper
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
        <p className="text-sm text-danger-fg">Could not load the mappers.</p>
      ) : list.length === 0 ? (
        <p className="text-sm text-subtle">
          No mappers: sign-ins through this provider grant no roles or groups.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase text-subtle">
                <th className="py-2 font-medium">Name</th>
                <th className="py-2 font-medium">Type</th>
                <th className="py-2 font-medium">Sync</th>
                <th className="py-2 font-medium">Mapping</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {list.map((m) => (
                <tr key={m.id} className="border-t border-line">
                  <td className="py-2 text-fg">{m.name}</td>
                  <td className="py-2 text-muted">
                    {TYPE_LABELS[m.mapperType] ?? m.mapperType}
                  </td>
                  <td className="py-2 text-muted">{m.syncMode}</td>
                  <td className="py-2 font-mono text-xs break-all text-muted">
                    {describeIdpMapper(m)}
                  </td>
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
        </div>
      )}

      {adding && (
        <form
          onSubmit={handleSubmit}
          className="space-y-4 border-t border-line pt-4"
          aria-label="Add mapper"
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="field-idp-mapper-name" className={labelClass}>
                Mapper Name *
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
                Type
              </label>
              <select
                id="field-idp-mapper-type"
                value={form.mapperType}
                onChange={(e) => set('mapperType', e.target.value)}
                className={inputClass}
              >
                <option value="role">Role</option>
                <option value="group">Group</option>
                <option value="attribute">Attribute</option>
              </select>
            </div>
            <div>
              <label htmlFor="field-idp-mapper-sync" className={labelClass}>
                Sync Mode
              </label>
              <select
                id="field-idp-mapper-sync"
                value={form.syncMode}
                onChange={(e) => set('syncMode', e.target.value)}
                className={inputClass}
              >
                <option value="FORCE">FORCE (every sign-in)</option>
                <option value="IMPORT">IMPORT (first sign-in)</option>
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
                    : 'groups'
                }
                className={inputClass}
              />
              {form.mapperType !== 'attribute' && (
                <p className="mt-1 text-xs text-subtle">
                  Empty: applies at every sign-in.
                </p>
              )}
            </div>
            {showValue && (
              <div>
                <label htmlFor="field-idp-mapper-value" className={labelClass}>
                  {form.claimValueRegex ? 'Pattern' : 'Value'}
                  {form.claimValueRegex ? ' *' : ''}
                </label>
                <input
                  id="field-idp-mapper-value"
                  required={form.claimValueRegex}
                  maxLength={form.claimValueRegex ? 256 : undefined}
                  value={form.claimValue}
                  onChange={(e) => set('claimValue', e.target.value)}
                  placeholder={form.claimValueRegex ? 'eng-.*' : 'engineering'}
                  className={inputClass}
                />
                <p className="mt-1 text-xs text-subtle">
                  {form.claimValueRegex
                    ? form.mapperType === 'attribute'
                      ? 'Copies the first value that matches the whole pattern.'
                      : 'Applies when a value matches the whole pattern.'
                    : 'Exact match, or one of a list. Empty: any value.'}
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
                Regular expression
              </label>
              <p
                id="field-idp-mapper-regex-help"
                className="text-xs text-subtle"
              >
                The value is a pattern matched against the whole claim value
                (for example <code>eng-.*</code> or{' '}
                <code>(sales|support)</code>). No backreferences or
                lookarounds; at most 256 characters.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="field-idp-mapper-target" className={labelClass}>
                {form.mapperType === 'role'
                  ? 'Role *'
                  : form.mapperType === 'group'
                    ? 'Group *'
                    : 'User Attribute *'}
              </label>
              <input
                id="field-idp-mapper-target"
                required
                value={form.target}
                onChange={(e) => set('target', e.target.value)}
                placeholder={
                  form.mapperType === 'attribute'
                    ? 'firstName, lastName or a custom attribute'
                    : form.mapperType === 'group'
                      ? 'Group name'
                      : 'Role name'
                }
                className={inputClass}
              />
            </div>
            {form.mapperType === 'role' && (
              <div>
                <label htmlFor="field-idp-mapper-client" className={labelClass}>
                  Client
                </label>
                <input
                  id="field-idp-mapper-client"
                  value={form.targetClientId}
                  onChange={(e) => set('targetClientId', e.target.value)}
                  placeholder="Empty: a realm role"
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
        message={`Delete mapper "${toDelete?.name ?? ''}"? What it already gave (roles, groups, attribute values) stays.`}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        onCancel={() => setToDelete(null)}
      />
    </section>
  );
}
