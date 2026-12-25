import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  SCIM_SCOPES,
  isScimScope,
  getScimStatus,
  getScimTokens,
  createScimToken,
  deleteScimToken,
  revokeScimToken,
  enableScimToken,
  disableScimToken,
  getScimAttributeMappings,
  createScimAttributeMapping,
  deleteScimAttributeMapping,
} from '../../api/scim';
import type { ScimScope, ScimToken } from '../../api/scim';
import { getRealmByName, updateRealm } from '../../api/realms';
import ConfirmDialog from '../../components/ConfirmDialog';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { usePermissions, useCanWriteRealm } from '../../hooks/usePermissions';
import { normalizeApiError } from '../../api/errors';
import { isAuthInterruption } from '../../api/client';
import { useNotify } from '../../hooks/useNotify';
import {
  Alert,
  Button,
  EmptyState,
  Input,
  Ltr,
  QueryState,
} from '../../components/ui';
import { useFormat, useT } from '../../i18n';

const initialTokenForm = {
  name: '',
  description: '',
  expiresAt: '',
  scopes: ['users:read'] as ScimScope[],
};
const DIRECTIONS = ['inbound', 'outbound', 'bidirectional'] as const;
type Direction = (typeof DIRECTIONS)[number];
const isDirection = (value: string): value is Direction =>
  (DIRECTIONS as readonly string[]).includes(value);

const tokenActions = {
  disable: disableScimToken,
  revoke: revokeScimToken,
  delete: deleteScimToken,
};

function TokenActions({ realm, token }: { realm: string; token: ScimToken }) {
  const { t } = useT('scim');
  const notify = useNotify();
  const client = useQueryClient();
  const [action, setAction] = useState<keyof typeof tokenActions | null>(null);
  function refresh() {
    void client.invalidateQueries({ queryKey: ['scim-tokens', realm] });
    void client.invalidateQueries({ queryKey: ['scim-status', realm] });
  }
  const enable = useActionMutation({
    success: ['scim', 'tokens.enabled'],
    mutationFn: () => enableScimToken(realm, token.id),
    onSuccess: refresh,
  });
  const change = useActionMutation({
    feedback: 'local',
    mutationFn: (operation: keyof typeof tokenActions) =>
      tokenActions[operation](realm, token.id),
    onSuccess: (_, operation) => {
      notify('success', ['scim', `tokens.${operation}Done`]);
      refresh();
    },
  });

  return (
    <>
      {!token.revoked && (
        <>
          {token.enabled ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setAction('disable')}
            >
              {t('tokens.disable')}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              loading={enable.isPending}
              onClick={() => enable.mutate()}
            >
              {t('tokens.enable')}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={enable.isPending}
            onClick={() => setAction('revoke')}
          >
            {t('tokens.revoke')}
          </Button>
        </>
      )}
      <Button
        size="sm"
        variant="danger"
        disabled={enable.isPending}
        onClick={() => setAction('delete')}
      >
        {t('common:actions.delete')}
      </Button>
      {action && (
        <ConfirmDialog
          open
          title={t(`tokens.${action}Title`)}
          message={
            <>
              <bdi>{token.name}</bdi> {t(`tokens.${action}Message`)}
            </>
          }
          confirmText={
            action === 'delete'
              ? t('common:actions.delete')
              : t(`tokens.${action}`)
          }
          onConfirm={() => change.mutateAsync(action)}
          onClose={() => setAction(null)}
        />
      )}
    </>
  );
}

function NewToken({ value, dismiss }: { value: string; dismiss: () => void }) {
  const { t } = useT('scim');
  const copy = useActionMutation({
    networkMode: 'always',
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => navigator.clipboard.writeText(value),
  });
  return (
    <div className="rounded-md bg-warning-soft border border-warning-soft p-4">
      <p role="status" className="mb-2 text-sm font-medium text-warning-fg">
        {t('tokens.created')}
      </p>
      <div className="flex items-center gap-3">
        <code
          dir="ltr"
          className="flex-1 rounded bg-warning-soft px-3 py-2 font-mono text-sm text-warning-fg break-all"
        >
          {value}
        </code>
        <Button
          size="sm"
          variant="secondary"
          loading={copy.isPending}
          onClick={() => copy.mutate()}
        >
          {t('common:actions.copy')}
        </Button>
      </div>
      {copy.isSuccess && <p role="status">{t('tokens.copied')}</p>}
      {copy.isError && <Alert>{t('tokens.copyFailed')}</Alert>}
      <Button size="sm" variant="ghost" onClick={dismiss}>
        {t('common:actions.dismiss')}
      </Button>
    </div>
  );
}

export default function ScimConfigPage() {
  const { name } = useParams<{ name: string }>();
  return <ScimSettings key={name} name={name!} />;
}

function ScimSettings({ name }: { name: string }) {
  const { canManageServer } = usePermissions();
  const { t, rich } = useT('scim');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const notify = useNotify();
  const queryClient = useQueryClient();

  const [scimEnabledToggle, setScimEnabledToggle] = useState(false);
  const [scimUserAutocreate, setScimUserAutocreate] = useState(true);
  const [scimGroupSyncEnabled, setScimGroupSyncEnabled] = useState(true);

  const [showCreateToken, setShowCreateToken] = useState(false);
  const [tokenForm, setTokenForm] = useState(initialTokenForm);
  const tokenRef = useRef<HTMLFormElement>(null);
  const mappingRef = useRef<HTMLFormElement>(null);
  const [mappingForm, setMappingForm] = useState({
    scimAttribute: '',
    idenplaneAttribute: '',
  });
  const [deleteMappingTarget, setDeleteMappingTarget] = useState<string | null>(
    null,
  );

  const realmQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['realm', name],
    queryFn: () => getRealmByName(name),
    enabled: !!name,
  });

  const { data: realm } = realmQuery;
  const [prevRealm, setPrevRealm] = useState<typeof realm | null>(null);
  if (realm && realm !== prevRealm) {
    setPrevRealm(realm);
    setScimEnabledToggle(realm.scimEnabled ?? false);
    setScimUserAutocreate(realm.scimUserAutocreate ?? true);
    setScimGroupSyncEnabled(realm.scimGroupSyncEnabled ?? true);
  }

  const [confirmDisable, setConfirmDisable] = useState(false);
  const updateRealmMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      updateRealm(name, {
        scimEnabled: scimEnabledToggle,
        scimUserAutocreate,
        scimGroupSyncEnabled,
      }),
    onSuccess: () => {
      notify('success', ['scim', 'saved']);
      queryClient.invalidateQueries({ queryKey: ['realm', name] });
      queryClient.invalidateQueries({ queryKey: ['scim-status', name] });
    },
  });
  const statusQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['scim-status', name],
    queryFn: () => getScimStatus(name),
    enabled: !!name,
  });
  const { data: status } = statusQuery;
  const settingsDisabled =
    !canManageServer ||
    !realm ||
    !status ||
    realmQuery.isError ||
    statusQuery.isError ||
    updateRealmMutation.isPending;

  const tokensQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['scim-tokens', name],
    queryFn: () => getScimTokens(name),
    enabled: !!name,
  });

  const mappingsQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['scim-mappings', name],
    queryFn: () => getScimAttributeMappings(name),
    enabled: !!name,
  });

  const tokens = tokensQuery.data ?? [];
  const mappings = mappingsQuery.data ?? [];
  const createTokenMutation = useActionMutation({
    gcTime: 0,
    feedback: 'local',
    mutationFn: () =>
      createScimToken(name, {
        name: tokenForm.name,
        description: tokenForm.description || undefined,
        expiresAt: tokenForm.expiresAt || undefined,
        scopes: tokenForm.scopes,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['scim-tokens', name] });
      queryClient.invalidateQueries({ queryKey: ['scim-status', name] });
      setTokenForm(initialTokenForm);
      setShowCreateToken(false);
    },
  });

  const createMappingMutation = useActionMutation({
    success: ['scim', 'mappings.added'],
    mutationFn: () =>
      createScimAttributeMapping(name, {
        ...mappingForm,
        resourceType: 'User',
        direction: 'inbound',
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['scim-mappings', name] });
      setMappingForm({ scimAttribute: '', idenplaneAttribute: '' });
    },
  });

  const deleteMappingMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (mappingId: string) =>
      deleteScimAttributeMapping(name, mappingId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['scim-mappings', name] });
      notify('success', ['scim', 'mappings.deleted']);
    },
  });

  function toggleScope(scope: ScimScope) {
    setTokenForm((prev) => ({
      ...prev,
      scopes: prev.scopes.includes(scope)
        ? prev.scopes.filter((s) => s !== scope)
        : [...prev.scopes, scope],
    }));
  }

  const tokenErrors = normalizeApiError(createTokenMutation.error).fieldErrors;
  const mappingErrors = normalizeApiError(
    createMappingMutation.error,
  ).fieldErrors;
  useEffect(() => {
    if (createTokenMutation.error)
      tokenRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [createTokenMutation.error]);
  useEffect(() => {
    if (createMappingMutation.error)
      mappingRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [createMappingMutation.error]);

  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-bold text-fg">{t('title')}</h1>

      {/* Status card */}
      <section className="rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="mb-4 text-lg font-semibold text-fg">
          {t('status.title')}
        </h2>

        <QueryState
          query={realmQuery}
          loading={t('status.loading')}
          failed={t('status.loadFailed')}
          notFound={t('common:errors.realmMissing')}
        >
          <QueryState
            query={statusQuery}
            loading={t('status.loading')}
            failed={t('status.loadFailed')}
          >
            {/* SCIM Provisioning toggle */}
            <div className="mb-6 rounded-md border border-line bg-sunken p-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-fg">
                    {t('status.provisioning')}
                  </p>
                  <p
                    id="provisioning-help"
                    className="mt-0.5 text-xs text-subtle"
                  >
                    {t('status.provisioningHint')}
                  </p>
                </div>
                <label className="relative inline-flex cursor-pointer items-center">
                  <input
                    type="checkbox"
                    aria-label={t('status.provisioning')}
                    aria-describedby="provisioning-help"
                    disabled={settingsDisabled}
                    className="peer sr-only"
                    checked={scimEnabledToggle}
                    onChange={(e) => {
                      updateRealmMutation.reset();
                      setScimEnabledToggle(e.target.checked);
                    }}
                  />
                  <div className="peer h-6 w-11 rounded-full bg-active after:absolute after:start-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:border after:border-line-strong after:bg-surface after:transition-all after:content-[''] peer-checked:bg-accent peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-accent peer-focus:ring-offset-2" />
                </label>
              </div>
              <div className="mt-3 flex items-center gap-3">
                <Button
                  onClick={() =>
                    realm?.scimEnabled && !scimEnabledToggle
                      ? setConfirmDisable(true)
                      : updateRealmMutation.mutate()
                  }
                  disabled={settingsDisabled}
                  loading={updateRealmMutation.isPending}
                  loadingLabel={t('saving')}
                >
                  {t('common:actions.save')}
                </Button>
                <ConfirmDialog
                  open={confirmDisable}
                  title={t('status.disableTitle')}
                  message={t('status.disableMessage')}
                  confirmDisabled={
                    !canManageServer ||
                    realmQuery.isError ||
                    statusQuery.isError
                  }
                  onConfirm={() => updateRealmMutation.mutateAsync()}
                  onClose={() => setConfirmDisable(false)}
                />
                {!confirmDisable &&
                  updateRealmMutation.isError &&
                  !isAuthInterruption(updateRealmMutation.error) && (
                    <Alert>
                      {getErrorMessage(
                        updateRealmMutation.error,
                        t('saveFailed'),
                      )}
                    </Alert>
                  )}
              </div>
            </div>

            {status && (
              <dl className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-3">
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('status.activeTokens')}
                  </dt>
                  <dd className="mt-1 text-sm font-medium text-fg">
                    {status.activeTokens}
                  </dd>
                </div>
                <div>
                  <dt
                    id="autocreate-label"
                    className="text-xs font-medium uppercase tracking-wider text-subtle"
                  >
                    {t('status.userAutocreate')}
                  </dt>
                  <dd className="mt-1 flex items-center gap-2">
                    <input
                      type="checkbox"
                      id="scimUserAutocreate"
                      aria-labelledby="autocreate-label"
                      aria-describedby="autocreate-help"
                      disabled={settingsDisabled}
                      checked={scimUserAutocreate}
                      onChange={(e) => {
                        updateRealmMutation.reset();
                        setScimUserAutocreate(e.target.checked);
                      }}
                      className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                    />
                    <label
                      htmlFor="scimUserAutocreate"
                      className="text-sm text-muted"
                    >
                      {scimUserAutocreate ? t('status.on') : t('status.off')}
                    </label>
                  </dd>
                  <dd id="autocreate-help" className="mt-1 text-xs text-subtle">
                    {t('status.userAutocreateHint')}
                  </dd>
                </div>
                <div>
                  <dt
                    id="group-sync-label"
                    className="text-xs font-medium uppercase tracking-wider text-subtle"
                  >
                    {t('status.groupSync')}
                  </dt>
                  <dd className="mt-1 flex items-center gap-2">
                    <input
                      type="checkbox"
                      id="scimGroupSyncEnabled"
                      aria-labelledby="group-sync-label"
                      aria-describedby="group-sync-help"
                      disabled={settingsDisabled}
                      checked={scimGroupSyncEnabled}
                      onChange={(e) => {
                        updateRealmMutation.reset();
                        setScimGroupSyncEnabled(e.target.checked);
                      }}
                      className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                    />
                    <label
                      htmlFor="scimGroupSyncEnabled"
                      className="text-sm text-muted"
                    >
                      {scimGroupSyncEnabled
                        ? t('common:status.enabled')
                        : t('common:status.disabled')}
                    </label>
                  </dd>
                  <dd id="group-sync-help" className="mt-1 text-xs text-subtle">
                    {t('status.groupSyncHint')}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('status.totalUsers')}
                  </dt>
                  <dd className="mt-1 text-sm font-medium text-fg">
                    {status.totalUsers}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('status.totalGroups')}
                  </dt>
                  <dd className="mt-1 text-sm font-medium text-fg">
                    {status.totalGroups}
                  </dd>
                </div>
              </dl>
            )}
          </QueryState>
        </QueryState>
      </section>

      {/* Tokens section */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg">{t('tokens.title')}</h2>
          {canWrite && (
            <button
              onClick={() => setShowCreateToken(true)}
              disabled={createTokenMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
            >
              {t('tokens.create')}
            </button>
          )}
        </div>

        {createTokenMutation.data && (
          <NewToken
            value={createTokenMutation.data.token}
            dismiss={createTokenMutation.reset}
          />
        )}
        {showCreateToken && (
          <form
            ref={tokenRef}
            onSubmit={(e) => {
              e.preventDefault();
              if (canWrite && tokenForm.scopes.length)
                createTokenMutation.mutate();
            }}
            className="rounded-lg border border-line bg-surface p-6 shadow-sm space-y-4"
          >
            <h3 className="text-base font-semibold text-fg">
              {t('tokens.new')}
            </h3>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Input
                  id="token-name"
                  label={t('tokens.name')}
                  error={tokenErrors.name?.join(' ')}
                  type="text"
                  required
                  value={tokenForm.name}
                  onChange={(e) =>
                    setTokenForm({ ...tokenForm, name: e.target.value })
                  }
                  placeholder={t('tokens.namePlaceholder')}
                />
              </div>
              <div>
                <Input
                  id="token-description"
                  label={t('tokens.description')}
                  error={tokenErrors.description?.join(' ')}
                  type="text"
                  value={tokenForm.description}
                  onChange={(e) =>
                    setTokenForm({ ...tokenForm, description: e.target.value })
                  }
                />
              </div>
            </div>
            <div>
              <Input
                id="token-expires"
                label={t('tokens.expiresAt')}
                error={tokenErrors.expiresAt?.join(' ')}
                type="date"
                value={tokenForm.expiresAt}
                onChange={(e) =>
                  setTokenForm({ ...tokenForm, expiresAt: e.target.value })
                }
              />
            </div>
            <fieldset aria-describedby="scopes-help">
              <legend className="text-sm font-medium text-muted">
                {t('tokens.scopes')}
              </legend>
              <p id="scopes-help" className="mb-2 text-xs text-subtle">
                {t('tokens.scopesHint')}
              </p>
              <div className="flex flex-wrap gap-4">
                {SCIM_SCOPES.map((scope) => (
                  <label
                    key={scope}
                    className="flex cursor-pointer items-center gap-2 text-sm text-muted"
                  >
                    <input
                      type="checkbox"
                      aria-invalid={!!tokenErrors.scopes}
                      aria-description={tokenErrors.scopes?.join(' ')}
                      checked={tokenForm.scopes.includes(scope)}
                      onChange={() => toggleScope(scope)}
                      className="rounded border-line-strong text-accent focus:ring-accent"
                    />
                    <Ltr>{scope}</Ltr>
                  </label>
                ))}
              </div>
            </fieldset>

            {createTokenMutation.isError &&
              !isAuthInterruption(createTokenMutation.error) && (
                <Alert>
                  {getErrorMessage(
                    createTokenMutation.error,
                    t('tokens.createFailed'),
                  )}
                </Alert>
              )}

            <div className="flex justify-end gap-3">
              <button
                type="button"
                disabled={createTokenMutation.isPending}
                onClick={() => {
                  setShowCreateToken(false);
                  if (createTokenMutation.isError) createTokenMutation.reset();
                }}
                className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
              >
                {t('common:actions.cancel')}
              </button>
              <Button
                type="submit"
                disabled={!canWrite || tokenForm.scopes.length === 0}
                loading={createTokenMutation.isPending}
                loadingLabel={t('tokens.creating')}
              >
                {t('common:actions.create')}
              </Button>
            </div>
          </form>
        )}

        <QueryState
          query={tokensQuery}
          loading={t('tokens.loading')}
          failed={t('tokens.loadFailed')}
          empty={
            tokens.length === 0 && <EmptyState title={t('tokens.empty')} />
          }
        >
          <p className="text-sm text-muted">{t('tokens.scopesNotice')}</p>
          <div className="overflow-x-auto rounded-lg border border-line bg-surface shadow-sm">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('tokens.table.name')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('tokens.scopes')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('tokens.table.enabled')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('tokens.table.expires')}
                  </th>
                  <th className="px-6 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('table.actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {tokens.map((token) => (
                  <tr key={token.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-fg">
                      {token.name}
                      {token.revoked && (
                        <span className="ms-2 inline-flex rounded-full bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger-fg">
                          {t('tokens.revoked')}
                        </span>
                      )}
                    </td>
                    <td className="max-w-xs break-words px-6 py-4 text-sm text-muted">
                      <Ltr>{token.scopes?.join(', ')}</Ltr>
                      {!token.scopes?.some(isScimScope) ? (
                        <p className="text-xs text-warning-fg">
                          {t('tokens.noAccess')}
                        </p>
                      ) : (
                        !token.scopes.every(isScimScope) && (
                          <p className="text-xs text-warning-fg">
                            {t('tokens.unknownScopes')}
                          </p>
                        )
                      )}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${token.enabled ? 'bg-success-soft text-success-fg' : 'bg-sunken text-muted'}`}
                      >
                        {token.enabled
                          ? t('common:status.enabled')
                          : t('common:status.disabled')}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {token.expiresAt
                        ? format.date(token.expiresAt)
                        : t('tokens.never')}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-end text-sm">
                      {canWrite && <TokenActions realm={name} token={token} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </QueryState>
      </section>

      {/* Attribute Mappings section */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-fg">{t('mappings.title')}</h2>
        <p className="text-sm text-muted break-words">
          {rich('mappings.intro', {
            title: <code>title</code>,
            phone: <code dir="ltr">phoneNumbers[type eq "mobile"].value</code>,
            extension: (
              <code dir="ltr">
                urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department
              </code>
            ),
            firstName: <code>firstName</code>,
            lastName: <code>lastName</code>,
            email: <code>email</code>,
            locale: <code>locale</code>,
            custom: <code dir="ltr">attributes.&lt;name&gt;</code>,
          })}
        </p>

        <form
          ref={mappingRef}
          onSubmit={(e) => {
            e.preventDefault();
            if (canWrite) createMappingMutation.mutate();
          }}
          className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface p-4 shadow-sm"
        >
          <div>
            <Input
              id="mapping-scim-attr"
              label={t('mappings.scimAttribute')}
              error={mappingErrors.scimAttribute?.join(' ')}
              type="text"
              required
              value={mappingForm.scimAttribute}
              onChange={(e) =>
                setMappingForm({
                  ...mappingForm,
                  scimAttribute: e.target.value,
                })
              }
              placeholder={t('mappings.scimAttributePlaceholder')}
              dir="ltr"
            />
          </div>
          <div>
            <Input
              id="mapping-user-attr"
              label={t('mappings.idenplaneAttribute')}
              error={mappingErrors.idenplaneAttribute?.join(' ')}
              type="text"
              required
              value={mappingForm.idenplaneAttribute}
              onChange={(e) =>
                setMappingForm({
                  ...mappingForm,
                  idenplaneAttribute: e.target.value,
                })
              }
              placeholder={t('mappings.idenplaneAttributePlaceholder')}
              dir="ltr"
            />
          </div>
          <Button
            type="submit"
            disabled={!canWrite}
            loading={createMappingMutation.isPending}
          >
            {t('common:actions.add')}
          </Button>
        </form>

        {createMappingMutation.isError &&
          !isAuthInterruption(createMappingMutation.error) && (
            <Alert>
              {getErrorMessage(
                createMappingMutation.error,
                t('mappings.addFailed'),
              )}
            </Alert>
          )}

        <QueryState
          query={mappingsQuery}
          loading={t('mappings.loading')}
          failed={t('mappings.loadFailed')}
          empty={
            mappings.length === 0 && <EmptyState title={t('mappings.empty')} />
          }
        >
          <div className="overflow-x-auto rounded-lg border border-line bg-surface shadow-sm">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('mappings.resourceType')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('mappings.scimAttribute')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('mappings.idenplaneAttribute')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('mappings.direction')}
                  </th>
                  <th className="px-6 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('table.actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {mappings.map((mapping) => (
                  <tr key={mapping.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                      <Ltr>{mapping.resourceType}</Ltr>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm font-medium text-fg">
                      <Ltr>{mapping.scimAttribute}</Ltr>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                      <Ltr>{mapping.idenplaneAttribute}</Ltr>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {isDirection(mapping.direction)
                        ? t(`mappings.value.${mapping.direction}`)
                        : mapping.direction}
                      {!mapping.enabled && <p>{t('common:status.disabled')}</p>}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-end">
                      {canWrite && (
                        <button
                          onClick={() => setDeleteMappingTarget(mapping.id)}
                          className="text-sm font-medium text-danger hover:text-danger-fg"
                        >
                          {t('common:actions.delete')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {deleteMappingTarget && (
            <ConfirmDialog
              open
              title={t('mappings.deleteTitle')}
              message={t('mappings.deleteMessage')}
              onConfirm={() =>
                deleteMappingMutation.mutateAsync(deleteMappingTarget)
              }
              confirmDisabled={!canWrite}
              onClose={() => setDeleteMappingTarget(null)}
            />
          )}
        </QueryState>
      </section>
    </div>
  );
}
