import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { updateProxyApplication } from '../../api/proxyApplications';
import { splitLines } from '../../utils/redirectUris';
import type { ProxyApplication } from '../../types';
import AccessRuleFields from './AccessRuleFields';

interface Props {
  realmName: string;
  application: ProxyApplication;
  canWrite: boolean;
  onSaved: () => void;
  onError: (error: unknown) => void;
}

/** The detail page's editable view of who may use the application. */
export default function AccessRulesCard({
  realmName,
  application,
  canWrite,
  onSaved,
  onError,
}: Props) {
  const [roles, setRoles] = useState(application.allowedRoles.join('\n'));
  const [groups, setGroups] = useState(application.allowedGroups.join('\n'));

  const save = useMutation({
    mutationFn: () =>
      updateProxyApplication(realmName, application.slug, {
        allowedRoles: splitLines(roles),
        allowedGroups: splitLines(groups),
      }),
    onSuccess: onSaved,
    onError,
  });

  const open =
    application.allowedRoles.length === 0 &&
    application.allowedGroups.length === 0;

  return (
    <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
      <h2 className="mb-1 text-lg font-semibold text-fg">Access</h2>
      <p className="mb-4 text-sm text-subtle">
        {open
          ? 'Any signed-in user of the realm may use this application.'
          : 'Only users with one of these roles or in one of these groups may use this application. Everyone else is refused with 403.'}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        className="space-y-4"
      >
        <AccessRuleFields
          roles={roles}
          groups={groups}
          onRolesChange={setRoles}
          onGroupsChange={setGroups}
          disabled={!canWrite}
          field="mt-1 block w-full rounded-md border border-line bg-surface px-3 py-2 text-sm text-fg shadow-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50"
          label="block text-sm font-medium text-fg"
          hint="mt-1 text-xs text-subtle"
        />
        {canWrite && (
          <button
            type="submit"
            disabled={save.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {save.isPending ? 'Saving...' : 'Save access rules'}
          </button>
        )}
      </form>
    </div>
  );
}
