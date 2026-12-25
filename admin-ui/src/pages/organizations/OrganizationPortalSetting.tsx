import { Button, QueryState } from '../../components/ui';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRealmByName, updateRealm } from '../../api/realms';
import { usePermissions } from '../../hooks/usePermissions';
import { useT } from '../../i18n';
import { useActionMutation } from '../../hooks/useActionMutation';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useFormFeedback } from '../identity-providers/useFormFeedback';

/**
 * The realm's organization admin portal switch: with it on, the owners and
 * admins of an organization manage it themselves from the account console
 * (members, invitations, domains, SSO connection, MFA requirement).
 */
export default function OrganizationPortalSetting({
  realmName,
}: {
  realmName: string;
}) {
  const { t, rich } = useT('organizations');
  const { canManageServer } = usePermissions();
  const queryClient = useQueryClient();
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['realm', realmName],
    queryFn: () => getRealmByName(realmName),
    enabled: !!realmName,
  });
  const realm = query.data;
  const enabled = realm?.orgAdminPortalEnabled ?? false;

  const mutation = useActionMutation({
    success: ['organizations', 'portal.updated'],
    onError: markInlineFeedback,
    mutationFn: (on: boolean) =>
      updateRealm(realmName, { orgAdminPortalEnabled: on }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['realms'] });
      return queryClient.invalidateQueries({ queryKey: ['realm', realmName] });
    },
  });
  const feedback = useFormFeedback(mutation.error);

  return (
    <QueryState
      query={query}
      loading={t('common:status.loading')}
      failed={t('portal.loadFailed')}
      notFound={t('portal.realmMissing')}
    >
      {realm && (
        <div className="rounded-lg border border-line bg-surface p-4 shadow-sm">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-fg">
                {t('portal.title')}
              </h2>
              <p className="mt-1 text-sm text-subtle">
                {rich('portal.description', {
                  path: (
                    <code className="text-xs">
                      /realms/{realmName}/account/organizations
                    </code>
                  ),
                })}
              </p>
              <p className="mt-2 text-sm">
                {rich('portal.status', {
                  state: (
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                        enabled
                          ? 'bg-success-soft text-success-fg'
                          : 'bg-sunken text-subtle'
                      }`}
                    >
                      {enabled ? t('portal.on') : t('portal.off')}
                    </span>
                  ),
                })}
              </p>
              {feedback.summary}
              {!canManageServer && (
                <p className="mt-2 text-xs text-subtle">
                  {t('portal.readOnly')}
                </p>
              )}
              <ReauthMinutes
                canManageServer={canManageServer}
                key={realm.orgAdminReauthMinutes ?? 0}
                realmName={realmName}
                minutes={realm.orgAdminReauthMinutes ?? 0}
              />
            </div>
            <Button
              variant="secondary"
              onClick={() => mutation.mutate(!enabled)}
              disabled={!canManageServer}
              loading={mutation.isPending}
            >
              {enabled ? t('portal.turnOff') : t('portal.turnOn')}
            </Button>
          </div>
        </div>
      )}
    </QueryState>
  );
}

/**
 * How recent a sign-in must be before an organization admin changes the
 * organization's SSO connection or MFA requirement (0 turns the check off).
 */
function ReauthMinutes({
  canManageServer,
  realmName,
  minutes,
}: {
  canManageServer: boolean;
  realmName: string;
  minutes: number;
}) {
  const { t } = useT('organizations');
  const queryClient = useQueryClient();
  const [value, setValue] = useState(String(minutes));
  const parsed = Number(value);
  const valid =
    value.trim() !== '' &&
    Number.isInteger(parsed) &&
    parsed >= 0 &&
    parsed <= 1440;

  const mutation = useActionMutation({
    success: ['organizations', 'portal.reauth.saved'],
    onError: markInlineFeedback,
    mutationFn: (n: number) =>
      updateRealm(realmName, { orgAdminReauthMinutes: n }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['realms'] });
      return queryClient.invalidateQueries({ queryKey: ['realm', realmName] });
    },
  });

  const feedback = useFormFeedback(mutation.error);
  return (
    <div className="mt-3">
      <label
        htmlFor="org-admin-reauth-minutes"
        className="block text-sm font-medium text-fg"
      >
        {t('portal.reauth.label')}
      </label>
      <p className="mt-1 text-xs text-subtle">{t('portal.reauth.hint')}</p>
      <div className="mt-1 flex items-center gap-2">
        <input
          id="org-admin-reauth-minutes"
          {...feedback.field('orgAdminReauthMinutes')}
          type="number"
          min={0}
          max={1440}
          disabled={!canManageServer || mutation.isPending}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="w-28 rounded-md border border-line bg-surface px-2 py-1 text-sm text-fg"
        />
        <Button
          variant="secondary"
          onClick={() => mutation.mutate(parsed)}
          loading={mutation.isPending}
          disabled={!canManageServer || !valid || parsed === minutes}
        >
          {t('common:actions.save')}
        </Button>
      </div>
      {feedback.message('orgAdminReauthMinutes')}
      {!valid && (
        <p role="alert" className="mt-1 text-xs text-danger-fg">
          {t('portal.reauth.invalid')}
        </p>
      )}
      {feedback.summary}
    </div>
  );
}
