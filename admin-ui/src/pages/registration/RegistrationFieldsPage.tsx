import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormFeedback } from './useFormFeedback';
import { QueryState, Button, Ltr, EmptyState } from '../../components/ui';
import { useState } from 'react';
import { useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getRegistrationFields,
  createRegistrationField,
  updateRegistrationField,
  deleteRegistrationField,
  type RegistrationField,
} from '../../api/registration';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT, type TranslationKey } from '../../i18n';

const FIELD_TYPES = [
  'text',
  'email',
  'password',
  'number',
  'select',
  'checkbox',
] as const;

const FIELD_TYPE_KEYS: Record<
  (typeof FIELD_TYPES)[number],
  TranslationKey<'registration'>
> = {
  text: 'fields.type.text',
  email: 'fields.type.email',
  password: 'fields.type.password',
  number: 'fields.type.number',
  select: 'fields.type.select',
  checkbox: 'fields.type.checkbox',
};

/** The label of a field type; an unknown type is shown as stored. */
function fieldTypeKey(
  type: string,
): TranslationKey<'registration'> | undefined {
  return (FIELD_TYPE_KEYS as Record<string, TranslationKey<'registration'>>)[
    type
  ];
}

export default function RegistrationFieldsPage() {
  const canWrite = useCanWriteRealm();
  const { t } = useT('registration');
  const { name } = useParams<{ name: string }>();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const [showCreate, setShowCreate] = useState(false);
  const [editingField, setEditingField] = useState<RegistrationField | null>(
    null,
  );
  const [deleteFieldId, setDeleteFieldId] = useState<string | null>(null);

  const fieldsQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['registration-fields', name],
    queryFn: () => getRegistrationFields(name!),
    enabled: !!name,
  });
  const { data: fields } = fieldsQuery;

  const [form, setForm] = useState({
    name: '',
    displayName: '',
    type: 'text',
    required: false,
    placeholder: '',
    helpText: '',
    options: '',
    validationPattern: '',
    defaultValue: '',
    sortOrder: 0,
    enabled: true,
  });

  const resetForm = () => {
    setForm({
      name: '',
      displayName: '',
      type: 'text',
      required: false,
      placeholder: '',
      helpText: '',
      options: '',
      validationPattern: '',
      defaultValue: '',
      sortOrder: 0,
      enabled: true,
    });
  };

  const createMutation = useActionMutation({
    success: ['registration', 'fields.created'],
    mutationFn: () => {
      const payload = {
        ...form,
        options: form.options
          ? form.options
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
      };
      return createRegistrationField(name!, payload);
    },
    onSuccess: () => {
      setShowCreate(false);
      resetForm();
      queryClient.invalidateQueries({
        queryKey: ['registration-fields', name],
      });
    },
  });

  const updateMutation = useActionMutation({
    success: ['registration', 'fields.updated'],
    mutationFn: async () => {
      if (!editingField) return;
      await updateRegistrationField(name!, editingField.id, {
        displayName: form.displayName,
        type: form.type,
        required: form.required,
        placeholder: form.placeholder,
        helpText: form.helpText,
        options: form.options
          ? form.options
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
        validationPattern: form.validationPattern,
        defaultValue: form.defaultValue,
        sortOrder: form.sortOrder,
        enabled: form.enabled,
      });
    },
    onSuccess: () => {
      setEditingField(null);
      resetForm();
      queryClient.invalidateQueries({
        queryKey: ['registration-fields', name],
      });
    },
  });

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (fieldId: string) => deleteRegistrationField(name!, fieldId),
    onSuccess: () => {
      notify('success', ['registration', 'fields.deleted']);
      setDeleteFieldId(null);
      setEditingField(null);
      queryClient.invalidateQueries({ queryKey: ['custom-attributes', name] });
      queryClient.invalidateQueries({
        queryKey: ['registration-fields', name],
      });
    },
  });

  const startEdit = (field: RegistrationField) => {
    updateMutation.reset();
    setShowCreate(false);
    setEditingField(field);
    setForm({
      name: field.name,
      displayName: field.displayName,
      type: field.type,
      required: field.required,
      placeholder: field.placeholder || '',
      helpText: field.helpText || '',
      options: field.options?.join(', ') || '',
      validationPattern: field.validationPattern || '',
      defaultValue: field.type === 'password' ? '' : field.defaultValue || '',
      sortOrder: field.sortOrder,
      enabled: field.enabled,
    });
  };

  const busy = createMutation.isPending || updateMutation.isPending;
  const feedback = useFormFeedback(
    (editingField ? updateMutation : createMutation).error,
  );
  return (
    <div>
      <div className="sm:flex sm:items-center sm:justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('fields.title')}</h1>
          <p className="mt-1 text-sm text-subtle">{t('fields.subtitle')}</p>
        </div>
        {canWrite && (
          <button
            disabled={busy}
            onClick={() => {
              resetForm();
              createMutation.reset();
              setEditingField(null);
              setShowCreate(true);
            }}
            className="mt-4 sm:mt-0 px-4 py-2 bg-accent text-white rounded-md hover:bg-accent-hover"
          >
            {t('fields.add')}
          </button>
        )}
      </div>

      <QueryState
        query={fieldsQuery}
        loading={t('common:status.loading')}
        failed={t('fields.loadFailed')}
        empty={
          fields?.length === 0 &&
          !showCreate &&
          !editingField && (
            <EmptyState
              title={t('fields.empty')}
              hint={t('fields.emptyHint')}
            />
          )
        }
      >
        {(showCreate || editingField) && (
          <form
            id={feedback.id}
            onSubmit={(e) => {
              e.preventDefault();
              if (canWrite)
                (editingField ? updateMutation : createMutation).mutate();
            }}
            className="bg-surface shadow-sm rounded-lg border border-line p-6 mb-6"
          >
            <h2 className="text-lg font-medium mb-4">
              {editingField ? t('fields.editTitle') : t('fields.createTitle')}
            </h2>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label
                  htmlFor="reg-name"
                  className="block text-sm font-medium text-muted"
                >
                  {t('fields.form.name')}
                </label>
                <input
                  required
                  id="reg-name"
                  type="text"
                  {...feedback.field('name')}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  dir="ltr"
                  readOnly={!!editingField}
                  className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent read-only:bg-sunken"
                  placeholder={t('fields.form.namePlaceholder')}
                />
              </div>
              <div>
                <label
                  htmlFor="registration-field-display-name"
                  className="block text-sm font-medium text-muted"
                >
                  {t('fields.form.displayName')}
                </label>
                <input
                  type="text"
                  required
                  id="registration-field-display-name"
                  {...feedback.field('displayName')}
                  value={form.displayName}
                  onChange={(e) =>
                    setForm({ ...form, displayName: e.target.value })
                  }
                  className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                  placeholder={t('fields.form.displayNamePlaceholder')}
                />
              </div>
              <div>
                <label
                  htmlFor="reg-type"
                  className="block text-sm font-medium text-muted"
                >
                  {t('fields.form.type')}
                </label>
                <select
                  id="reg-type"
                  {...feedback.field('type')}
                  value={form.type}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      type: e.target.value,
                      defaultValue:
                        e.target.value === 'password' ? '' : form.defaultValue,
                    })
                  }
                  className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                >
                  {FIELD_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(FIELD_TYPE_KEYS[type])}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="reg-placeholder"
                  className="block text-sm font-medium text-muted"
                >
                  {t('fields.form.placeholder')}
                </label>
                <input
                  id="reg-placeholder"
                  type="text"
                  {...feedback.field('placeholder')}
                  value={form.placeholder}
                  onChange={(e) =>
                    setForm({ ...form, placeholder: e.target.value })
                  }
                  className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                />
              </div>
              <div className="md:col-span-2">
                <label
                  htmlFor="reg-helpText"
                  className="block text-sm font-medium text-muted"
                >
                  {t('fields.form.helpText')}
                </label>
                <input
                  id="reg-helpText"
                  type="text"
                  {...feedback.field('helpText')}
                  value={form.helpText}
                  onChange={(e) =>
                    setForm({ ...form, helpText: e.target.value })
                  }
                  className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                />
              </div>
              {form.type === 'select' && (
                <div className="md:col-span-2">
                  <label
                    htmlFor="reg-options"
                    className="block text-sm font-medium text-muted"
                  >
                    {t('fields.form.options')}
                  </label>
                  <input
                    id="reg-options"
                    type="text"
                    {...feedback.field('options')}
                    value={form.options}
                    onChange={(e) =>
                      setForm({ ...form, options: e.target.value })
                    }
                    className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                    placeholder={t('fields.form.optionsPlaceholder')}
                  />
                </div>
              )}
              <div>
                <label
                  htmlFor="reg-validationPattern"
                  className="block text-sm font-medium text-muted"
                >
                  {t('fields.form.validationPattern')}
                </label>
                <input
                  id="reg-validationPattern"
                  type="text"
                  {...feedback.field('validationPattern')}
                  value={form.validationPattern}
                  onChange={(e) =>
                    setForm({ ...form, validationPattern: e.target.value })
                  }
                  dir="ltr"
                  className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                  placeholder={t('fields.form.validationPatternPlaceholder')}
                />
              </div>
              <div>
                <label
                  htmlFor="reg-defaultValue"
                  className="block text-sm font-medium text-muted"
                >
                  {t('fields.form.defaultValue')}
                </label>
                <input
                  id="reg-defaultValue"
                  type="text"
                  disabled={form.type === 'password'}
                  {...feedback.field('defaultValue')}
                  value={form.defaultValue}
                  onChange={(e) =>
                    setForm({ ...form, defaultValue: e.target.value })
                  }
                  className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                />
              </div>
              {form.type === 'password' && (
                <p className="text-sm text-subtle">
                  {t('fields.passwordHint')}
                </p>
              )}
              <div>
                <label
                  htmlFor="reg-sortOrder"
                  className="block text-sm font-medium text-muted"
                >
                  {t('fields.form.sortOrder')}
                </label>
                <input
                  id="reg-sortOrder"
                  type="number"
                  {...feedback.field('sortOrder')}
                  value={form.sortOrder}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      sortOrder: parseInt(e.target.value, 10) || 0,
                    })
                  }
                  className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                />
              </div>
              <div className="flex items-center">
                <label className="flex items-center">
                  <input
                    type="checkbox"
                    {...feedback.field('required')}
                    checked={form.required}
                    onChange={(e) =>
                      setForm({ ...form, required: e.target.checked })
                    }
                    className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                  />
                  <span className="ms-2 text-sm text-muted">
                    {t('fields.form.required')}
                  </span>
                </label>
              </div>
              <div className="flex items-center">
                <label className="flex items-center">
                  <input
                    type="checkbox"
                    {...feedback.field('enabled')}
                    checked={form.enabled}
                    onChange={(e) =>
                      setForm({ ...form, enabled: e.target.checked })
                    }
                    className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                  />
                  <span className="ms-2 text-sm text-muted">
                    {t('fields.form.enabled')}
                  </span>
                </label>
              </div>
            </div>
            {feedback.message}
            <div className="mt-4 flex justify-end gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setShowCreate(false);
                  setEditingField(null);
                  resetForm();
                }}
                className="px-4 py-2 border border-line-strong rounded-md text-muted hover:bg-hover"
              >
                {t('common:actions.cancel')}
              </button>
              <Button type="submit" loading={busy} disabled={!canWrite}>
                {editingField ? t('fields.update') : t('common:actions.create')}
              </Button>
            </div>
          </form>
        )}

        {!!fields?.length && (
          <div className="bg-surface shadow-sm rounded-lg border border-line overflow-hidden">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">
                    {t('fields.col.name')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">
                    {t('fields.col.display')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">
                    {t('fields.col.type')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">
                    {t('fields.col.required')}
                  </th>
                  <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">
                    {t('fields.col.enabled')}
                  </th>
                  <th className="px-6 py-3 text-end text-xs font-medium text-subtle uppercase tracking-wider">
                    {t('fields.col.actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="bg-surface divide-y divide-line">
                {fields.map((field) => (
                  <tr key={field.id} className="hover:bg-hover">
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm font-medium text-fg">
                        <Ltr>{field.name}</Ltr>
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm text-subtle">
                        {field.displayName}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <span className="text-sm text-subtle">
                        {fieldTypeKey(field.type)
                          ? t(fieldTypeKey(field.type)!)
                          : field.type}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      {field.required ? (
                        <span className="text-sm text-danger">
                          {t('common:status.yes')}
                        </span>
                      ) : (
                        <span className="text-sm text-subtle">
                          {t('common:status.no')}
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      {field.enabled ? (
                        <span className="text-sm text-success">
                          {t('common:status.yes')}
                        </span>
                      ) : (
                        <span className="text-sm text-subtle">
                          {t('common:status.no')}
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-end text-sm font-medium">
                      {canWrite && (
                        <button
                          disabled={busy}
                          onClick={() => startEdit(field)}
                          className="text-accent hover:text-accent me-4"
                        >
                          {t('common:actions.edit')}
                        </button>
                      )}
                      {canWrite && (
                        <button
                          disabled={busy}
                          onClick={() => setDeleteFieldId(field.id)}
                          className="text-danger hover:text-danger-fg"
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

        <ConfirmDialog
          open={deleteFieldId !== null}
          onClose={() => setDeleteFieldId(null)}
          onConfirm={() => deleteMutation.mutateAsync(deleteFieldId!)}
          title={t('fields.deleteTitle')}
          message={t('fields.deleteMessage')}
          confirmText={t('common:actions.delete')}
        />
      </QueryState>
    </div>
  );
}
