import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRealmByName, updateRealm } from '../../api/realms';
import { CanWrite } from '../../components/PermissionGate';

/**
 * The realm's organization admin portal switch: with it on, the owners and
 * admins of an organization manage it themselves from the account console
 * (members, invitations, domains, SSO connection, MFA requirement).
 */
export default function OrganizationPortalSetting({ realmName }: { realmName: string }) {
  const queryClient = useQueryClient();
  const { data: realm } = useQuery({
    queryKey: ['realm', realmName],
    queryFn: () => getRealmByName(realmName),
    enabled: !!realmName,
  });
  const enabled = realm?.orgAdminPortalEnabled ?? false;

  const mutation = useMutation({
    mutationFn: (on: boolean) => updateRealm(realmName, { orgAdminPortalEnabled: on }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['realm', realmName] });
      queryClient.invalidateQueries({ queryKey: ['realms'] });
    },
  });

  if (!realm) return null;

  return (
    <div className="rounded-lg border border-line bg-surface p-4 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-fg">Organization admin portal</h2>
          <p className="mt-1 text-sm text-subtle">
            Owners and admins of an organization manage it themselves in the account console at{' '}
            <code className="text-xs">/realms/{realmName}/account/organizations</code>: members and roles, invitations,
            verified domains, the organization&apos;s own SSO connection and its MFA requirement. Every change is recorded
            in the admin events with the acting user.
          </p>
          <p className="mt-2 text-sm">
            Status:{' '}
            <span
              className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                enabled ? 'bg-success-soft text-success-fg' : 'bg-sunken text-subtle'
              }`}
            >
              {enabled ? 'On' : 'Off'}
            </span>
          </p>
          {mutation.isError && (
            <p role="alert" className="mt-2 text-sm text-danger-fg">
              Failed to update: {mutation.error.message}
            </p>
          )}
        </div>
        <CanWrite realm={realmName}>
          <button
            type="button"
            onClick={() => mutation.mutate(!enabled)}
            disabled={mutation.isPending}
            className="whitespace-nowrap rounded-md border border-line px-3 py-1.5 text-sm font-medium text-fg hover:bg-hover disabled:opacity-50"
          >
            {enabled ? 'Turn off portal' : 'Turn on portal'}
          </button>
        </CanWrite>
      </div>
    </div>
  );
}
