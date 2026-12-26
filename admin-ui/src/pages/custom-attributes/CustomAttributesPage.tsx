import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormFeedback } from '../registration/useFormFeedback';
import { QueryState, Button, EmptyState } from '../../components/ui';
import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getCustomAttributes,
  createCustomAttribute,
  updateCustomAttribute,
  deleteCustomAttribute,
} from '../../api/customAttributes';
import type {
  CustomAttribute,
  AttributeType,
} from '../../api/customAttributes';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT } from '../../i18n';

const ATTRIBUTE_TYPES: AttributeType[] = [
  'text',
  'number',
  'boolean',
  'select',
  'multi-select',
];

const TYPE_LABELS = {
  text: 'types.text',
  number: 'types.number',
  boolean: 'types.boolean',
  select: 'types.select',
  'multi-select': 'types.multiSelect',
} as const satisfies Record<AttributeType, string>;

const NEEDS_OPTIONS: AttributeType[] = ['select', 'multi-select'];

interface FormState {
  name: string;
  displayName: string;
  type: AttributeType;
  required: boolean;
  showOnRegistration: boolean;
  showOnProfile: boolean;
  options: string;
  mapToOidcClaim: string;
  sortOrder: number;
}

const emptyForm: FormState = {
  name: '',
  displayName: '',
  type: 'text',
  required: false,
  showOnRegistration: false,
  showOnProfile: false,
  options: '',
  mapToOidcClaim: '',
  sortOrder: 0,
};

function attributeToForm(attr: CustomAttribute): FormState {
  return {
    name: attr.name,
    displayName: attr.displayName,
    type: attr.type,
    required: attr.required,
    showOnRegistration: attr.showOnRegistration,
    showOnProfile: attr.showOnProfile,
    options: Array.isArray(attr.options) ? attr.options.join(', ') : '',
    mapToOidcClaim: attr.mapToOidcClaim ?? '',
    sortOrder: attr.sortOrder ?? 0,
  };
}

function formToPayload(form: FormState): Partial<CustomAttribute> {
  return {
    name: form.name,
    displayName: form.displayName,
    type: form.type,
    required: form.required,
    showOnRegistration: form.showOnRegistration,
    showOnProfile: form.showOnProfile,
    mapToOidcClaim: form.mapToOidcClaim.trim() || null,
    sortOrder: form.sortOrder,
    options: NEEDS_OPTIONS.includes(form.type)
      ? form.options
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
  };
}

function AttributeForm({
  form,
  onChange,
  editingName,
  onSubmit,
  onCancel,
  isPending,
  error,
}: {
  form: FormState;
  onChange: (f: FormState) => void;
  editingName: boolean;
  onSubmit: (e: FormEvent) => void;
  onCancel: () => void;
  isPending: boolean;
  error: unknown;
}) {
  const { t } = useT('custom-attributes');
  const feedback = useFormFeedback(error);
  const set = (patch: Partial<FormState>) => onChange({ ...form, ...patch });

  return (
    <form
      id={feedback.id}
      onSubmit={onSubmit}
      className="mb-6 space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <h2 className="text-lg font-semibold text-fg">
        {editingName ? t('form.editTitle') : t('form.newTitle')}
      </h2>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label
            htmlFor="attr-name"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('form.name')}
          </label>
          <input
            id="attr-name"
            type="text"
            required
            readOnly={editingName}
            {...feedback.field('name')}
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
            placeholder={t('form.namePlaceholder')}
            dir="ltr"
            className={`w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none ${editingName ? 'bg-sunken text-subtle' : ''}`}
          />
          {editingName && (
            <p className="text-xs text-subtle">{t('form.nameHint')}</p>
          )}
        </div>

        <div>
          <label
            htmlFor="attr-display-name"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('form.displayName')}
          </label>
          <input
            id="attr-display-name"
            type="text"
            required
            {...feedback.field('displayName')}
            value={form.displayName}
            onChange={(e) => set({ displayName: e.target.value })}
            placeholder={t('form.displayNamePlaceholder')}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
        </div>
      </div>

      <div>
        <label
          htmlFor="attr-type"
          className="mb-1.5 block text-sm font-medium text-muted"
        >
          {t('form.type')}
        </label>
        <select
          id="attr-type"
          {...feedback.field('type')}
          value={form.type}
          onChange={(e) => set({ type: e.target.value as AttributeType })}
          className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
        >
          {ATTRIBUTE_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(TYPE_LABELS[type])}
            </option>
          ))}
        </select>
      </div>

      {NEEDS_OPTIONS.includes(form.type) && (
        <div>
          <label
            htmlFor="attr-options"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('form.options')}
          </label>
          <textarea
            id="attr-options"
            rows={2}
            {...feedback.field('options')}
            value={form.options}
            onChange={(e) => set({ options: e.target.value })}
            placeholder={t('form.optionsPlaceholder')}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
        </div>
      )}

      <div className="flex flex-wrap gap-6">
        <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            {...feedback.field('required')}
            checked={form.required}
            onChange={(e) => set({ required: e.target.checked })}
            className="rounded border-line-strong text-accent focus:ring-accent"
          />
          {t('form.required')}
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            {...feedback.field('showOnRegistration')}
            checked={form.showOnRegistration}
            onChange={(e) => set({ showOnRegistration: e.target.checked })}
            className="rounded border-line-strong text-accent focus:ring-accent"
          />
          {t('form.showOnRegistration')}
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            {...feedback.field('showOnProfile')}
            checked={form.showOnProfile}
            onChange={(e) => set({ showOnProfile: e.target.checked })}
            className="rounded border-line-strong text-accent focus:ring-accent"
          />
          {t('form.showOnProfile')}
        </label>
      </div>

      <label className="block text-sm text-muted">
        {t('form.claim')}
        <input
          className="mt-1 block w-full rounded-md border border-line-strong px-3 py-2"
          dir="ltr"
          {...feedback.field('mapToOidcClaim')}
          value={form.mapToOidcClaim}
          onChange={(e) => set({ mapToOidcClaim: e.target.value })}
        />
      </label>
      <p className="text-xs text-subtle">{t('form.claimHint')}</p>
      <label className="block text-sm text-muted">
        {t('form.sortOrder')}
        <input
          className="mt-1 block w-full rounded-md border border-line-strong px-3 py-2"
          type="number"
          min={0}
          {...feedback.field('sortOrder')}
          value={form.sortOrder}
          onChange={(e) => set({ sortOrder: Number(e.target.value) })}
        />
      </label>
      {feedback.message}

      <div className="flex justify-end gap-3">
        <button
          type="button"
          disabled={isPending}
          onClick={onCancel}
          className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
        >
          {t('common:actions.cancel')}
        </button>
        <Button type="submit" loading={isPending}>
          {t('common:actions.save')}
        </Button>
      </div>
    </form>
  );
}

export default function CustomAttributesPage() {
  const { t } = useT('custom-attributes');
  const canWrite = useCanWriteRealm();
  const { name } = useParams<{ name: string }>();
  const queryClient = useQueryClient();
  const notify = useNotify();

  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState<FormState>(emptyForm);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<FormState>(emptyForm);

  const [deleteTarget, setDeleteTarget] = useState<CustomAttribute | null>(
    null,
  );

  const attributesQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['custom-attributes', name],
    queryFn: () => getCustomAttributes(name!),
    enabled: !!name,
  });
  const { data: attributes } = attributesQuery;

  const createMutation = useActionMutation({
    success: ['custom-attributes', 'form.created'],
    mutationFn: () => createCustomAttribute(name!, formToPayload(createForm)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['custom-attributes', name] });
      setCreateForm(emptyForm);
      setShowCreate(false);
    },
  });

  const updateMutation = useActionMutation({
    success: ['custom-attributes', 'form.updated'],
    mutationFn: () =>
      updateCustomAttribute(name!, editingId!, formToPayload(editForm)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['custom-attributes', name] });
      setEditingId(null);
    },
  });

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (id: string) => deleteCustomAttribute(name!, id),
    onSuccess: () => {
      notify('success', ['custom-attributes', 'delete.success']);
      queryClient.invalidateQueries({ queryKey: ['custom-attributes', name] });
      setDeleteTarget(null);
      setEditingId(null);
    },
  });

  const busy = createMutation.isPending || updateMutation.isPending;
  function startEdit(attr: CustomAttribute) {
    updateMutation.reset();
    setShowCreate(false);
    setEditingId(attr.id);
    setEditForm(attributeToForm(attr));
  }

  function cancelEdit() {
    setEditingId(null);
  }

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-fg">{t('title')}</h1>
        {canWrite && (
          <button
            disabled={busy}
            onClick={() => {
              setEditingId(null);
              setCreateForm(emptyForm);
              createMutation.reset();
              setShowCreate(true);
            }}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('add')}
          </button>
        )}
      </div>

      <QueryState
        query={attributesQuery}
        loading={t('loading')}
        failed={t('loadFailed')}
        empty={
          attributes?.length === 0 &&
          !showCreate &&
          !editingId && <EmptyState title={t('empty')} />
        }
      >
        {showCreate && (
          <AttributeForm
            form={createForm}
            onChange={setCreateForm}
            editingName={false}
            onSubmit={(e) => {
              e.preventDefault();
              createMutation.mutate();
            }}
            onCancel={() => {
              setShowCreate(false);
              setCreateForm(emptyForm);
            }}
            isPending={createMutation.isPending}
            error={createMutation.isError ? createMutation.error : null}
          />
        )}

        {editingId && (
          <AttributeForm
            form={editForm}
            onChange={setEditForm}
            editingName={true}
            onSubmit={(e) => {
              e.preventDefault();
              updateMutation.mutate();
            }}
            onCancel={cancelEdit}
            isPending={updateMutation.isPending}
            error={updateMutation.isError ? updateMutation.error : null}
          />
        )}

        {!!attributes?.length && (
          <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('table.name')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('table.displayName')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('table.type')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('table.required')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('table.registration')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('table.profile')}
                  </th>
                  <th className="px-6 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
                    {t('table.actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {attributes.map((attr) => (
                  <tr key={attr.id} className="hover:bg-hover">
                    <td className="whitespace-nowrap px-6 py-4">
                      <code className="rounded bg-sunken px-1.5 py-0.5 font-mono text-xs text-fg">
                        {attr.name}
                      </code>
                    </td>
                    <td className="px-6 py-4 text-sm text-muted">
                      {attr.displayName}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      <span className="inline-flex rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-muted">
                        {t(TYPE_LABELS[attr.type])}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      {attr.required ? (
                        <span className="inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">
                          {t('common:status.yes')}
                        </span>
                      ) : (
                        <span className="inline-flex rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-subtle">
                          {t('common:status.no')}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      {attr.showOnRegistration ? (
                        <span className="inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">
                          {t('common:status.yes')}
                        </span>
                      ) : (
                        <span className="inline-flex rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-subtle">
                          {t('common:status.no')}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm">
                      {attr.showOnProfile ? (
                        <span className="inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">
                          {t('common:status.yes')}
                        </span>
                      ) : (
                        <span className="inline-flex rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-subtle">
                          {t('common:status.no')}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-end">
                      {canWrite && (
                        <button
                          disabled={busy}
                          onClick={() => startEdit(attr)}
                          className="me-4 text-sm font-medium text-accent hover:text-accent"
                        >
                          {t('common:actions.edit')}
                        </button>
                      )}
                      {canWrite && (
                        <button
                          disabled={busy}
                          onClick={() => setDeleteTarget(attr)}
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
        )}
      </QueryState>
      <ConfirmDialog
        isOpen={!!deleteTarget}
        title={t('delete.title')}
        message={t('delete.message', { name: deleteTarget?.displayName ?? '' })}
        onConfirm={() => deleteMutation.mutateAsync(deleteTarget!.id)}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
