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
import { useT, useFormat } from '../../i18n';
import { Ltr } from '../../components/ui';

export default function FederationDetailPage() {
  const { t, rich } = useT('user-federation');
  const format = useFormat();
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
        searchFilter: form.searchFilter || null,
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
          ? t('detail.connected')
          : t('detail.connectionFailed', { error: data.error ?? t('detail.unknownError') }),
      });
    },
    onError: (error: unknown) => {
      setActionStatus({
        type: 'error',
        message: getErrorMessage(error, t('detail.testFailed')),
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
        message: getErrorMessage(error, t('detail.syncFailed')),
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
    return <div className="text-subtle">{t('detail.loading')}</div>;
  }

  if (!federation) {
    return <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">{t('detail.notFound')}</div>;
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{federation.name}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('detail.subtitle', { type: <Ltr>{federation.providerType.toUpperCase()}</Ltr> })}
          </p>
        </div>
        {canWrite && (
          <button
            onClick={() => setShowDelete(true)}
            className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
          >
            {t('common:actions.delete')}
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
            {testMutation.isPending ? t('detail.testing') : t('detail.testConnection')}
          </button>
          <button
            onClick={() => {
              setActionStatus(null);
              syncMutation.mutate('full');
            }}
            disabled={!canWrite || syncMutation.isPending || !federation.importEnabled}
            className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover disabled:opacity-50"
          >
            {syncMutation.isPending && syncMutation.variables === 'full' ? t('detail.syncing') : t('detail.syncAll')}
          </button>
          <button
            onClick={() => {
              setActionStatus(null);
              syncMutation.mutate('changed');
            }}
            disabled={!canWrite || syncMutation.isPending || !federation.importEnabled}
            className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover disabled:opacity-50"
          >
            {syncMutation.isPending && syncMutation.variables === 'changed' ? t('detail.syncing') : t('detail.syncChanged')}
          </button>
        </div>
        <div className="text-xs text-subtle" data-testid="last-sync">
          {federation.lastSyncAt ? (
            <>
              <span>{t('detail.lastSync', { date: format.dateTime(federation.lastSyncAt) })}</span>
              {federation.lastSyncOk != null && (
                <span
                  className={`ms-2 inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                    federation.lastSyncOk
                      ? 'bg-success-soft text-success-fg'
                      : 'bg-danger-soft text-danger-fg'
                  }`}
                >
                  {federation.lastSyncOk ? t('detail.syncSucceeded') : t('detail.syncFailedBadge')}
                </span>
              )}
              <p className="mt-1">
                {t('detail.lastSuccessfulSync', {
                  date: federation.lastSuccessfulSyncAt
                    ? format.dateTime(federation.lastSuccessfulSyncAt)
                    : t('list.never'),
                })}
              </p>
              {federation.lastSyncStatus && (
                <p className="mt-1 break-words">{federation.lastSyncStatus}</p>
              )}
            </>
          ) : (
            <span>{t('detail.neverSynced')}</span>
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
          <h2 className="text-lg font-semibold text-fg">{t('form.general')}</h2>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-federation-name" className="mb-1.5 block text-sm font-medium text-muted">{t('form.nameRequired')}</label>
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
              <label htmlFor="field-federation-priority" className="mb-1.5 block text-sm font-medium text-muted">{t('form.priority')}</label>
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
              {t('common:status.enabled')}
            </label>
          </div>
        </div>

        {/* Connection */}
        <div className="space-y-4 border-t border-line pt-4">
          <h2 className="text-lg font-semibold text-fg">{t('form.connection')}</h2>

          <div>
            <label htmlFor="field-federation-connectionUrl" className="mb-1.5 block text-sm font-medium text-muted">{t('form.connectionUrl')}</label>
            <input
              id="field-federation-connectionUrl"
              type="text"
              required
              value={form.connectionUrl}
              onChange={(e) => set('connectionUrl', e.target.value)}
              placeholder="ldap://localhost:389"
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-federation-bindDn" className="mb-1.5 block text-sm font-medium text-muted">{t('form.bindDn')}</label>
              <input
                id="field-federation-bindDn"
                type="text"
                required
                value={form.bindDn}
                onChange={(e) => set('bindDn', e.target.value)}
                placeholder="cn=admin,dc=example,dc=org"
                dir="ltr"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="field-federation-bindCredential" className="mb-1.5 block text-sm font-medium text-muted">{t('form.bindCredential')}</label>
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
                {t('form.startTls')}
              </label>
            </div>
            <div>
              <label htmlFor="field-federation-connectionTimeout" className="mb-1.5 block text-sm font-medium text-muted">{t('form.connectionTimeout')}</label>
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
          <h2 className="text-lg font-semibold text-fg">{t('form.userSearch')}</h2>

          <div>
            <label htmlFor="field-federation-usersDn" className="mb-1.5 block text-sm font-medium text-muted">{t('form.usersDn')}</label>
            <input
              id="field-federation-usersDn"
              type="text"
              required
              value={form.usersDn}
              onChange={(e) => set('usersDn', e.target.value)}
              placeholder="ou=users,dc=example,dc=org"
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-federation-userObjectClass" className="mb-1.5 block text-sm font-medium text-muted">{t('form.userObjectClass')}</label>
              <input
                id="field-federation-userObjectClass"
                type="text"
                value={form.userObjectClass}
                onChange={(e) => set('userObjectClass', e.target.value)}
                dir="ltr"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="field-federation-usernameLdapAttr" className="mb-1.5 block text-sm font-medium text-muted">{t('form.usernameLdapAttr')}</label>
              <input
                id="field-federation-usernameLdapAttr"
                type="text"
                value={form.usernameLdapAttr}
                onChange={(e) => set('usernameLdapAttr', e.target.value)}
                dir="ltr"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-federation-rdnLdapAttr" className="mb-1.5 block text-sm font-medium text-muted">{t('form.rdnLdapAttr')}</label>
              <input
                id="field-federation-rdnLdapAttr"
                type="text"
                value={form.rdnLdapAttr}
                onChange={(e) => set('rdnLdapAttr', e.target.value)}
                dir="ltr"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="field-federation-uuidLdapAttr" className="mb-1.5 block text-sm font-medium text-muted">{t('form.uuidLdapAttr')}</label>
              <input
                id="field-federation-uuidLdapAttr"
                type="text"
                value={form.uuidLdapAttr}
                onChange={(e) => set('uuidLdapAttr', e.target.value)}
                dir="ltr"
                list="federation-uuid-attributes"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <datalist id="federation-uuid-attributes">
            <option value="entryUUID">{t('form.uuidOpenLdap')}</option>
            <option value="objectGUID">{t('form.uuidActiveDirectory')}</option>
            <option value="nsuniqueid">{t('form.uuidRedHat')}</option>
          </datalist>
          <p className="-mt-2 text-xs text-subtle">
            {t('form.uuidHint')}
          </p>

          <div>
            <label htmlFor="field-federation-searchFilter" className="mb-1.5 block text-sm font-medium text-muted">{t('form.searchFilter')}</label>
            <input
              id="field-federation-searchFilter"
              type="text"
              value={form.searchFilter}
              onChange={(e) => set('searchFilter', e.target.value)}
              placeholder="(objectClass=inetOrgPerson)"
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
        </div>

        {/* Sync */}
        <div className="space-y-4 border-t border-line pt-4">
          <h2 className="text-lg font-semibold text-fg">{t('form.sync')}</h2>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-federation-syncMode" className="mb-1.5 block text-sm font-medium text-muted">{t('form.scheduledSync')}</label>
              <select
                id="field-federation-syncMode"
                value={form.syncMode}
                onChange={(e) => set('syncMode', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="on_demand">{t('form.syncMode.onDemand')}</option>
                <option value="full">{t('form.syncMode.full')}</option>
                <option value="changed">{t('form.syncMode.changed')}</option>
              </select>
            </div>
            <div>
              <label htmlFor="field-federation-syncPeriod" className="mb-1.5 block text-sm font-medium text-muted">{t('form.syncPeriod')}</label>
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
              <label htmlFor="field-federation-removeMissing" className="mb-1.5 block text-sm font-medium text-muted">{t('form.removeMissing')}</label>
              <select
                id="field-federation-removeMissing"
                value={form.removeMissing}
                onChange={(e) => set('removeMissing', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="disable">{t('form.removeMissing.disable')}</option>
                <option value="ignore">{t('form.removeMissing.ignore')}</option>
              </select>
            </div>
            <div>
              <label htmlFor="field-federation-pageSize" className="mb-1.5 block text-sm font-medium text-muted">{t('form.pageSize')}</label>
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
              <label htmlFor="field-federation-editMode" className="mb-1.5 block text-sm font-medium text-muted">{t('form.editMode')}</label>
              <select
                id="field-federation-editMode"
                value={form.editMode}
                onChange={(e) => set('editMode', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="READ_ONLY">{t('form.editMode.readOnly')}</option>
                <option value="WRITABLE">{t('form.editMode.writable')}</option>
              </select>
              <p className="mt-1 text-xs text-subtle">
                {form.editMode === 'WRITABLE'
                  ? t('form.editMode.writableHint')
                  : t('form.editMode.readOnlyHint')}
              </p>
              {form.editMode === 'WRITABLE' &&
                form.connectionUrl.startsWith('ldap://') &&
                !form.startTls && (
                  <p role="alert" className="mt-1 text-xs text-danger-fg">
                    {t('form.editMode.needsTls')}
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
                      {t('form.syncRegistrations')}
                    </label>
                  </div>
                  <p className="mt-1 text-xs text-subtle">
                    {t('form.syncRegistrationsHint')}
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
                {t('form.importEnabled')}
              </label>
            </div>
          </div>
        </div>

        {updateMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            {t('detail.updated')}
          </div>
        )}
        {updateMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {t('detail.updateFailed')}
          </div>
        )}

        {!canWrite && (
          <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <button
            type="submit"
            disabled={!canWrite || updateMutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {updateMutation.isPending ? t('detail.saving') : t('common:actions.saveChanges')}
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
        title={t('detail.deleteTitle')}
        message={t('detail.deleteMessage', { name: federation.name })}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDelete(false)}
      />
    </div>
  );
}
