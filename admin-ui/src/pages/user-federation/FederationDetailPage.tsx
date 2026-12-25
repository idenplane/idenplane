import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getFederation,
  updateFederation,
  deleteFederation,
  testConnection,
  syncFederation,
} from '../../api/userFederation';
import ActionConfirmDialog from '../identity-providers/ActionConfirmDialog';
import FederationMappers from './FederationMappers';
import { useActionMutation } from '../../hooks/useActionMutation';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useFormFeedback } from '../identity-providers/useFormFeedback';
import PasswordInput from '../../components/PasswordInput';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT, useFormat } from '../../i18n';
import { useNotify } from '../../hooks/useNotify';
import type { UserFederation } from '../../types';
import { Alert, Button, Ltr, QueryState } from '../../components/ui';

export default function FederationDetailPage() {
  const { t } = useT('user-federation');
  const { name, id } = useParams<{ name: string; id: string }>();
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['user-federation', name, id],
    queryFn: () => getFederation(name!, id!),
    enabled: !!name && !!id,
  });
  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('detail.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {name && id && query.data && (
        <FederationDetails
          key={`${name}/${id}`}
          name={name}
          id={id}
          federation={query.data}
        />
      )}
    </QueryState>
  );
}

function FederationDetails({
  name,
  id,
  federation,
}: {
  name: string;
  id: string;
  federation: UserFederation;
}) {
  const notify = useNotify();
  const { t, rich } = useT('user-federation');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showDelete, setShowDelete] = useState(false);
  const [syncMode, setSyncMode] = useState<'full' | 'changed' | null>(null);

  const initialForm = {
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
  };
  const [draft, setDraft] = useState<typeof initialForm>();
  const form = draft ?? initialForm;

  const updateMutation = useActionMutation({
    success: ['user-federation', 'detail.updated'],
    onError: markInlineFeedback,
    gcTime: 0,
    mutationFn: () =>
      updateFederation(name, id, {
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
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['user-federation', name, id],
      });
      setDraft(undefined);

      queryClient.invalidateQueries({ queryKey: ['user-federations', name] });
    },
  });

  const feedback = useFormFeedback(
    updateMutation.error,
    t('detail.updateFailed'),
  );

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteFederation(name, id),
    onSuccess: () => {
      notify('success', ['user-federation', 'detail.deleted']);
      queryClient.invalidateQueries({ queryKey: ['user-federations', name] });
      navigate(`/console/realms/${name}/user-federation`);
    },
  });

  const testMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => testConnection(name, id),
  });
  const syncMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (mode: 'full' | 'changed') => syncFederation(name, id, mode),
    onSettled: () => {
      // Even a failed attempt updates the provider's sync history.
      queryClient.invalidateQueries({
        queryKey: ['user-federation', name, id],
      });
      queryClient.invalidateQueries({ queryKey: ['user-federations', name] });
    },
  });
  const testFeedback = useFormFeedback(
    testMutation.error,
    t('detail.testFailed'),
  );
  const busy =
    updateMutation.isPending ||
    testMutation.isPending ||
    syncMutation.isPending;
  const result = syncMutation.data;
  const showingLastResult =
    result && result.message === federation.lastSyncStatus;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    testMutation.reset();
    syncMutation.reset();
    if (canWrite) updateMutation.mutate();
  }

  const set = (field: string, value: string | boolean | number) =>
    setDraft({ ...form, [field]: value });

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{federation.name}</h1>
          <p className="mt-1 text-sm text-subtle">
            {rich('detail.subtitle', {
              type: <Ltr>{federation.providerType.toUpperCase()}</Ltr>,
            })}
          </p>
        </div>
        {canWrite && (
          <button
            disabled={busy}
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
          <Button
            variant="secondary"
            disabled={!canWrite || busy}
            loading={testMutation.isPending}
            loadingLabel={t('detail.testing')}
            onClick={() => {
              syncMutation.reset();
              testMutation.mutate();
            }}
          >
            {t('detail.testConnection')}
          </Button>
          {(['full', 'changed'] as const).map((mode) => (
            <Button
              key={mode}
              variant="secondary"
              disabled={!canWrite || busy || !federation.importEnabled}
              loading={
                syncMutation.isPending && syncMutation.variables === mode
              }
              loadingLabel={t('detail.syncing')}
              onClick={() => {
                syncMutation.reset();
                setSyncMode(mode);
              }}
            >
              {mode === 'full' ? t('detail.syncAll') : t('detail.syncChanged')}
            </Button>
          ))}
        </div>
        <div className="text-xs text-subtle" data-testid="last-sync">
          {federation.lastSyncAt ? (
            <>
              <span>
                {t('detail.lastSync', {
                  date: format.dateTime(federation.lastSyncAt),
                })}
              </span>
              {!showingLastResult && federation.lastSyncOk != null && (
                <span
                  className={`ms-2 inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                    federation.lastSyncOk
                      ? 'bg-success-soft text-success-fg'
                      : 'bg-danger-soft text-danger-fg'
                  }`}
                >
                  {federation.lastSyncOk
                    ? t('detail.syncSucceeded')
                    : t('detail.syncFailedBadge')}
                </span>
              )}
              <p className="mt-1">
                {t('detail.lastSuccessfulSync', {
                  date: federation.lastSuccessfulSyncAt
                    ? format.dateTime(federation.lastSuccessfulSyncAt)
                    : t('list.never'),
                })}
              </p>
              {!showingLastResult && federation.lastSyncStatus && (
                <p className="mt-1 break-words">{federation.lastSyncStatus}</p>
              )}
            </>
          ) : (
            <span>{t('detail.neverSynced')}</span>
          )}
        </div>
      </div>

      {testFeedback.summary}
      {testMutation.data &&
        (testMutation.data.success ? (
          <Alert variant="success" role="status">
            {t('detail.connected')}
          </Alert>
        ) : (
          <Alert>
            {t('detail.connectionFailed', {
              error: testMutation.data.error ?? t('detail.unknownError'),
            })}
          </Alert>
        ))}
      {result &&
        (result.failed > 0 ? (
          <Alert variant="warning" title={t('detail.syncPartial')}>
            {result.message}
          </Alert>
        ) : (
          <Alert variant="success" role="status">
            {result.message}
          </Alert>
        ))}

      <ActionConfirmDialog
        isOpen={syncMode !== null}
        title={
          syncMode === 'full' ? t('detail.syncAll') : t('detail.syncChanged')
        }
        message={t('detail.syncConfirm')}
        onConfirm={() => {
          testMutation.reset();
          return syncMutation.mutateAsync(syncMode!);
        }}
        onClose={() => setSyncMode(null)}
      />

      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <fieldset
          disabled={!canWrite || updateMutation.isPending}
          className="min-w-0 space-y-6"
        >
          {/* General */}
          <div className="space-y-4">
            <h2 className="text-lg font-semibold text-fg">
              {t('form.general')}
            </h2>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-federation-name"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.nameRequired')}
                </label>
                <input
                  {...feedback.field('name')}
                  id="field-federation-name"
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => set('name', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('name')}
              </div>
              <div>
                <label
                  htmlFor="field-federation-priority"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.priority')}
                </label>
                <input
                  {...feedback.field('priority')}
                  id="field-federation-priority"
                  type="number"
                  value={form.priority}
                  onChange={(e) =>
                    set('priority', parseInt(e.target.value, 10) || 0)
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('priority')}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                {...feedback.field('enabled')}
                type="checkbox"
                id="enabled"
                checked={form.enabled}
                onChange={(e) => set('enabled', e.target.checked)}
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              {feedback.message('enabled')}
              <label
                htmlFor="enabled"
                className="text-sm font-medium text-muted"
              >
                {t('common:status.enabled')}
              </label>
            </div>
          </div>

          {/* Connection */}
          <div className="space-y-4 border-t border-line pt-4">
            <h2 className="text-lg font-semibold text-fg">
              {t('form.connection')}
            </h2>

            <div>
              <label
                htmlFor="field-federation-connectionUrl"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.connectionUrl')}
              </label>
              <input
                {...feedback.field('connectionUrl')}
                id="field-federation-connectionUrl"
                type="text"
                required
                value={form.connectionUrl}
                onChange={(e) => set('connectionUrl', e.target.value)}
                placeholder="ldap://localhost:389"
                dir="ltr"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              {feedback.message('connectionUrl')}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-federation-bindDn"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.bindDn')}
                </label>
                <input
                  {...feedback.field('bindDn')}
                  id="field-federation-bindDn"
                  type="text"
                  required
                  value={form.bindDn}
                  onChange={(e) => set('bindDn', e.target.value)}
                  placeholder="cn=admin,dc=example,dc=org"
                  dir="ltr"
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('bindDn')}
              </div>
              <div>
                <label
                  htmlFor="field-federation-bindCredential"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.bindCredential')}
                </label>
                <PasswordInput
                  {...feedback.field('bindCredential')}
                  id="field-federation-bindCredential"
                  required
                  value={form.bindCredential}
                  onChange={(e) => set('bindCredential', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('bindCredential')}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="flex items-center gap-2">
                <input
                  {...feedback.field('startTls')}
                  type="checkbox"
                  id="startTls"
                  checked={form.startTls}
                  onChange={(e) => set('startTls', e.target.checked)}
                  className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                />
                {feedback.message('startTls')}
                <label
                  htmlFor="startTls"
                  className="text-sm font-medium text-muted"
                >
                  {t('form.startTls')}
                </label>
              </div>
              <div>
                <label
                  htmlFor="field-federation-connectionTimeout"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.connectionTimeout')}
                </label>
                <input
                  {...feedback.field('connectionTimeout')}
                  id="field-federation-connectionTimeout"
                  type="number"
                  value={form.connectionTimeout}
                  onChange={(e) =>
                    set('connectionTimeout', parseInt(e.target.value, 10) || 0)
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('connectionTimeout')}
              </div>
            </div>
          </div>

          {/* User Search */}
          <div className="space-y-4 border-t border-line pt-4">
            <h2 className="text-lg font-semibold text-fg">
              {t('form.userSearch')}
            </h2>

            <div>
              <label
                htmlFor="field-federation-usersDn"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.usersDn')}
              </label>
              <input
                {...feedback.field('usersDn')}
                id="field-federation-usersDn"
                type="text"
                required
                value={form.usersDn}
                onChange={(e) => set('usersDn', e.target.value)}
                placeholder="ou=users,dc=example,dc=org"
                dir="ltr"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              {feedback.message('usersDn')}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-federation-userObjectClass"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.userObjectClass')}
                </label>
                <input
                  {...feedback.field('userObjectClass')}
                  id="field-federation-userObjectClass"
                  type="text"
                  value={form.userObjectClass}
                  onChange={(e) => set('userObjectClass', e.target.value)}
                  dir="ltr"
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('userObjectClass')}
              </div>
              <div>
                <label
                  htmlFor="field-federation-usernameLdapAttr"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.usernameLdapAttr')}
                </label>
                <input
                  {...feedback.field('usernameLdapAttr')}
                  id="field-federation-usernameLdapAttr"
                  type="text"
                  value={form.usernameLdapAttr}
                  onChange={(e) => set('usernameLdapAttr', e.target.value)}
                  dir="ltr"
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('usernameLdapAttr')}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-federation-rdnLdapAttr"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.rdnLdapAttr')}
                </label>
                <input
                  {...feedback.field('rdnLdapAttr')}
                  id="field-federation-rdnLdapAttr"
                  type="text"
                  value={form.rdnLdapAttr}
                  onChange={(e) => set('rdnLdapAttr', e.target.value)}
                  dir="ltr"
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('rdnLdapAttr')}
              </div>
              <div>
                <label
                  htmlFor="field-federation-uuidLdapAttr"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.uuidLdapAttr')}
                </label>
                <input
                  {...feedback.field('uuidLdapAttr')}
                  id="field-federation-uuidLdapAttr"
                  type="text"
                  value={form.uuidLdapAttr}
                  onChange={(e) => set('uuidLdapAttr', e.target.value)}
                  dir="ltr"
                  list="federation-uuid-attributes"
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('uuidLdapAttr')}
              </div>
            </div>

            <datalist id="federation-uuid-attributes">
              <option value="entryUUID">{t('form.uuidOpenLdap')}</option>
              <option value="objectGUID">
                {t('form.uuidActiveDirectory')}
              </option>
              <option value="nsuniqueid">{t('form.uuidRedHat')}</option>
            </datalist>
            <p className="-mt-2 text-xs text-subtle">{t('form.uuidHint')}</p>

            <div>
              <label
                htmlFor="field-federation-searchFilter"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.searchFilter')}
              </label>
              <input
                {...feedback.field('searchFilter')}
                id="field-federation-searchFilter"
                type="text"
                value={form.searchFilter}
                onChange={(e) => set('searchFilter', e.target.value)}
                placeholder="(objectClass=inetOrgPerson)"
                dir="ltr"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              {feedback.message('searchFilter')}
            </div>
          </div>

          {/* Sync */}
          <div className="space-y-4 border-t border-line pt-4">
            <h2 className="text-lg font-semibold text-fg">{t('form.sync')}</h2>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-federation-syncMode"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.scheduledSync')}
                </label>
                <select
                  {...feedback.field('syncMode')}
                  id="field-federation-syncMode"
                  value={form.syncMode}
                  onChange={(e) => set('syncMode', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="on_demand">
                    {t('form.syncMode.onDemand')}
                  </option>
                  <option value="full">{t('form.syncMode.full')}</option>
                  <option value="changed">{t('form.syncMode.changed')}</option>
                </select>
                {feedback.message('syncMode')}
              </div>
              <div>
                <label
                  htmlFor="field-federation-syncPeriod"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.syncPeriod')}
                </label>
                <input
                  {...feedback.field('syncPeriod')}
                  id="field-federation-syncPeriod"
                  type="number"
                  min={60}
                  value={form.syncPeriod}
                  onChange={(e) =>
                    set('syncPeriod', parseInt(e.target.value, 10) || 0)
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('syncPeriod')}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-federation-removeMissing"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.removeMissing')}
                </label>
                <select
                  {...feedback.field('removeMissing')}
                  id="field-federation-removeMissing"
                  value={form.removeMissing}
                  onChange={(e) => set('removeMissing', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="disable">
                    {t('form.removeMissing.disable')}
                  </option>
                  <option value="ignore">
                    {t('form.removeMissing.ignore')}
                  </option>
                </select>
                {feedback.message('removeMissing')}
              </div>
              <div>
                <label
                  htmlFor="field-federation-pageSize"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.pageSize')}
                </label>
                <input
                  {...feedback.field('pageSize')}
                  id="field-federation-pageSize"
                  type="number"
                  min={1}
                  max={10000}
                  value={form.pageSize}
                  onChange={(e) =>
                    set('pageSize', parseInt(e.target.value, 10) || 0)
                  }
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('pageSize')}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-federation-editMode"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.editMode')}
                </label>
                <select
                  {...feedback.field('editMode')}
                  id="field-federation-editMode"
                  value={form.editMode}
                  onChange={(e) => set('editMode', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="READ_ONLY">
                    {t('form.editMode.readOnly')}
                  </option>
                  <option value="WRITABLE">
                    {t('form.editMode.writable')}
                  </option>
                </select>
                {feedback.message('editMode')}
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
                        {...feedback.field('syncRegistrations')}
                        type="checkbox"
                        id="field-federation-syncRegistrations"
                        checked={form.syncRegistrations}
                        onChange={(e) =>
                          set('syncRegistrations', e.target.checked)
                        }
                        className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                      />
                      {feedback.message('syncRegistrations')}
                      <label
                        htmlFor="field-federation-syncRegistrations"
                        className="text-sm font-medium text-muted"
                      >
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
                  {...feedback.field('importEnabled')}
                  type="checkbox"
                  id="importEnabled"
                  checked={form.importEnabled}
                  onChange={(e) => set('importEnabled', e.target.checked)}
                  className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                />
                {feedback.message('importEnabled')}
                <label
                  htmlFor="importEnabled"
                  className="text-sm font-medium text-muted"
                >
                  {t('form.importEnabled')}
                </label>
              </div>
            </div>
          </div>
        </fieldset>
        {feedback.summary}

        {!canWrite && (
          <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <Button
            type="submit"
            disabled={!canWrite || busy}
            loading={updateMutation.isPending}
            loadingLabel={t('detail.saving')}
          >
            {t('common:actions.saveChanges')}
          </Button>
        </div>
      </form>

      <FederationMappers
        realmName={name}
        federationId={id}
        mappers={federation.mappers ?? []}
        canWrite={canWrite}
      />

      <ActionConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteTitle')}
        message={t('detail.deleteMessage', { name: federation.name })}
        onConfirm={() => deleteMutation.mutateAsync()}
        onClose={() => setShowDelete(false)}
      />
    </div>
  );
}
