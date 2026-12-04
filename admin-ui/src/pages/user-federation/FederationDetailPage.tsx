import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getFederation,
  updateFederation,
  deleteFederation,
  testConnection,
  syncFederation,
} from '../../api/userFederation';
import ConfirmDialog from '../../components/ConfirmDialog';
import FederationMappers from './FederationMappers';
import { getErrorMessage } from '../../utils/getErrorMessage';
import PasswordInput from '../../components/PasswordInput';
import { useCanWriteRealm } from '../../hooks/usePermissions';

export default function FederationDetailPage() {
  const canWrite = useCanWriteRealm();
  const { name, id } = useParams<{ name: string; id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showDelete, setShowDelete] = useState(false);
  const [actionStatus, setActionStatus] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const { data: federation, isLoading } = useQuery({
    queryKey: ['user-federation', name, id],
    queryFn: () => getFederation(name!, id!),
    enabled: !!name && !!id,
  });

  const [form, setForm] = useState({
    name: '',
    enabled: true,
    priority: 0,
    connectionUrl: '',
    bindDn: '',
    bindCredential: '',
    startTls: false,
    connectionTimeout: 5000,
    usersDn: '',
    userObjectClass: 'inetOrgPerson',
    usernameLdapAttr: 'uid',
    rdnLdapAttr: 'uid',
    uuidLdapAttr: 'entryUUID',
    searchFilter: '',
    syncMode: 'on_demand',
    syncPeriod: 3600,
    importEnabled: true,
    removeMissing: 'disable',
    pageSize: 500,
    editMode: 'READ_ONLY',
    syncRegistrations: false,
  });

  // Seed the editable form from fetched data when the loaded federation changes.
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededFederation, setSeededFederation] = useState(federation);
  if (federation && federation !== seededFederation) {
    setSeededFederation(federation);
    setForm({
      name: federation.name,
      enabled: federation.enabled,
      priority: federation.priority,
      connectionUrl: federation.connectionUrl,
      bindDn: federation.bindDn,
      bindCredential: federation.bindCredential,
      startTls: federation.startTls,
      connectionTimeout: federation.connectionTimeout,
      usersDn: federation.usersDn,
      userObjectClass: federation.userObjectClass,
      usernameLdapAttr: federation.usernameLdapAttr,
      rdnLdapAttr: federation.rdnLdapAttr,
      uuidLdapAttr: federation.uuidLdapAttr,
      searchFilter: federation.searchFilter ?? '',
      syncMode: federation.syncMode,
      syncPeriod: federation.syncPeriod,
      importEnabled: federation.importEnabled,
      removeMissing: federation.removeMissing ?? 'ignore',
      pageSize: federation.pageSize ?? 500,
      editMode: federation.editMode ?? 'READ_ONLY',
      syncRegistrations: federation.syncRegistrations ?? false,
    });
  }

  const updateMutation = useMutation({
    mutationFn: () =>
      updateFederation(name!, id!, {
        name: form.name,
        enabled: form.enabled,
        priority: form.priority,
        connectionUrl: form.connectionUrl,
        bindDn: form.bindDn,
        bindCredential: form.bindCredential,
        startTls: form.startTls,
        connectionTimeout: form.connectionTimeout,
        usersDn: form.usersDn,
        userObjectClass: form.userObjectClass,
        usernameLdapAttr: form.usernameLdapAttr,
        rdnLdapAttr: form.rdnLdapAttr,
        uuidLdapAttr: form.uuidLdapAttr,
        searchFilter: form.searchFilter || undefined,
        syncMode: form.syncMode,
        syncPeriod: form.syncPeriod,
        importEnabled: form.importEnabled,
        removeMissing: form.removeMissing,
        pageSize: form.pageSize,
        editMode: form.editMode,
        syncRegistrations: form.syncRegistrations,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-federation', name, id] });
      queryClient.invalidateQueries({ queryKey: ['user-federations', name] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteFederation(name!, id!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-federations', name] });
      navigate(`/console/realms/${name}/user-federation`);
    },
  });

  const testMutation = useMutation({
    mutationFn: () => testConnection(name!, id!),
    onSuccess: (data) => {
      setActionStatus({
        type: data.success ? 'success' : 'error',
        message: data.success
          ? 'Connected and bound to the directory.'
          : `Connection failed: ${data.error ?? 'unknown error'}`,
      });
    },
    onError: (error: unknown) => {
      setActionStatus({
        type: 'error',
        message: getErrorMessage(error, 'Connection test failed.'),
      });
    },
  });

  const syncMutation = useMutation({
    mutationFn: (mode: 'full' | 'changed') => syncFederation(name!, id!, mode),
    onSuccess: (data) => {
      setActionStatus({ type: 'success', message: data.message });
      queryClient.invalidateQueries({ queryKey: ['user-federation', name, id] });
    },
    onError: (error: unknown) => {
      // A failed sync is recorded on the provider too: show it.
      setActionStatus({
        type: 'error',
        message: getErrorMessage(error, 'User sync failed.'),
      });
      queryClient.invalidateQueries({ queryKey: ['user-federation', name, id] });
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setActionStatus(null);
    updateMutation.mutate();
  }

  const set = (field: string, value: string | boolean | number) =>
    setForm((f) => ({ ...f, [field]: value }));

  if (isLoading) {
    return <div className="text-subtle">Loading federation provider...</div>;
  }

  if (!federation) {
    return <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">Federation provider not found.</div>;
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{federation.name}</h1>
          <p className="mt-1 text-sm text-subtle">
            {federation.providerType.toUpperCase()} Federation Provider
          </p>
        </div>
        {canWrite && (
          <button
            onClick={() => setShowDelete(true)}
            className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
          >
            Delete
          </button>
        )}
      </div>

      {/* Actions */}
      <div className="space-y-3 rounded-lg border border-line bg-surface p-4 shadow-sm">
        <div className="flex flex-wrap gap-3">
          <button
            onClick={() => {
              setActionStatus(null);
              testMutation.mutate();
            }}
            disabled={!canWrite || testMutation.isPending}
            className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover disabled:opacity-50"
          >
            {testMutation.isPending ? 'Testing...' : 'Test Connection'}
          </button>
          <button
            onClick={() => {
              setActionStatus(null);
              syncMutation.mutate('full');
            }}
            disabled={!canWrite || syncMutation.isPending || !federation.importEnabled}
            className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover disabled:opacity-50"
          >
            {syncMutation.isPending && syncMutation.variables === 'full' ? 'Syncing...' : 'Sync All Users'}
          </button>
          <button
            onClick={() => {
              setActionStatus(null);
              syncMutation.mutate('changed');
            }}
            disabled={!canWrite || syncMutation.isPending || !federation.importEnabled}
            className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover disabled:opacity-50"
          >
            {syncMutation.isPending && syncMutation.variables === 'changed' ? 'Syncing...' : 'Sync Changed Users'}
          </button>
        </div>
        <div className="text-xs text-subtle" data-testid="last-sync">
          {federation.lastSyncAt ? (
            <>
              <span>Last sync: {new Date(federation.lastSyncAt).toLocaleString()}</span>
              {federation.lastSyncOk != null && (
                <span
                  className={`ml-2 inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                    federation.lastSyncOk
                      ? 'bg-success-soft text-success-fg'
                      : 'bg-danger-soft text-danger-fg'
                  }`}
                >
                  {federation.lastSyncOk ? 'Succeeded' : 'Failed'}
                </span>
              )}
              {federation.lastSyncStatus && (
                <p className="mt-1 break-words">{federation.lastSyncStatus}</p>
              )}
            </>
          ) : (
            <span>Never synced.</span>
          )}
        </div>
      </div>

      {actionStatus && (
        <div
          className={`rounded-md p-3 text-sm ${
            actionStatus.type === 'success'
              ? 'bg-success-soft text-success-fg'
              : 'bg-danger-soft text-danger-fg'
          }`}
        >
          {actionStatus.message}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
        {/* General */}
        <div className="space-y-4">
          <h2 className="text-lg font-semibold text-fg">General</h2>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-federation-name" className="mb-1.5 block text-sm font-medium text-muted">Name *</label>
              <input
                id="field-federation-name"
                type="text"
                required
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="field-federation-priority" className="mb-1.5 block text-sm font-medium text-muted">Priority</label>
              <input
                id="field-federation-priority"
                type="number"
                value={form.priority}
                onChange={(e) => set('priority', parseInt(e.target.value, 10) || 0)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="enabled"
              checked={form.enabled}
              onChange={(e) => set('enabled', e.target.checked)}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label htmlFor="enabled" className="text-sm font-medium text-muted">
              Enabled
            </label>
          </div>
        </div>

        {/* Connection */}
        <div className="space-y-4 border-t border-line pt-4">
          <h2 className="text-lg font-semibold text-fg">Connection</h2>

          <div>
            <label htmlFor="field-federation-connectionUrl" className="mb-1.5 block text-sm font-medium text-muted">Connection URL *</label>
            <input
              id="field-federation-connectionUrl"
              type="text"
              required
              value={form.connectionUrl}
              onChange={(e) => set('connectionUrl', e.target.value)}
              placeholder="ldap://localhost:389"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-federation-bindDn" className="mb-1.5 block text-sm font-medium text-muted">Bind DN *</label>
              <input
                id="field-federation-bindDn"
                type="text"
                required
                value={form.bindDn}
                onChange={(e) => set('bindDn', e.target.value)}
                placeholder="cn=admin,dc=example,dc=org"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="field-federation-bindCredential" className="mb-1.5 block text-sm font-medium text-muted">Bind Credential *</label>
              <PasswordInput
                id="field-federation-bindCredential"
                required
                value={form.bindCredential}
                onChange={(e) => set('bindCredential', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="startTls"
                checked={form.startTls}
                onChange={(e) => set('startTls', e.target.checked)}
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label htmlFor="startTls" className="text-sm font-medium text-muted">
                Start TLS
              </label>
            </div>
            <div>
              <label htmlFor="field-federation-connectionTimeout" className="mb-1.5 block text-sm font-medium text-muted">Connection Timeout (ms)</label>
              <input
                id="field-federation-connectionTimeout"
                type="number"
                value={form.connectionTimeout}
                onChange={(e) => set('connectionTimeout', parseInt(e.target.value, 10) || 0)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* User Search */}
        <div className="space-y-4 border-t border-line pt-4">
          <h2 className="text-lg font-semibold text-fg">User Search</h2>

          <div>
            <label htmlFor="field-federation-usersDn" className="mb-1.5 block text-sm font-medium text-muted">Users DN *</label>
            <input
              id="field-federation-usersDn"
              type="text"
              required
              value={form.usersDn}
              onChange={(e) => set('usersDn', e.target.value)}
              placeholder="ou=users,dc=example,dc=org"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-federation-userObjectClass" className="mb-1.5 block text-sm font-medium text-muted">User Object Class</label>
              <input
                id="field-federation-userObjectClass"
                type="text"
                value={form.userObjectClass}
                onChange={(e) => set('userObjectClass', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="field-federation-usernameLdapAttr" className="mb-1.5 block text-sm font-medium text-muted">Username LDAP Attribute</label>
              <input
                id="field-federation-usernameLdapAttr"
                type="text"
                value={form.usernameLdapAttr}
                onChange={(e) => set('usernameLdapAttr', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-federation-rdnLdapAttr" className="mb-1.5 block text-sm font-medium text-muted">RDN LDAP Attribute</label>
              <input
                id="field-federation-rdnLdapAttr"
                type="text"
                value={form.rdnLdapAttr}
                onChange={(e) => set('rdnLdapAttr', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="field-federation-uuidLdapAttr" className="mb-1.5 block text-sm font-medium text-muted">UUID LDAP Attribute</label>
              <input
                id="field-federation-uuidLdapAttr"
                type="text"
                value={form.uuidLdapAttr}
                onChange={(e) => set('uuidLdapAttr', e.target.value)}
                list="federation-uuid-attributes"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <datalist id="federation-uuid-attributes">
            <option value="entryUUID">OpenLDAP and most servers</option>
            <option value="objectGUID">Active Directory</option>
            <option value="nsuniqueid">389 / Red Hat Directory Server</option>
          </datalist>
          <p className="-mt-2 text-xs text-subtle">
            The UUID attribute identifies each entry for good: a user renamed in LDAP keeps their account.
          </p>

          <div>
            <label htmlFor="field-federation-searchFilter" className="mb-1.5 block text-sm font-medium text-muted">Search Filter</label>
            <input
              id="field-federation-searchFilter"
              type="text"
              value={form.searchFilter}
              onChange={(e) => set('searchFilter', e.target.value)}
              placeholder="(objectClass=inetOrgPerson)"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
        </div>

        {/* Sync */}
        <div className="space-y-4 border-t border-line pt-4">
          <h2 className="text-lg font-semibold text-fg">Sync</h2>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-federation-syncMode" className="mb-1.5 block text-sm font-medium text-muted">Scheduled Sync</label>
              <select
                id="field-federation-syncMode"
                value={form.syncMode}
                onChange={(e) => set('syncMode', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="on_demand">Off (sync on demand)</option>
                <option value="full">Full sync</option>
                <option value="changed">Changed users only</option>
              </select>
            </div>
            <div>
              <label htmlFor="field-federation-syncPeriod" className="mb-1.5 block text-sm font-medium text-muted">Sync Period (seconds)</label>
              <input
                id="field-federation-syncPeriod"
                type="number"
                min={60}
                value={form.syncPeriod}
                onChange={(e) => set('syncPeriod', parseInt(e.target.value, 10) || 0)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-federation-removeMissing" className="mb-1.5 block text-sm font-medium text-muted">Users Removed from LDAP</label>
              <select
                id="field-federation-removeMissing"
                value={form.removeMissing}
                onChange={(e) => set('removeMissing', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="disable">Disable them (full sync)</option>
                <option value="ignore">Leave them as they are</option>
              </select>
            </div>
            <div>
              <label htmlFor="field-federation-pageSize" className="mb-1.5 block text-sm font-medium text-muted">Search Page Size</label>
              <input
                id="field-federation-pageSize"
                type="number"
                min={1}
                max={10000}
                value={form.pageSize}
                onChange={(e) => set('pageSize', parseInt(e.target.value, 10) || 0)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-federation-editMode" className="mb-1.5 block text-sm font-medium text-muted">Edit Mode</label>
              <select
                id="field-federation-editMode"
                value={form.editMode}
                onChange={(e) => set('editMode', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="READ_ONLY">Read only</option>
                <option value="WRITABLE">Writable</option>
              </select>
              <p className="mt-1 text-xs text-subtle">
                {form.editMode === 'WRITABLE'
                  ? 'Profile and password changes of linked users are written to LDAP first; if LDAP refuses, nothing changes. Needs ldaps:// or StartTLS.'
                  : 'Idenplane does not write profile or password changes back to LDAP.'}
              </p>
              {form.editMode === 'WRITABLE' &&
                form.connectionUrl.startsWith('ldap://') &&
                !form.startTls && (
                  <p role="alert" className="mt-1 text-xs text-danger-fg">
                    Writing to LDAP needs an encrypted connection: use ldaps:// or turn on StartTLS.
                  </p>
                )}
              {form.editMode === 'WRITABLE' && (
                <div className="mt-3">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      id="field-federation-syncRegistrations"
                      checked={form.syncRegistrations}
                      onChange={(e) => set('syncRegistrations', e.target.checked)}
                      className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                    />
                    <label htmlFor="field-federation-syncRegistrations" className="text-sm font-medium text-muted">
                      Sync Registrations
                    </label>
                  </div>
                  <p className="mt-1 text-xs text-subtle">
                    Users created in this realm get an LDAP entry under the Users DN first; deleting or renaming a linked user deletes or
                    renames their entry.
                  </p>
                </div>
              )}
            </div>
            <div className="flex items-end gap-2 pb-1">
              <input
                type="checkbox"
                id="importEnabled"
                checked={form.importEnabled}
                onChange={(e) => set('importEnabled', e.target.checked)}
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label htmlFor="importEnabled" className="text-sm font-medium text-muted">
                Import Enabled
              </label>
            </div>
          </div>
        </div>

        {updateMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            Federation provider updated successfully.
          </div>
        )}
        {updateMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            Failed to update federation provider.
          </div>
        )}

        {!canWrite && (
          <p className="text-xs text-subtle">Read-only: your admin role can't change this realm.</p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <button
            type="submit"
            disabled={!canWrite || updateMutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>

      <FederationMappers
        realmName={name!}
        federationId={id!}
        mappers={federation.mappers ?? []}
        canWrite={canWrite}
      />

      <ConfirmDialog
        isOpen={showDelete}
        title="Delete Federation Provider"
        message={`Are you sure you want to delete federation provider "${federation.name}"?`}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDelete(false)}
      />
    </div>
  );
}
