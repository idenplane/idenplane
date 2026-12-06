import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getCustomAttributes,
  createCustomAttribute,
  updateCustomAttribute,
  deleteCustomAttribute,
} from '../../api/customAttributes';
import type { CustomAttribute, AttributeType } from '../../api/customAttributes';
import ConfirmDialog from '../../components/ConfirmDialog';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT } from '../../i18n';

const ATTRIBUTE_TYPES: AttributeType[] = ['text', 'number', 'boolean', 'select', 'multi-select'];

const TYPE_LABELS = {
  text: 'types.text',
  number: 'types.number',
  boolean: 'types.boolean',
  select: 'types.select',
  'multi-select': 'types.multiSelect',
} as const satisfies Record<AttributeType, string>;

const NEEDS_OPTIONS: AttributeType[] = ['select', 'multi-select'];
const NEEDS_LENGTH: AttributeType[] = ['text'];
const NEEDS_RANGE: AttributeType[] = ['number'];

interface FormState {
  name: string;
  displayName: string;
  type: AttributeType;
  required: boolean;
  showOnRegistration: boolean;
  showOnProfile: boolean;
  options: string;
  minLength: string;
  maxLength: string;
  min: string;
  max: string;
}

const emptyForm: FormState = {
  name: '',
  displayName: '',
  type: 'text',
  required: false,
  showOnRegistration: false,
  showOnProfile: false,
  options: '',
  minLength: '',
  maxLength: '',
  min: '',
  max: '',
};

function attributeToForm(attr: CustomAttribute): FormState {
  return {
    name: attr.name,
    displayName: attr.displayName,
    type: attr.type,
    required: attr.required,
    showOnRegistration: attr.showOnRegistration,
    showOnProfile: attr.showOnProfile,
    options: attr.options.join(', '),
    minLength: attr.minLength !== null ? String(attr.minLength) : '',
    maxLength: attr.maxLength !== null ? String(attr.maxLength) : '',
    min: attr.min !== null ? String(attr.min) : '',
    max: attr.max !== null ? String(attr.max) : '',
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
    options: NEEDS_OPTIONS.includes(form.type)
      ? form.options.split(',').map((s) => s.trim()).filter(Boolean)
      : [],
    minLength:
      NEEDS_LENGTH.includes(form.type) && form.minLength !== ''
        ? Number(form.minLength)
        : null,
    maxLength:
      NEEDS_LENGTH.includes(form.type) && form.maxLength !== ''
        ? Number(form.maxLength)
        : null,
    min:
      NEEDS_RANGE.includes(form.type) && form.min !== ''
        ? Number(form.min)
        : null,
    max:
      NEEDS_RANGE.includes(form.type) && form.max !== ''
        ? Number(form.max)
        : null,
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
  const set = (patch: Partial<FormState>) => onChange({ ...form, ...patch });

  return (
    <form
      onSubmit={onSubmit}
      className="mb-6 space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <h2 className="text-lg font-semibold text-fg">
        {editingName ? t('form.editTitle') : t('form.newTitle')}
      </h2>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label htmlFor="attr-name" className="mb-1.5 block text-sm font-medium text-muted">
            {t('form.name')}
          </label>
          <input
            id="attr-name"
            type="text"
            required
            readOnly={editingName}
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
            placeholder={t('form.namePlaceholder')}
            dir="ltr"
            className={`w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none ${editingName ? 'bg-sunken text-subtle' : ''}`}
          />
        </div>

        <div>
          <label htmlFor="attr-display-name" className="mb-1.5 block text-sm font-medium text-muted">
            {t('form.displayName')}
          </label>
          <input
            id="attr-display-name"
            type="text"
            required
            value={form.displayName}
            onChange={(e) => set({ displayName: e.target.value })}
            placeholder={t('form.displayNamePlaceholder')}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
        </div>
      </div>

      <div>
        <label htmlFor="attr-type" className="mb-1.5 block text-sm font-medium text-muted">
          {t('form.type')}
        </label>
        <select
          id="attr-type"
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
          <label htmlFor="attr-options" className="mb-1.5 block text-sm font-medium text-muted">
            {t('form.options')}
          </label>
          <textarea
            id="attr-options"
            rows={2}
            value={form.options}
            onChange={(e) => set({ options: e.target.value })}
            placeholder={t('form.optionsPlaceholder')}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
        </div>
      )}

      {NEEDS_LENGTH.includes(form.type) && (
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="attr-min-length" className="mb-1.5 block text-sm font-medium text-muted">
              {t('form.minLength')}
            </label>
            <input
              id="attr-min-length"
              type="number"
              min={0}
              value={form.minLength}
              onChange={(e) => set({ minLength: e.target.value })}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="attr-max-length" className="mb-1.5 block text-sm font-medium text-muted">
              {t('form.maxLength')}
            </label>
            <input
              id="attr-max-length"
              type="number"
              min={0}
              value={form.maxLength}
              onChange={(e) => set({ maxLength: e.target.value })}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
        </div>
      )}

      {NEEDS_RANGE.includes(form.type) && (
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="attr-min" className="mb-1.5 block text-sm font-medium text-muted">
              {t('form.min')}
            </label>
            <input
              id="attr-min"
              type="number"
              value={form.min}
              onChange={(e) => set({ min: e.target.value })}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="attr-max" className="mb-1.5 block text-sm font-medium text-muted">
              {t('form.max')}
            </label>
            <input
              id="attr-max"
              type="number"
              value={form.max}
              onChange={(e) => set({ max: e.target.value })}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-6">
        <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={form.required}
            onChange={(e) => set({ required: e.target.checked })}
            className="rounded border-line-strong text-accent focus:ring-accent"
          />
          {t('form.required')}
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={form.showOnRegistration}
            onChange={(e) => set({ showOnRegistration: e.target.checked })}
            className="rounded border-line-strong text-accent focus:ring-accent"
          />
          {t('form.showOnRegistration')}
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={form.showOnProfile}
            onChange={(e) => set({ showOnProfile: e.target.checked })}
            className="rounded border-line-strong text-accent focus:ring-accent"
          />
          {t('form.showOnProfile')}
        </label>
      </div>

      {error != null && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {getErrorMessage(error, t('form.saveFailed'))}
        </div>
      )}

      <div className="flex justify-end gap-3">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
        >
          {t('common:actions.cancel')}
        </button>
        <button
          type="submit"
          disabled={isPending}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {isPending ? t('common:status.saving') : t('common:actions.save')}
        </button>
      </div>
    </form>
  );
}

export default function CustomAttributesPage() {
  const { t } = useT('custom-attributes');
  const canWrite = useCanWriteRealm();
  const { name } = useParams<{ name: string }>();
  const queryClient = useQueryClient();

  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState<FormState>(emptyForm);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<FormState>(emptyForm);

  const [deleteTarget, setDeleteTarget] = useState<CustomAttribute | null>(null);

  const { data: attributes, isLoading, error } = useQuery({
    queryKey: ['custom-attributes', name],
    queryFn: () => getCustomAttributes(name!),
    enabled: !!name,
  });

  const createMutation = useMutation({
    mutationFn: () => createCustomAttribute(name!, formToPayload(createForm)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['custom-attributes', name] });
      setCreateForm(emptyForm);
      setShowCreate(false);
    },
  });

  const updateMutation = useMutation({
    mutationFn: () => updateCustomAttribute(name!, editingId!, formToPayload(editForm)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['custom-attributes', name] });
      setEditingId(null);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteCustomAttribute(name!, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['custom-attributes', name] });
      setDeleteTarget(null);
    },
  });

  function startEdit(attr: CustomAttribute) {
    setShowCreate(false);
    setEditingId(attr.id);
    setEditForm(attributeToForm(attr));
  }

  function cancelEdit() {
    setEditingId(null);
  }

  if (isLoading) {
    return <div className="text-subtle">{t('loading')}</div>;
  }

  if (error) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        {getErrorMessage(error, t('loadFailed'))}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-fg">{t('title')}</h1>
        {canWrite && (
          <button
            onClick={() => {
              setEditingId(null);
              setCreateForm(emptyForm);
              setShowCreate(true);
            }}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
          >
            {t('add')}
          </button>
        )}
      </div>

      {showCreate && (
        <AttributeForm
          form={createForm}
          onChange={setCreateForm}
          editingName={false}
          onSubmit={(e) => { e.preventDefault(); createMutation.mutate(); }}
          onCancel={() => { setShowCreate(false); setCreateForm(emptyForm); }}
          isPending={createMutation.isPending}
          error={createMutation.isError ? createMutation.error : null}
        />
      )}

      {editingId && (
        <AttributeForm
          form={editForm}
          onChange={setEditForm}
          editingName={true}
          onSubmit={(e) => { e.preventDefault(); updateMutation.mutate(); }}
          onCancel={cancelEdit}
          isPending={updateMutation.isPending}
          error={updateMutation.isError ? updateMutation.error : null}
        />
      )}

      {!attributes || attributes.length === 0 ? (
        <div className="rounded-md border border-line bg-surface p-8 text-center text-subtle">
          {t('empty')}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-sm">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('table.name')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('table.displayName')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('table.type')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('table.required')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('table.registration')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">{t('table.profile')}</th>
                <th className="px-6 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">{t('table.actions')}</th>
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
                  <td className="px-6 py-4 text-sm text-muted">{attr.displayName}</td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    <span className="inline-flex rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-muted">
                      {t(TYPE_LABELS[attr.type])}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    {attr.required ? (
                      <span className="inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">{t('common:status.yes')}</span>
                    ) : (
                      <span className="inline-flex rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-subtle">{t('common:status.no')}</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    {attr.showOnRegistration ? (
                      <span className="inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">{t('common:status.yes')}</span>
                    ) : (
                      <span className="inline-flex rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-subtle">{t('common:status.no')}</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm">
                    {attr.showOnProfile ? (
                      <span className="inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">{t('common:status.yes')}</span>
                    ) : (
                      <span className="inline-flex rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-subtle">{t('common:status.no')}</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-end">
                    {canWrite && (
                      <button
                        onClick={() => startEdit(attr)}
                        className="me-4 text-sm font-medium text-accent hover:text-accent"
                      >
                        {t('common:actions.edit')}
                      </button>
                    )}
                    {canWrite && (
                      <button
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

      {deleteMutation.isError && (
        <div className="mt-4 rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {getErrorMessage(deleteMutation.error, t('deleteFailed'))}
        </div>
      )}

      <ConfirmDialog
        isOpen={!!deleteTarget}
        title={t('delete.title')}
        message={t('delete.message', { name: deleteTarget?.displayName ?? '' })}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
