import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getRealmRoles, getClientRoles } from '../../api/roles';
import { getGroups } from '../../api/groups';
import { getClients } from '../../api/clients';
import type { UserListFilters } from '../../api/users';
import { Button, Icons, Input, QueryState } from '../ui';
import { useT } from '../../i18n';

type UserSearchFiltersProps = {
  realmName: string;
  onApply: (filters: UserListFilters) => void;
};

const selectClass =
  'h-[38px] w-full rounded-lg border border-line-strong bg-surface px-3 text-[13.5px] text-fg focus:border-accent focus:outline-none';

/**
 * The users list's search: free text, and (under "Filters") custom
 * attributes, a role, a group and exact matching.
 */
export default function UserSearchFilters({
  realmName,
  onApply,
}: UserSearchFiltersProps) {
  const { t } = useT('users');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<UserListFilters>({});

  const roles = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['roles', realmName],
    queryFn: () => getRealmRoles(realmName),
    enabled: open && !form.roleClient,
  });
  const clients = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['clients', realmName],
    queryFn: () => getClients(realmName),
    enabled: open,
  });
  const clientRoles = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['clientRoles', realmName, form.roleClient],
    queryFn: () => getClientRoles(realmName, form.roleClient!),
    enabled: open && !!form.roleClient,
  });
  const groups = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['groups', realmName],
    queryFn: () => getGroups(realmName),
    enabled: open,
  });
  const roleOptions = form.roleClient ? clientRoles : roles;

  function submit(e: FormEvent) {
    e.preventDefault();
    onApply(form);
  }

  function clear() {
    setForm({});
    onApply({});
  }

  return (
    <form
      onSubmit={submit}
      className="mb-4 space-y-3"
      aria-label={t('filters.formLabel')}
    >
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Input
            aria-label={t('common:actions.search')}
            placeholder={t('filters.searchPlaceholder')}
            prefix={<Icons.Search className="h-4 w-4" />}
            value={form.search ?? ''}
            onChange={(e) => setForm({ ...form, search: e.target.value })}
          />
        </div>
        <Button
          type="button"
          variant="secondary"
          icon={Icons.Filter}
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
        >
          {t('filters.toggle')}
        </Button>
        <Button type="submit">{t('common:actions.search')}</Button>
        <Button type="button" variant="ghost" onClick={clear}>
          {t('filters.clear')}
        </Button>
      </div>

      {open && (
        <div className="grid grid-cols-1 gap-3 rounded-lg border border-line bg-surface p-4 md:grid-cols-2">
          <Input
            label={t('filters.attributes')}
            placeholder={t('filters.attributesPlaceholder')}
            hint={t('filters.attributesHint')}
            dir="ltr"
            value={form.q ?? ''}
            onChange={(e) => setForm({ ...form, q: e.target.value })}
          />
          <QueryState
            query={groups}
            loading={t('common:status.loading')}
            failed={t('groups.optionsFailed')}
            empty={
              !groups.data?.length && (
                <p className="text-sm text-muted">{t('filters.noGroups')}</p>
              )
            }
          >
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="user-filter-group"
                className="text-[12.5px] font-medium text-fg"
              >
                {t('filters.group')}
              </label>
              <select
                id="user-filter-group"
                className={selectClass}
                value={form.group ?? ''}
                onChange={(e) =>
                  setForm({ ...form, group: e.target.value || undefined })
                }
              >
                <option value="">{t('filters.anyGroup')}</option>
                {groups.data?.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
          </QueryState>
          <QueryState
            query={clients}
            loading={t('common:status.loading')}
            failed={t('clientRoles.clientsFailed')}
          >
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="user-filter-role-client"
                className="text-[12.5px] font-medium text-fg"
              >
                {t('filters.roleOf')}
              </label>
              <select
                id="user-filter-role-client"
                className={selectClass}
                value={form.roleClient ?? ''}
                onChange={(e) =>
                  setForm({
                    ...form,
                    roleClient: e.target.value || undefined,
                    role: undefined,
                  })
                }
              >
                <option value="">{t('filters.theRealm')}</option>
                {clients.data?.map((c) => (
                  <option key={c.id} value={c.clientId}>
                    {t('filters.clientOption', { clientId: c.clientId })}
                  </option>
                ))}
              </select>
            </div>
          </QueryState>
          <QueryState
            query={roleOptions}
            loading={t('common:status.loading')}
            failed={t('roles.optionsFailed')}
            empty={
              !roleOptions.data?.length && (
                <p className="text-sm text-muted">{t('filters.noRoles')}</p>
              )
            }
          >
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="user-filter-role"
                className="text-[12.5px] font-medium text-fg"
              >
                {t('filters.role')}
              </label>
              <select
                id="user-filter-role"
                className={selectClass}
                value={form.role ?? ''}
                onChange={(e) =>
                  setForm({ ...form, role: e.target.value || undefined })
                }
              >
                <option value="">{t('filters.anyRole')}</option>
                {roleOptions.data?.map((r) => (
                  <option key={r.id} value={r.name}>
                    {r.name}
                  </option>
                ))}
              </select>
              <span className="text-xs text-subtle">
                {t('filters.roleHint')}
              </span>
            </div>
          </QueryState>
          <label className="flex items-center gap-2 text-sm text-muted md:col-span-2">
            <input
              type="checkbox"
              checked={!!form.exact}
              onChange={(e) => setForm({ ...form, exact: e.target.checked })}
            />
            {t('filters.exact')}
          </label>
        </div>
      )}
    </form>
  );
}
