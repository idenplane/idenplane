import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getServiceAccount,
  getServiceAccountMetrics,
  type ServiceAccount,
  deleteServiceAccount,
  getApiKeys,
  createApiKey,
  updateApiKey,
  revokeApiKey,
  rotateApiKey,
  type ApiKey,
} from '../../api/serviceAccounts';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import ServiceAccountForm from './ServiceAccountForm';
import ApiKeyResult from './ApiKeyResult';
import { Button, Card, EmptyState, Ltr, QueryState } from '../../components/ui';
import { useFormat, useT, type Translator } from '../../i18n';
import ApiKeyForm from './ApiKeyForm';
import {
  EMPTY_API_KEY_FORM,
  apiKeyFormFrom,
  createApiKeyBody,
  updateApiKeyBody,
  type ApiKeyFormValues,
} from './apiKeyFormValues';

/** "60/min · 1000/day · IP: 10.0.0.0/8, ::1", or "-". */
function restrictionsOf(
  key: ApiKey,
  t: Translator<'service-accounts'>['t'],
): string {
  const parts: string[] = [];
  if (key.rateLimitPerMinute != null)
    parts.push(t('keys.restrictions.perMinute', { n: key.rateLimitPerMinute }));
  if (key.maxRequestsPerDay != null)
    parts.push(t('keys.restrictions.perDay', { n: key.maxRequestsPerDay }));
  if (key.maxRequestsPerMonth != null)
    parts.push(t('keys.restrictions.perMonth', { n: key.maxRequestsPerMonth }));
  if (key.requireIpRestriction) {
    parts.push(
      t('keys.restrictions.ip', {
        ranges: key.allowedIpRanges.length
          ? key.allowedIpRanges.join(', ')
          : t('keys.restrictions.noneAllowed'),
      }),
    );
  }
  return parts.length ? parts.join(' · ') : '-';
}

function statusOf(key: ApiKey): 'Revoked' | 'Expired' | 'Active' {
  if (key.revoked) return 'Revoked';
  if (key.expiresAt && new Date(key.expiresAt).getTime() <= Date.now())
    return 'Expired';
  return 'Active';
}

const STATUS_KEY = {
  Revoked: 'keys.status.revoked',
  Expired: 'keys.status.expired',
  Active: 'keys.status.active',
} as const;

type KeyResult = { value: string; gracePeriodEndsAt?: string };

function KeyActions({
  apiKey,
  realm,
  accountId,
  refresh,
  onResult,
  onEdit,
  disabled,
}: {
  apiKey: ApiKey;
  realm: string;
  accountId: string;
  refresh: () => void;
  onResult: (result: KeyResult) => void;
  onEdit: () => void;
  disabled: boolean;
}) {
  const { t } = useT('service-accounts');
  const notify = useNotify();
  const [action, setAction] = useState<'revoke' | 'rotate'>();
  const revoke = useActionMutation({
    feedback: 'local',
    mutationFn: () => revokeApiKey(realm, accountId, apiKey.id),
    onSuccess: () => {
      refresh();
      notify('success', ['service-accounts', 'keys.revoked']);
    },
  });
  const rotate = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => rotateApiKey(realm, accountId, apiKey.id),
    onSuccess: ({ newKey, gracePeriodEndsAt }) => {
      onResult({ value: newKey.plainKey, gracePeriodEndsAt });
      refresh();
    },
  });
  const rotating = action === 'rotate';
  const label = t(rotating ? 'keys.rotate' : 'keys.revoke');
  return (
    <div className="flex items-center gap-2">
      <Button size="xs" variant="ghost" disabled={disabled} onClick={onEdit}>
        {t('common:actions.edit')}
      </Button>
      <Button
        size="xs"
        variant="danger"
        loading={revoke.isPending}
        disabled={disabled}
        onClick={() => setAction('revoke')}
      >
        {t('keys.revoke')}
      </Button>
      <Button
        size="xs"
        variant="secondary"
        loading={rotate.isPending}
        disabled={disabled}
        onClick={() => setAction('rotate')}
      >
        {t('keys.rotate')}
      </Button>
      {action && (
        <ConfirmDialog
          isOpen
          title={label}
          confirmText={label}
          message={t(rotating ? 'keys.confirmRotate' : 'keys.confirmRevoke', {
            key: apiKey.keyPrefix || apiKey.name || apiKey.id,
          })}
          onConfirm={() =>
            rotating ? rotate.mutateAsync() : revoke.mutateAsync()
          }
          onClose={() => {
            rotate.reset();
            setAction(undefined);
          }}
        />
      )}
    </div>
  );
}

export default function ServiceAccountDetailPage() {
  const { t } = useT('service-accounts');
  const { name, accountId: id } = useParams<{
    name: string;
    accountId: string;
  }>();
  const query = useQuery({
    queryKey: ['service-account', name, id],
    queryFn: () => getServiceAccount(name!, id!),
    enabled: !!name && !!id,
    meta: { feedback: 'local' },
  });
  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('detail.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {query.data && (
        <AccountDetails
          key={`${name}/${id}`}
          account={query.data}
          name={name!}
        />
      )}
    </QueryState>
  );
}

function AccountDetails({
  name,
  account,
}: {
  name: string;
  account: ServiceAccount;
}) {
  const id = account.id;
  const { t, rich } = useT('service-accounts');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const navigate = useNavigate();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const [showDelete, setShowDelete] = useState(false);
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [editingKey, setEditingKey] = useState<ApiKey | null>(null);
  const [newKey, setNewKey] = useState<KeyResult | null>(null);
  const keys = useQuery({
    queryKey: ['api-keys', name, id],
    queryFn: () => getApiKeys(name, id),
    meta: { feedback: 'local' },
  });
  const metrics = useQuery({
    queryKey: ['service-account-metrics', name, id],
    queryFn: () => getServiceAccountMetrics(name, id),
    meta: { feedback: 'local' },
  });
  const usage = metrics.data;
  const apiKeys = keys.data;
  const keyUsage = new Map(
    (metrics.isError ? [] : (usage?.keys ?? [])).map((key) => [key.id, key]),
  );
  function refresh() {
    queryClient.invalidateQueries({ queryKey: ['api-keys', name, id] });
    queryClient.invalidateQueries({
      queryKey: ['service-account-metrics', name, id],
    });
  }
  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteServiceAccount(name, id),
    onSuccess: () => {
      notify('success', ['service-accounts', 'detail.deleted']);
      queryClient.invalidateQueries({ queryKey: ['service-accounts', name] });
      navigate(`/console/realms/${name}/service-accounts`);
    },
  });
  const createKeyMutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: (values: ApiKeyFormValues) =>
      createApiKey(name, id, createApiKeyBody(values)),
    onSuccess: (result) => {
      refresh();
      setNewKey({ value: result.plainKey });
      setShowKeyForm(false);
    },
  });
  const editKeyMutation = useActionMutation({
    feedback: 'local',
    mutationFn: ({ key, values }: { key: ApiKey; values: ApiKeyFormValues }) =>
      updateApiKey(
        name,
        id,
        key.id,
        updateApiKeyBody(values, apiKeyFormFrom(key)),
      ),
    onSuccess: () => {
      refresh();
      setEditingKey(null);
      notify('success', ['service-accounts', 'keys.updated']);
    },
  });

  function openCreateForm() {
    setEditingKey(null);
    createKeyMutation.reset();
    setShowKeyForm(true);
  }

  function openEditForm(key: ApiKey) {
    setShowKeyForm(false);
    editKeyMutation.reset();
    setEditingKey(key);
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{account.name}</h1>
          {account.description && (
            <p className="mt-1 text-sm text-subtle">{account.description}</p>
          )}
        </div>
        {canWrite && (
          <Button
            variant="danger"
            loading={deleteMutation.isPending}
            onClick={() => setShowDelete(true)}
          >
            {t('common:actions.delete')}
          </Button>
        )}
      </div>

      <ServiceAccountForm realm={name} account={account} />
      <Card className="space-y-3">
        <h2 className="text-lg font-semibold text-fg">{t('usage.title')}</h2>
        <QueryState
          query={metrics}
          loading={t('usage.loading')}
          failed={t('usage.failed')}
          notFound={t('detail.notFound')}
        >
          {usage && (
            <dl className="grid gap-4 sm:grid-cols-2">
              <div>
                <dt className="text-sm text-muted">{t('usage.total')}</dt>
                <dd className="text-xl font-semibold text-fg">
                  {format.number(usage.totalRequests)}
                </dd>
              </div>
              <div>
                <dt className="text-sm text-muted">{t('usage.last')}</dt>
                <dd className="text-xl font-semibold text-fg">
                  {usage.lastUsedAt
                    ? format.dateTime(usage.lastUsedAt)
                    : t('keys.never')}
                </dd>
              </div>
            </dl>
          )}
        </QueryState>
      </Card>
      {newKey && (
        <ApiKeyResult
          {...newKey}
          onDismiss={() => {
            setNewKey(null);
            createKeyMutation.reset();
          }}
        />
      )}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg">{t('keys.title')}</h2>
          {!showKeyForm && !editingKey && !newKey && canWrite && (
            <button
              type="button"
              onClick={openCreateForm}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
            >
              {t('keys.generate')}
            </button>
          )}
        </div>
        <p className="text-sm text-muted">
          {rich('keys.description', {
            grantType: (
              <code className="font-mono text-xs">
                grant_type=urn:idenplane:params:oauth:grant-type:api-key
              </code>
            ),
            param: <code className="font-mono text-xs">api_key</code>,
          })}
        </p>

        {showKeyForm && (
          <ApiKeyForm
            title={t('keys.newTitle')}
            submitLabel={t('keys.submitGenerate')}
            pendingLabel={t('keys.generating')}
            initial={EMPTY_API_KEY_FORM}
            isPending={createKeyMutation.isPending}
            error={createKeyMutation.error}
            canWrite={canWrite}
            onSubmit={(values) => createKeyMutation.mutate(values)}
            onCancel={() => setShowKeyForm(false)}
          />
        )}

        {editingKey && (
          <ApiKeyForm
            key={editingKey.id}
            title={t('keys.editTitle', {
              name: editingKey.name ?? editingKey.keyPrefix ?? '',
            }).trim()}
            submitLabel={t('common:actions.save')}
            pendingLabel={t('detail.saving')}
            initial={apiKeyFormFrom(editingKey)}
            isPending={editKeyMutation.isPending}
            error={editKeyMutation.error}
            canWrite={canWrite}
            onSubmit={(values) =>
              editKeyMutation.mutate({ key: editingKey, values })
            }
            onCancel={() => setEditingKey(null)}
          />
        )}

        <QueryState
          query={keys}
          loading={t('keys.loading')}
          failed={t('keys.failed')}
          empty={
            apiKeys?.length === 0 && <EmptyState title={t('keys.empty')} />
          }
        >
          <div className="overflow-x-auto rounded-lg border border-line bg-surface shadow-sm">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('keys.columns.prefix')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('keys.columns.name')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('keys.columns.scopes')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('keys.columns.restrictions')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('keys.columns.expires')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('keys.columns.status')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('usage.requests')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('usage.last')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('keys.columns.actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {apiKeys?.map((key) => {
                  const status = statusOf(key);
                  const { requestCount, lastUsedAt } =
                    keyUsage.get(key.id) ?? key;
                  return (
                    <tr key={key.id} className="hover:bg-hover">
                      <td className="whitespace-nowrap px-6 py-4 font-mono text-sm text-muted">
                        <Ltr>{key.keyPrefix ?? '-'}</Ltr>
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-sm text-muted">
                        {key.name ?? '-'}
                      </td>
                      <td className="px-6 py-4 text-sm text-subtle">
                        {key.scopes.length > 0 ? (
                          <Ltr>{key.scopes.join(', ')}</Ltr>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className="px-6 py-4 text-sm text-subtle">
                        {restrictionsOf(key, t)}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                        {key.expiresAt
                          ? format.date(key.expiresAt)
                          : t('keys.never')}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-sm">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                            status === 'Revoked'
                              ? 'bg-danger-soft text-danger-fg'
                              : status === 'Active'
                                ? 'bg-success-soft text-success-fg'
                                : 'bg-sunken text-muted'
                          }`}
                        >
                          {t(STATUS_KEY[status])}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-sm">
                        {format.number(requestCount)}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-sm">
                        {lastUsedAt
                          ? format.dateTime(lastUsedAt)
                          : t('keys.never')}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-sm">
                        {!key.revoked && canWrite && (
                          <KeyActions
                            realm={name}
                            accountId={id}
                            apiKey={key}
                            onEdit={() => openEditForm(key)}
                            onResult={setNewKey}
                            refresh={refresh}
                            disabled={!!newKey || showKeyForm || !!editingKey}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </QueryState>
      </div>

      <ConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteDialog.title')}
        message={t('detail.deleteDialog.message', { name: account.name })}
        onConfirm={() => deleteMutation.mutateAsync()}
        onClose={() => setShowDelete(false)}
      />
    </div>
  );
}
