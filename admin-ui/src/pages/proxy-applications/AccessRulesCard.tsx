import { useState } from 'react';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormError } from '../clients/useFormError';
import { Alert, Button } from '../../components/ui';
import { updateProxyApplication } from '../../api/proxyApplications';
import { splitLines } from '../../utils/redirectUris';
import type { ProxyApplication, ProxyApplicationView } from '../../types';
import AccessRuleFields from './AccessRuleFields';
import { useT } from '../../i18n';

interface Props {
  realmName: string;
  application: ProxyApplication;
  canWrite: boolean;
  onSaved: (view: ProxyApplicationView) => void;
}

/** The detail page's editable view of who may use the application. */
export default function AccessRulesCard({
  realmName,
  application,
  canWrite,
  onSaved,
}: Props) {
  const { t } = useT('proxy-applications');
  const [roles, setRoles] = useState(application.allowedRoles.join('\n'));
  const [groups, setGroups] = useState(application.allowedGroups.join('\n'));

  const notify = useNotify();
  const save = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      updateProxyApplication(realmName, application.slug, {
        allowedRoles: splitLines(roles),
        allowedGroups: splitLines(groups),
      }),
    onSuccess: (view) => {
      notify('success', ['proxy-applications', 'detail.accessSaved']);
      onSaved(view);
    },
  });

  const { error, id, formId, field } = useFormError(
    save.error,
    t('detail.accessSaveFailed'),
  );
  const open =
    application.allowedRoles.length === 0 &&
    application.allowedGroups.length === 0;

  return (
    <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
      <h2 className="mb-1 text-lg font-semibold text-fg">
        {t('access.title')}
      </h2>
      <p className="mb-4 text-sm text-subtle">
        {open ? t('access.open') : t('access.restricted')}
      </p>
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          if (canWrite) save.mutate();
        }}
        className="space-y-4"
      >
        <AccessRuleFields
          roles={roles}
          groups={groups}
          onRolesChange={setRoles}
          onGroupsChange={setGroups}
          disabled={!canWrite || save.isPending}
          validation={field}
          fieldClass="mt-1 block w-full rounded-md border border-line bg-surface px-3 py-2 text-sm text-fg shadow-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50"
          labelClass="block text-sm font-medium text-fg"
          hintClass="mt-1 text-xs text-subtle"
        />
        {error && <Alert id={id}>{error.message}</Alert>}
        {canWrite && (
          <Button type="submit" loading={save.isPending}>
            {t('access.save')}
          </Button>
        )}
      </form>
    </div>
  );
}
