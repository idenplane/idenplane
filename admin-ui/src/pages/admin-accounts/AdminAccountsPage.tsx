import ConnectedApps from '../../components/ConnectedApps';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  listAdminAccounts,
  setAdminRealms,
  type AdminAccount,
} from '../../api/adminAccess';
import { getAllRealms } from '../../api/realms';
import {
  getAdminMfaPolicy,
  resetAdminMfa,
  setAdminMfaPolicy,
} from '../../api/adminMfa';
import { Alert, Badge, Button, Card, Ltr, Switch } from '../../components/ui';
import ConfirmDialog from '../../components/ConfirmDialog';
import { usePermissions } from '../../hooks/usePermissions';
import { useT, type Translator } from '../../i18n';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { withStepUp } from '../../utils/stepUp';

const MASTER = 'master';

function RealmEditor({
  account,
  realmNames,
  onDone,
}: {
  account: AdminAccount;
  realmNames: string[];
  onDone: () => void;
}) {
  const { t, rich } = useT('admin-accounts');
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set(account.realms));
  const save = useMutation({
    mutationFn: () => setAdminRealms(account.id, [...selected].sort()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-accounts'] });
      onDone();
    },
  });
  const toggle = (name: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  return (
    <div className="mt-3 rounded-lg border border-line bg-sunken p-3">
      <fieldset>
        <legend className="mb-2 text-xs font-medium text-muted">
          {rich('realmEditor.legend', { username: <Ltr>{account.username}</Ltr> })}
        </legend>
        {realmNames.length === 0 && (
          <p className="text-sm text-subtle">{t('realmEditor.noRealms')}</p>
        )}
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
          {realmNames.map((name) => (
            <label key={name} className="flex items-center gap-2 font-mono text-[12.5px] text-fg">
              <input
                type="checkbox"
                checked={selected.has(name)}
                onChange={() => toggle(name)}
              />
              <Ltr>{name}</Ltr>
            </label>
          ))}
        </div>
      </fieldset>
      {save.isError && (
        <Alert className="mt-3">{getErrorMessage(save.error, t('realmEditor.saveFailed'))}</Alert>
      )}
      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
          {save.isPending ? t('common:status.saving') : t('realmEditor.save')}
        </Button>
        <Button size="sm" variant="secondary" onClick={onDone} disabled={save.isPending}>
          {t('common:actions.cancel')}
        </Button>
      </div>
    </div>
  );
}

/** What an admin has as a console second factor, in a few words. */
function mfaSummary(mfa: AdminAccount['mfa'], t: Translator<'admin-accounts'>['t']): string {
  const parts: string[] = [];
  if (mfa.totp) parts.push(t('mfa.authenticatorApp'));
  if (mfa.passkeys > 0) parts.push(t('mfa.passkeys', { count: mfa.passkeys }));
  return parts.join(' · ');
}

/** The server-wide "every admin needs a second factor" switch. */
function MfaRequirement({ withoutFactor }: { withoutFactor: number }) {
  const { t } = useT('admin-accounts');
  const queryClient = useQueryClient();
  const policy = useQuery({ queryKey: ['admin-mfa-policy'], queryFn: getAdminMfaPolicy });
  const change = useMutation({
    mutationFn: (required: boolean) => withStepUp(() => setAdminMfaPolicy(required)),
    onSuccess: (data) => queryClient.setQueryData(['admin-mfa-policy'], data),
  });
  const fixed = policy.data?.source === 'environment';

  return (
    <Card padding="sm" data-testid="admin-mfa-requirement">
      <Switch
        checked={policy.data?.required ?? false}
        onChange={(required) => change.mutate(required)}
        disabled={!policy.data || fixed || change.isPending}
        label={t('mfaPolicy.label')}
        hint={fixed ? t('mfaPolicy.fixedHint') : t('mfaPolicy.hint')}
      />
      {policy.data?.required && withoutFactor > 0 && (
        <Alert variant="warning" className="mt-3">
          {t('mfaPolicy.withoutFactor', { count: withoutFactor })}
        </Alert>
      )}
      {change.isError && (
        <Alert className="mt-3">{getErrorMessage(change.error, t('mfaPolicy.changeFailed'))}</Alert>
      )}
    </Card>
  );
}

/**
 * Super-admin only: the master realm's admin accounts, their roles, their
 * second factors, and the realms each realm-admin manages. A realm-admin
 * with no realm manages none.
 */
export default function AdminAccountsPage() {
  const { t, rich } = useT('admin-accounts');
  const [editing, setEditing] = useState<string | null>(null);
  const [resetting, setResetting] = useState<AdminAccount | null>(null);
  const me = usePermissions();
  const queryClient = useQueryClient();
  const accounts = useQuery({ queryKey: ['admin-accounts'], queryFn: listAdminAccounts });
  const reset = useMutation({
    mutationFn: (account: AdminAccount) => withStepUp(() => resetAdminMfa(account.id)),
    onSuccess: () => {
      setResetting(null);
      void queryClient.invalidateQueries({ queryKey: ['admin-accounts'] });
    },
    onError: () => setResetting(null),
  });
  const realms = useQuery({ queryKey: ['realms'], queryFn: getAllRealms });
  const realmNames = (realms.data ?? [])
    .map((r) => r.name)
    .filter((n) => n !== MASTER)
    .sort();

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-fg">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted">
          {rich('subtitle', { b: (chunks) => <strong>{chunks}</strong> })}
        </p>
      </div>

      {accounts.isError && (
        <Alert>{getErrorMessage(accounts.error, t('loadFailed'))}</Alert>
      )}
      {accounts.isLoading && <p className="text-sm text-subtle">{t('common:status.loading')}</p>}

      <MfaRequirement
        withoutFactor={accounts.data?.filter((a) => a.enabled && !a.mfa.enrolled).length ?? 0}
      />
      {me.mcpRemoteEnabled && me.isSuperAdmin && <ConnectedApps all username={me.username} />}
      {reset.isError && (
        <Alert>{getErrorMessage(reset.error, t('reset.failed'))}</Alert>
      )}

      {accounts.data?.some((a) => a.roles.includes('realm-admin') && a.realms.length === 0) && (
        <Alert variant="warning" title={t('noRealms.title')}>
          {t('noRealms.body')}
        </Alert>
      )}

      <div className="space-y-3">
        {accounts.data?.map((account) => {
          const isRealmAdmin = account.roles.includes('realm-admin');
          return (
            <Card key={account.id} padding="sm" data-testid={`admin-account-${account.username}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Ltr className="font-medium text-fg">{account.username}</Ltr>
                    {!account.enabled && <Badge variant="danger" size="sm">{t('account.disabled')}</Badge>}
                    {account.roles.map((role) => (
                      <Badge key={role} variant={role === 'super-admin' ? 'accent' : 'neutral'} size="sm">
                        {role}
                      </Badge>
                    ))}
                  </div>
                  {account.email && (
                    <p className="mt-0.5 text-xs text-subtle">
                      <Ltr>{account.email}</Ltr>
                    </p>
                  )}
                  <p className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-muted">
                    {t('account.secondFactor')}{' '}
                    {account.mfa.enrolled ? (
                      <Badge variant="success" size="sm">{mfaSummary(account.mfa, t)}</Badge>
                    ) : (
                      <Badge variant="warning" size="sm">{t('account.notSetUp')}</Badge>
                    )}
                    {account.mfa.oldFormatRecoveryCodes && (
                      <span className="text-xs text-warning-fg">{t('account.oldRecoveryCodes')}</span>
                    )}
                  </p>
                  {isRealmAdmin && (
                    <p className="mt-1.5 text-sm text-muted">
                      {t('account.realms')}{' '}
                      {account.realms.length > 0 ? (
                        <Ltr className="font-mono text-[12.5px] text-fg">{account.realms.join(', ')}</Ltr>
                      ) : (
                        <span className="text-warning-fg">{t('account.noRealms')}</span>
                      )}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {isRealmAdmin && editing !== account.id && (
                    <Button size="sm" variant="secondary" onClick={() => setEditing(account.id)}>
                      {t('account.editRealms')}
                    </Button>
                  )}
                  {account.mfa.enrolled && account.username !== me.username && (
                    <Button size="sm" variant="danger" onClick={() => setResetting(account)}>
                      {t('reset.button')}
                    </Button>
                  )}
                </div>
              </div>
              {isRealmAdmin && editing === account.id && (
                <RealmEditor
                  account={account}
                  realmNames={realmNames}
                  onDone={() => setEditing(null)}
                />
              )}
            </Card>
          );
        })}
        {accounts.data?.length === 0 && (
          <p className="text-sm text-subtle">{t('empty')}</p>
        )}
      </div>

      <ConfirmDialog
        isOpen={resetting !== null}
        title={t('reset.title', { username: resetting?.username ?? '' })}
        message={t('reset.message')}
        confirmText={t('reset.button')}
        confirmDisabled={reset.isPending}
        onConfirm={() => resetting && reset.mutate(resetting)}
        onCancel={() => setResetting(null)}
      />
    </div>
  );
}
