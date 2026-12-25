import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  deleteOrgSsoConnection,
  updateOrgSsoConnection,
  type OrgSsoConnection,
} from '../../api/organizations';
import ActionConfirmDialog from '../identity-providers/ActionConfirmDialog';
import { Button, Ltr } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useT } from '../../i18n';
import type { IdentityProvider } from '../../types';
import { useFormFeedback } from '../identity-providers/useFormFeedback';

interface Props {
  realmName: string;
  slug: string;
  connection: OrgSsoConnection;
  canWrite: boolean;
  providers: IdentityProvider[] | undefined;
}

export default function OrganizationConnectionRow({
  realmName,
  slug,
  connection,
  canWrite,
  providers,
}: Props) {
  const { t } = useT('organizations');
  const client = useQueryClient();
  const notify = useNotify();
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<'remove' | 'relink' | null>(null);
  const [name, setName] = useState('');
  const [alias, setAlias] = useState('');
  const [enabled, setEnabled] = useState(false);
  const refresh = () =>
    client.invalidateQueries({
      queryKey: ['org-sso-connections', realmName, slug],
    });
  const toggle = useActionMutation({
    success: ['organizations', 'sso.updated'],
    onError: markInlineFeedback,
    mutationFn: () =>
      updateOrgSsoConnection(realmName, slug, connection.id, {
        enabled: !connection.enabled,
      }),
    onSuccess: refresh,
  });
  const toggleFeedback = useFormFeedback(toggle.error);
  const remove = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteOrgSsoConnection(realmName, slug, connection.id),
    onSuccess: () => {
      notify('success', ['organizations', 'sso.removed']);
      if (connection.managedIdentityProvider)
        client.invalidateQueries({
          queryKey: ['identity-providers', realmName],
        });
      return refresh();
    },
  });
  const relinking = alias !== (connection.identityProviderAlias ?? '');
  const confirmRelink = connection.managedIdentityProvider && relinking;
  const canSave =
    !!name.trim() &&
    (!relinking || !alias || !!providers?.some((p) => p.alias === alias));
  const save = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      updateOrgSsoConnection(realmName, slug, connection.id, {
        name: name.trim(),
        enabled,
        ...(relinking ? { identityProviderAlias: alias || null } : {}),
      }),
    onSuccess: async () => {
      await refresh();
      setEditing(false);
      notify('success', ['organizations', 'sso.updated']);
    },
  });
  const feedback = useFormFeedback(confirm ? null : save.error);
  function edit() {
    toggle.reset();
    save.reset();
    setName(connection.name);
    setEnabled(connection.enabled);
    setAlias(connection.identityProviderAlias ?? '');
    setEditing(true);
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite || !canSave) return;
    if (confirmRelink) setConfirm('relink');
    else save.mutate();
  }

  return (
    <>
      <tr>
        <td className="px-3 py-2 text-sm text-fg">{connection.name}</td>
        <td className="px-3 py-2 text-sm text-subtle">
          {connection.identityProviderAlias ? (
            <Ltr>{connection.identityProviderAlias}</Ltr>
          ) : (
            t('sso.notLinked')
          )}
        </td>
        <td className="px-3 py-2 text-sm">
          <input
            type="checkbox"
            aria-label={t('sso.enableConnection', { name: connection.name })}
            checked={connection.enabled}
            disabled={
              !canWrite || editing || toggle.isPending || remove.isPending
            }
            aria-busy={toggle.isPending}
            onChange={() => toggle.mutate()}
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          {toggle.isPending && (
            <span role="status" className="ms-2 text-subtle">
              {t('sso.saving')}
            </span>
          )}
          {toggleFeedback.summary}
        </td>
        <td className="px-3 py-2 text-end">
          {canWrite && !editing && (
            <div className="flex justify-end gap-2">
              <Button
                size="xs"
                variant="secondary"
                disabled={toggle.isPending || remove.isPending}
                onClick={edit}
                aria-label={t('sso.edit', { name: connection.name })}
              >
                {t('common:actions.edit')}
              </Button>
              <Button
                size="xs"
                variant="danger"
                disabled={toggle.isPending}
                loading={remove.isPending}
                onClick={() => setConfirm('remove')}
              >
                {t('common:actions.remove')}
              </Button>
            </div>
          )}
          <ActionConfirmDialog
            isOpen={canWrite && confirm === 'remove'}
            title={t('sso.remove')}
            message={t(
              connection.managedIdentityProvider
                ? 'sso.removeManaged'
                : 'sso.removeMessage',
              { name: connection.name },
            )}
            onConfirm={() => remove.mutateAsync()}
            onClose={() => setConfirm(null)}
          />
        </td>
      </tr>
      {canWrite && editing && (
        <tr>
          <td colSpan={4} className="bg-sunken p-4">
            <form
              className="space-y-3 text-sm"
              aria-label={t('sso.edit', { name: connection.name })}
              onSubmit={submit}
            >
              <fieldset
                disabled={save.isPending}
                className="grid gap-3 sm:grid-cols-2"
              >
                <label>
                  {t('sso.name')}
                  <input
                    required
                    maxLength={128}
                    className="mt-1 block w-full rounded-md border border-line-strong bg-surface px-3 py-2"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    {...feedback.field('name')}
                  />
                  {feedback.message('name')}
                </label>
                <label>
                  {t('sso.columns.identityProvider')}
                  <select
                    disabled={!providers}
                    className="mt-1 block w-full rounded-md border border-line-strong bg-surface px-3 py-2"
                    value={alias}
                    onChange={(e) => setAlias(e.target.value)}
                    {...feedback.field('identityProviderAlias')}
                  >
                    <option value="">{t('sso.notLinked')}</option>
                    {alias && !providers?.some((p) => p.alias === alias) && (
                      <option value={alias} disabled>
                        {alias}
                      </option>
                    )}
                    {providers?.map((idp) => (
                      <option key={idp.alias} value={idp.alias}>
                        {idp.displayName
                          ? `${idp.displayName} (${idp.alias})`
                          : idp.alias}
                      </option>
                    ))}
                  </select>
                  {feedback.message('identityProviderAlias')}
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    {...feedback.field('enabled')}
                  />
                  {t('sso.columns.enabled')}
                  {feedback.message('enabled')}
                </label>
              </fieldset>
              {feedback.summary}
              <div className="flex justify-end gap-2">
                <Button
                  variant="secondary"
                  disabled={save.isPending}
                  onClick={() => setEditing(false)}
                >
                  {t('common:actions.cancel')}
                </Button>
                <Button
                  type="submit"
                  disabled={!canSave}
                  loading={save.isPending}
                >
                  {t('sso.saveConnection')}
                </Button>
              </div>
            </form>
            <ActionConfirmDialog
              isOpen={confirm === 'relink'}
              title={t('sso.saveConnection')}
              message={t('sso.relinkManaged')}
              onConfirm={() => save.mutateAsync()}
              onClose={() => setConfirm(null)}
            />
          </td>
        </tr>
      )}
    </>
  );
}
