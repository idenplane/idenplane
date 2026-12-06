import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getServiceAccount,
  updateServiceAccount,
  deleteServiceAccount,
  getApiKeys,
  createApiKey,
  updateApiKey,
  revokeApiKey,
  rotateApiKey,
  type ApiKey,
  type ApiKeyCreateResult,
} from '../../api/serviceAccounts';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { Ltr } from '../../components/ui';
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

export default function ServiceAccountDetailPage() {
  const { t, rich } = useT('service-accounts');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const { name, accountId: id } = useParams<{
    name: string;
    accountId: string;
  }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showDelete, setShowDelete] = useState(false);
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [editingKey, setEditingKey] = useState<ApiKey | null>(null);
  const [newKey, setNewKey] = useState<ApiKeyCreateResult | null>(null);
  const [copied, setCopied] = useState(false);

  const { data: account, isLoading } = useQuery({
    queryKey: ['service-account', name, id],
    queryFn: () => getServiceAccount(name!, id!),
    enabled: !!name && !!id,
  });

  const { data: apiKeys } = useQuery({
    queryKey: ['api-keys', name, id],
    queryFn: () => getApiKeys(name!, id!),
    enabled: !!name && !!id,
  });

  const [form, setForm] = useState({
    name: '',
    description: '',
    enabled: true,
  });

  const [seededAccount, setSeededAccount] = useState(account);
  if (account && account !== seededAccount) {
    setSeededAccount(account);
    setForm({
      name: account.name,
      description: account.description ?? '',
      enabled: account.enabled,
    });
  }

  const updateMutation = useMutation({
    mutationFn: () =>
      updateServiceAccount(name!, id!, {
        name: form.name,
        description: form.description || undefined,
        enabled: form.enabled,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['service-account', name, id],
      });
      queryClient.invalidateQueries({ queryKey: ['service-accounts', name] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteServiceAccount(name!, id!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['service-accounts', name] });
      navigate(`/console/realms/${name}/service-accounts`);
    },
  });

  const createKeyMutation = useMutation({
    mutationFn: (values: ApiKeyFormValues) =>
      createApiKey(name!, id!, createApiKeyBody(values)),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['api-keys', name, id] });
      setNewKey(result);
      setShowKeyForm(false);
    },
  });

  const editKeyMutation = useMutation({
    mutationFn: ({ key, values }: { key: ApiKey; values: ApiKeyFormValues }) =>
      updateApiKey(
        name!,
        id!,
        key.id,
        updateApiKeyBody(values, apiKeyFormFrom(key)),
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['api-keys', name, id] });
      setEditingKey(null);
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (keyId: string) => revokeApiKey(name!, id!, keyId),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['api-keys', name, id] }),
  });

  const rotateMutation = useMutation({
    mutationFn: (keyId: string) => rotateApiKey(name!, id!, keyId),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['api-keys', name, id] });
      setNewKey(result.newKey);
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    updateMutation.mutate();
  }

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

  function handleCopy() {
    if (newKey) {
      navigator.clipboard.writeText(newKey.plainKey).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      });
    }
  }

  const set = (field: string, value: string | boolean) =>
    setForm((f) => ({ ...f, [field]: value }));

  if (isLoading) {
    return <div className="text-subtle">{t('detail.loading')}</div>;
  }

  if (!account) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        {t('detail.notFound')}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{account.name}</h1>
          {account.description && (
            <p className="mt-1 text-sm text-subtle">{account.description}</p>
          )}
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

      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <div className="space-y-4">
          <div>
            <label
              htmlFor="field-sa-name"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('create.name')}
            </label>
            <input
              id="field-sa-name"
              type="text"
              required
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="field-sa-description"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('create.description')}
            </label>
            <input
              id="field-sa-description"
              type="text"
              value={form.description}
              onChange={(e) => set('description', e.target.value)}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="field-sa-enabled"
              checked={form.enabled}
              onChange={(e) => set('enabled', e.target.checked)}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label
              htmlFor="field-sa-enabled"
              className="text-sm font-medium text-muted"
            >
              {t('common:status.enabled')}
            </label>
          </div>
        </div>

        {updateMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            {t('detail.updated')}
          </div>
        )}
        {updateMutation.isError && (
          <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {getErrorMessage(updateMutation.error, t('detail.updateFailed'))}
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
            {updateMutation.isPending
              ? t('detail.saving')
              : t('common:actions.saveChanges')}
          </button>
        </div>
      </form>

      {newKey && (
        <div className="rounded-lg border border-warning-soft bg-warning-soft p-4 space-y-2">
          <p className="text-sm font-semibold text-warning-fg">
            {t('keys.copyNow')}
          </p>
          <div className="flex items-center gap-2">
            <input
              readOnly
              aria-label={t('keys.newKeyLabel')}
              dir="ltr"
              value={newKey.plainKey}
              className="flex-1 rounded-md border border-warning-soft bg-surface px-3 py-2 font-mono text-sm text-fg focus:outline-none"
            />
            <button
              type="button"
              onClick={handleCopy}
              className="rounded-md border border-warning-soft bg-surface px-3 py-2 text-sm font-medium text-warning-fg hover:bg-warning-soft"
            >
              {copied ? t('keys.copied') : t('common:actions.copy')}
            </button>
          </div>
          <button
            type="button"
            onClick={() => setNewKey(null)}
            className="text-xs text-warning-fg underline"
          >
            {t('common:actions.dismiss')}
          </button>
        </div>
      )}

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg">{t('keys.title')}</h2>
          {!showKeyForm && canWrite && (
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
            error={
              createKeyMutation.isError
                ? getErrorMessage(
                    createKeyMutation.error,
                    t('keys.generateFailed'),
                  )
                : null
            }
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
            error={
              editKeyMutation.isError
                ? getErrorMessage(editKeyMutation.error, t('keys.updateFailed'))
                : null
            }
            canWrite={canWrite}
            onSubmit={(values) =>
              editKeyMutation.mutate({ key: editingKey, values })
            }
            onCancel={() => setEditingKey(null)}
          />
        )}

        {apiKeys && apiKeys.length > 0 && (
          <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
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
                    {t('keys.columns.actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {apiKeys.map((key) => {
                  const status = statusOf(key);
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
                        <div className="flex items-center gap-2">
                          {!key.revoked && canWrite && (
                            <button
                              type="button"
                              onClick={() => openEditForm(key)}
                              className="text-accent hover:text-accent-hover"
                            >
                              {t('common:actions.edit')}
                            </button>
                          )}
                          {!key.revoked && canWrite && (
                            <button
                              type="button"
                              onClick={() => revokeMutation.mutate(key.id)}
                              disabled={revokeMutation.isPending}
                              className="text-danger hover:text-danger-fg disabled:opacity-50"
                            >
                              {t('keys.revoke')}
                            </button>
                          )}
                          {!key.revoked && canWrite && (
                            <button
                              type="button"
                              onClick={() => rotateMutation.mutate(key.id)}
                              disabled={rotateMutation.isPending}
                              className="text-accent hover:text-indigo-800 disabled:opacity-50"
                            >
                              {t('keys.rotate')}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {apiKeys && apiKeys.length === 0 && (
          <div className="rounded-md border border-line bg-surface p-6 text-center text-sm text-subtle">
            {t('keys.empty')}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteDialog.title')}
        message={t('detail.deleteDialog.message', { name: account.name })}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDelete(false)}
      />
    </div>
  );
}
