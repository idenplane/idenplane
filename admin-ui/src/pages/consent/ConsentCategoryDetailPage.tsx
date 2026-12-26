import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormFeedback } from '../registration/useFormFeedback';
import { QueryState, Button, Ltr } from '../../components/ui';
import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getConsentCategoryById,
  getCategoryStatistics,
  createConsentCategory,
  updateConsentCategory,
  deleteConsentCategory,
} from '../../api/consent';
import type { ConsentCategory } from '../../api/consent';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useFormat, useT } from '../../i18n';

const SCOPES_EXAMPLE = 'profile email';

const isCreateMode = (categoryId: string | undefined) =>
  !categoryId || categoryId === 'new';

interface CategoryForm {
  key: string;
  displayName: string;
  description: string;
  required: boolean;
  configurableByUser: boolean;
  showInAccountPortal: boolean;
  order: number;
  /** Space-separated scope names while editing; parsed to string[] on submit. */
  scopes: string;
  policyVersion: string;
  enabled: boolean;
}

const EMPTY_FORM: CategoryForm = {
  key: '',
  displayName: '',
  description: '',
  required: false,
  configurableByUser: true,
  showInAccountPortal: true,
  order: 0,
  scopes: '',
  policyVersion: '',
  enabled: true,
};

/** Parse a space/comma-separated scope string into a clean string[]. */
const parseScopes = (raw: string): string[] =>
  raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

export default function ConsentCategoryDetailPage() {
  const { t, rich } = useT('consent');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const { name, categoryId } = useParams<{
    name: string;
    categoryId?: string;
  }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const isEdit = !isCreateMode(categoryId);

  const [form, setForm] = useState<CategoryForm>(EMPTY_FORM);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [publish, setPublish] = useState(false);

  const categoryQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['consentCategory', name, categoryId],
    queryFn: () => getConsentCategoryById(name!, categoryId!),
    enabled: isEdit && !!name && !!categoryId,
  });
  const { data: category } = categoryQuery;

  const statsQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['consentCategoryStats', name, categoryId],
    queryFn: () => getCategoryStatistics(name!, categoryId!),
    enabled: isEdit && !!name && !!categoryId,
  });
  const { data: stats } = statsQuery;

  // Seed the editable form from fetched data when the loaded category changes.
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededCategory, setSeededCategory] =
    useState<typeof category>(undefined);
  if (category && category !== seededCategory) {
    setSeededCategory(category);
    setForm({
      key: category.key,
      displayName: category.displayName,
      description: category.description ?? '',
      required: category.required,
      configurableByUser: category.configurableByUser,
      showInAccountPortal: category.showInAccountPortal,
      order: category.order,
      scopes: category.scopes.join(' '),
      enabled: category.enabled ?? true,
      policyVersion: category.policyVersion ?? '',
    });
  }

  // Create accepts the full shape; update keeps the key immutable.
  const toCreatePayload = (f: CategoryForm): Partial<ConsentCategory> => ({
    key: f.key,
    displayName: f.displayName,
    description: f.description || null,
    required: f.required,
    configurableByUser: f.configurableByUser,
    showInAccountPortal: f.showInAccountPortal,
    order: f.order,
    scopes: parseScopes(f.scopes),
    enabled: f.enabled,
    ...(f.policyVersion.trim() &&
      f.policyVersion.trim() !== category?.policyVersion && {
        policyVersion: f.policyVersion.trim(),
      }),
  });
  const toUpdatePayload = (f: CategoryForm): Partial<ConsentCategory> => {
    const { key: _key, ...rest } = toCreatePayload(f);
    void _key;
    return rest;
  };

  const create = () => createConsentCategory(name!, toCreatePayload(form));
  function returnToList() {
    queryClient.invalidateQueries({ queryKey: ['consentCategories', name] });
    navigate(`/console/realms/${name}/consent-categories`);
  }
  const createMutation = useActionMutation({
    success: ['consent', 'detail.created'],
    mutationFn: create,
    onSuccess: returnToList,
  });

  function refreshCategory() {
    queryClient.invalidateQueries({
      queryKey: ['consentCategory', name, categoryId],
    });
    queryClient.invalidateQueries({ queryKey: ['consentCategories', name] });
  }
  const update = () =>
    updateConsentCategory(name!, categoryId!, toUpdatePayload(form));
  const updateMutation = useActionMutation({
    success: ['consent', 'detail.updated'],
    mutationFn: update,
    onSuccess: refreshCategory,
  });
  const publishMutation = useActionMutation({
    feedback: 'local',
    mutationFn: isEdit ? update : create,
    onSuccess: () => {
      notify('success', [
        'consent',
        isEdit ? 'detail.updated' : 'detail.created',
      ]);
      if (isEdit) refreshCategory();
      else returnToList();
    },
  });

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteConsentCategory(name!, categoryId!),
    onSuccess: () => {
      notify('success', ['consent', 'detail.deleted']);
      queryClient.invalidateQueries({ queryKey: ['consentCategories', name] });
      navigate(`/console/realms/${name}/consent-categories`);
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!canWrite) return;
    if (
      form.policyVersion.trim() &&
      form.policyVersion.trim() !== category?.policyVersion
    ) {
      setPublish(true);
      return;
    }
    (isEdit ? updateMutation : createMutation).mutate();
  };

  const pageTitle = isEdit
    ? (category?.displayName ?? t('detail.editTitle'))
    : t('list.create');

  const feedback = useFormFeedback(
    (isEdit ? updateMutation : createMutation).error,
  );
  const content = (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold text-fg">{pageTitle}</h1>
          {isEdit && category?.required && (
            <span className="rounded-full bg-warning-soft px-3 py-1 text-xs font-medium text-warning-fg">
              {t('detail.required')}
            </span>
          )}
        </div>
        {isEdit && canWrite && (
          <button
            onClick={() => setShowDeleteDialog(true)}
            className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
          >
            {t('common:actions.delete')}
          </button>
        )}
      </div>

      {/* Settings Form */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">
          {t('detail.settings')}
        </h2>
        <form id={feedback.id} onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="key"
              className="block text-sm font-medium text-muted"
            >
              {t('detail.key')}
            </label>
            <input
              type="text"
              id="key"
              {...feedback.field('key')}
              value={form.key}
              onChange={(e) => setForm({ ...form, key: e.target.value })}
              required
              disabled={isEdit}
              placeholder="marketing_emails"
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-2 font-mono text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none disabled:bg-sunken disabled:text-subtle"
            />
            <p className="mt-1 text-xs text-subtle">
              {isEdit ? t('detail.keyImmutable') : t('detail.keyHint')}
            </p>
          </div>
          <div>
            <label
              htmlFor="displayName"
              className="block text-sm font-medium text-muted"
            >
              {t('detail.displayName')}
            </label>
            <input
              type="text"
              id="displayName"
              {...feedback.field('displayName')}
              value={form.displayName}
              onChange={(e) =>
                setForm({ ...form, displayName: e.target.value })
              }
              required
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="description"
              className="block text-sm font-medium text-muted"
            >
              {t('detail.description')}
            </label>
            <textarea
              id="description"
              {...feedback.field('description')}
              value={form.description}
              onChange={(e) =>
                setForm({ ...form, description: e.target.value })
              }
              rows={3}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="order"
              className="block text-sm font-medium text-muted"
            >
              {t('detail.order')}
            </label>
            <input
              type="number"
              id="order"
              min={0}
              {...feedback.field('order')}
              value={form.order}
              onChange={(e) =>
                setForm({ ...form, order: Number(e.target.value) || 0 })
              }
              className="w-32 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="scopes"
              className="block text-sm font-medium text-muted"
            >
              {t('detail.scopes')}
            </label>
            <input
              type="text"
              id="scopes"
              {...feedback.field('scopes')}
              value={form.scopes}
              onChange={(e) => setForm({ ...form, scopes: e.target.value })}
              placeholder={SCOPES_EXAMPLE}
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-2 font-mono text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p className="mt-1 text-xs text-subtle">
              {rich('detail.scopesHint', {
                key: <code className="font-mono">{form.key || 'key'}</code>,
              })}
            </p>
          </div>
          <div className="flex flex-col gap-3">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                {...feedback.field('required')}
                checked={form.required}
                onChange={(e) =>
                  setForm({ ...form, required: e.target.checked })
                }
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <span className="text-sm font-medium text-muted">
                {t('detail.required')}
              </span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                {...feedback.field('configurableByUser')}
                checked={form.configurableByUser}
                onChange={(e) =>
                  setForm({ ...form, configurableByUser: e.target.checked })
                }
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <span className="text-sm font-medium text-muted">
                {t('detail.configurableByUser')}
              </span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                {...feedback.field('showInAccountPortal')}
                checked={form.showInAccountPortal}
                onChange={(e) =>
                  setForm({ ...form, showInAccountPortal: e.target.checked })
                }
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <span className="text-sm font-medium text-muted">
                {t('detail.showInAccountPortal')}
              </span>
            </label>
          </div>
          <div>
            <label
              htmlFor="policyVersion"
              className="block text-sm font-medium text-muted"
            >
              {t('detail.version')}
            </label>
            <input
              id="policyVersion"
              maxLength={128}
              required={!!category?.policyVersion}
              pattern=".*\S.*"
              dir="ltr"
              {...feedback.field('policyVersion')}
              value={form.policyVersion}
              onChange={(e) =>
                setForm({ ...form, policyVersion: e.target.value })
              }
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm"
            />
            <p className="text-sm text-subtle">{t('detail.versionHint')}</p>
          </div>
          <label className="flex items-center gap-2 text-sm text-muted">
            <input
              type="checkbox"
              {...feedback.field('enabled')}
              checked={form.enabled}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
            />
            {t('detail.enabled')}
          </label>
          {feedback.message}
          {!canWrite && (
            <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
          )}
          <div>
            <Button
              type="submit"
              loading={
                updateMutation.isPending ||
                createMutation.isPending ||
                publishMutation.isPending
              }
              disabled={!canWrite}
            >
              {isEdit ? t('common:actions.save') : t('common:actions.create')}
            </Button>
          </div>
        </form>
      </div>

      {/* Usage statistics (edit mode) */}
      {isEdit && (
        <QueryState
          query={statsQuery}
          loading={t('stats.loading')}
          failed={t('stats.loadFailed')}
        >
          {stats && (
            <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
              <h2 className="mb-4 text-lg font-semibold text-fg">
                {t('detail.usage.title')}
              </h2>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <CategoryStat
                  label={t('detail.usage.totalGrants')}
                  value={format.number(stats.totalGrants)}
                />
                <CategoryStat
                  label={t('detail.usage.totalRevokes')}
                  value={format.number(stats.totalRevokes)}
                />
                <CategoryStat
                  label={t('detail.usage.grants24h')}
                  value={format.number(stats.grants24h)}
                />
                <CategoryStat
                  label={t('detail.usage.grants7d')}
                  value={format.number(stats.grants7d)}
                />
                <CategoryStat
                  label={t('detail.usage.grants30d')}
                  value={format.number(stats.grants30d)}
                />
                <CategoryStat
                  label={t('detail.usage.activeUsers24h')}
                  value={format.number(stats.activeUsers24h)}
                />
                <CategoryStat
                  label={t('detail.usage.activeUsers7d')}
                  value={format.number(stats.activeUsers7d)}
                />
                <CategoryStat
                  label={t('detail.usage.activeUsers30d')}
                  value={format.number(stats.activeUsers30d)}
                />
              </dl>
            </div>
          )}
        </QueryState>
      )}

      {/* Metadata (only in edit mode) */}
      {isEdit && category && (
        <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
          <h2 className="mb-4 text-lg font-semibold text-fg">
            {t('detail.info.title')}
          </h2>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <dt className="text-subtle">{t('detail.info.id')}</dt>
            <dd className="font-mono text-fg">
              <Ltr>{category.id}</Ltr>
            </dd>
            <dt className="text-subtle">{t('detail.info.created')}</dt>
            <dd className="text-fg">{format.dateTime(category.createdAt)}</dd>
            <dt className="text-subtle">{t('detail.info.updated')}</dt>
            <dd className="text-fg">{format.dateTime(category.updatedAt)}</dd>
          </dl>
        </div>
      )}

      <ConfirmDialog
        open={publish}
        onClose={() => setPublish(false)}
        onConfirm={() => publishMutation.mutateAsync()}
        title={t('detail.publish')}
        message={t('detail.versionHint')}
        confirmText={t('detail.publish')}
      />
      {/* Delete Confirmation Dialog */}
      <ConfirmDialog
        isOpen={showDeleteDialog}
        title={t('detail.deleteDialog.title')}
        message={t('detail.deleteDialog.message', {
          name: category?.displayName ?? '',
        })}
        onConfirm={() => deleteMutation.mutateAsync()}
        onClose={() => setShowDeleteDialog(false)}
      />
    </div>
  );
  return isEdit ? (
    <QueryState
      query={categoryQuery}
      loading={t('detail.loading')}
      failed={t('common:errors.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {category && content}
    </QueryState>
  ) : (
    content
  );
}

function CategoryStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-sunken p-3">
      <dt className="text-xs font-medium text-subtle">{label}</dt>
      <dd className="mt-1 text-xl font-bold text-fg">{value}</dd>
    </div>
  );
}
