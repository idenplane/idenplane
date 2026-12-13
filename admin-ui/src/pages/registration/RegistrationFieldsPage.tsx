import { useState } from 'react';
import { useParams } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getRegistrationFields,
  createRegistrationField,
  updateRegistrationField,
  deleteRegistrationField,
  type RegistrationField,
} from '../../api/registration';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { Ltr } from '../../components/ui';
import { useT, type TranslationKey } from '../../i18n';
import { getErrorMessage } from '../../utils/getErrorMessage';

const FIELD_TYPES = ['text', 'email', 'password', 'number', 'select', 'checkbox'] as const;

const FIELD_TYPE_KEYS: Record<(typeof FIELD_TYPES)[number], TranslationKey<'registration'>> = {
  text: 'fields.type.text',
  email: 'fields.type.email',
  password: 'fields.type.password',
  number: 'fields.type.number',
  select: 'fields.type.select',
  checkbox: 'fields.type.checkbox',
};

/** The label of a field type; an unknown type is shown as stored. */
function fieldTypeKey(type: string): TranslationKey<'registration'> | undefined {
  return (FIELD_TYPE_KEYS as Record<string, TranslationKey<'registration'>>)[type];
}

export default function RegistrationFieldsPage() {
  const canWrite = useCanWriteRealm();
  const { t } = useT('registration');
  const { name } = useParams<{ name: string }>();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [editingField, setEditingField] = useState<RegistrationField | null>(null);
  const [deleteFieldId, setDeleteFieldId] = useState<string | null>(null);

  const { data: fields, isLoading, error } = useQuery({
    queryKey: ['registration-fields', name],
    queryFn: () => getRegistrationFields(name!),
    enabled: !!name,
  });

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

  const createMutation = useMutation({
    mutationFn: () => {
      const payload = {
        ...form,
        options: form.options ? form.options.split(',').map(s => s.trim()) : [],
      };
      return createRegistrationField(name!, payload);
    },
    onSuccess: () => {
      setShowCreate(false);
      resetForm();
      queryClient.invalidateQueries({ queryKey: ['registration-fields', name] });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async () => {
      if (!editingField) return;
      await updateRegistrationField(name!, editingField.id, {
        displayName: form.displayName,
        type: form.type,
        required: form.required,
        placeholder: form.placeholder,
        helpText: form.helpText,
        options: form.options ? form.options.split(',').map(s => s.trim()) : [],
        validationPattern: form.validationPattern,
        defaultValue: form.defaultValue,
        sortOrder: form.sortOrder,
        enabled: form.enabled,
      });
    },
    onSuccess: () => {
      setEditingField(null);
      resetForm();
      queryClient.invalidateQueries({ queryKey: ['registration-fields', name] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (fieldId: string) => deleteRegistrationField(name!, fieldId),
    onSuccess: () => {
      setDeleteFieldId(null);
      queryClient.invalidateQueries({ queryKey: ['registration-fields', name] });
    },
  });

  const startEdit = (field: RegistrationField) => {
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
      defaultValue: field.defaultValue || '',
      sortOrder: field.sortOrder,
      enabled: field.enabled,
    });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-32">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-accent"></div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-danger-soft border border-danger-soft rounded-lg p-4 text-danger-fg">
        {t('fields.loadFailed', { message: getErrorMessage(error) })}
      </div>
    );
  }

  return (
    <div>
      <div className="sm:flex sm:items-center sm:justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-fg">{t('fields.title')}</h1>
          <p className="mt-1 text-sm text-subtle">
            {t('fields.subtitle')}
          </p>
        </div>
        {canWrite && (
          <button
            onClick={() => { resetForm(); setShowCreate(true); }}
            className="mt-4 sm:mt-0 px-4 py-2 bg-accent text-white rounded-md hover:bg-accent-hover"
          >
            {t('fields.add')}
          </button>
        )}
      </div>

      {(showCreate || editingField) && (
        <div className="bg-surface shadow-sm rounded-lg border border-line p-6 mb-6">
          <h2 className="text-lg font-medium mb-4">
            {editingField ? t('fields.editTitle') : t('fields.createTitle')}
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="block text-sm font-medium text-muted">{t('fields.form.name')}</label>
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                dir="ltr"
                readOnly={!!editingField}
                className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent read-only:bg-sunken"
                placeholder={t('fields.form.namePlaceholder')}
              />
            </div>
            <div>
              <label htmlFor="registration-field-display-name" className="block text-sm font-medium text-muted">{t('fields.form.displayName')}</label>
              <input
                type="text"
                id="registration-field-display-name"
                value={form.displayName}
                onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                placeholder={t('fields.form.displayNamePlaceholder')}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-muted">{t('fields.form.type')}</label>
              <select
                value={form.type}
                onChange={(e) => setForm({ ...form, type: e.target.value })}
                className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
              >
                {FIELD_TYPES.map((type) => (
                  <option key={type} value={type}>{t(FIELD_TYPE_KEYS[type])}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-muted">{t('fields.form.placeholder')}</label>
              <input
                type="text"
                value={form.placeholder}
                onChange={(e) => setForm({ ...form, placeholder: e.target.value })}
                className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-muted">{t('fields.form.helpText')}</label>
              <input
                type="text"
                value={form.helpText}
                onChange={(e) => setForm({ ...form, helpText: e.target.value })}
                className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
              />
            </div>
            {form.type === 'select' && (
              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-muted">{t('fields.form.options')}</label>
                <input
                  type="text"
                  value={form.options}
                  onChange={(e) => setForm({ ...form, options: e.target.value })}
                  className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                  placeholder={t('fields.form.optionsPlaceholder')}
                />
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-muted">{t('fields.form.validationPattern')}</label>
              <input
                type="text"
                value={form.validationPattern}
                onChange={(e) => setForm({ ...form, validationPattern: e.target.value })}
                dir="ltr"
                className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
                placeholder={t('fields.form.validationPatternPlaceholder')}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-muted">{t('fields.form.defaultValue')}</label>
              <input
                type="text"
                value={form.defaultValue}
                onChange={(e) => setForm({ ...form, defaultValue: e.target.value })}
                className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-muted">{t('fields.form.sortOrder')}</label>
              <input
                type="number"
                value={form.sortOrder}
                onChange={(e) => setForm({ ...form, sortOrder: parseInt(e.target.value, 10) || 0 })}
                className="mt-1 block w-full px-3 py-2 border border-line-strong rounded-md shadow-sm focus:outline-none focus:ring-accent focus:border-accent"
              />
            </div>
            <div className="flex items-center">
              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.required}
                  onChange={(e) => setForm({ ...form, required: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ms-2 text-sm text-muted">{t('fields.form.required')}</span>
              </label>
            </div>
            <div className="flex items-center">
              <label className="flex items-center">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                  className="h-4 w-4 text-accent border-line-strong rounded focus:ring-accent"
                />
                <span className="ms-2 text-sm text-muted">{t('fields.form.enabled')}</span>
              </label>
            </div>
          </div>
          <div className="mt-4 flex justify-end space-x-3">
            <button
              onClick={() => { setShowCreate(false); setEditingField(null); resetForm(); }}
              className="px-4 py-2 border border-line-strong rounded-md text-muted hover:bg-hover"
            >
              {t('common:actions.cancel')}
            </button>
            <button
              onClick={() => editingField ? updateMutation.mutate() : createMutation.mutate()}
              disabled={!canWrite || createMutation.isPending || updateMutation.isPending}
              className="px-4 py-2 bg-accent text-white rounded-md hover:bg-accent-hover disabled:opacity-50"
            >
              {editingField ? t('fields.update') : t('common:actions.create')}
            </button>
          </div>
        </div>
      )}

      {fields && fields.length === 0 ? (
        <div className="bg-surface rounded-lg border border-line p-8 text-center">
          <svg className="mx-auto h-12 w-12 text-subtle" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
          </svg>
          <h3 className="mt-2 text-sm font-medium text-fg">{t('fields.empty')}</h3>
          <p className="mt-1 text-sm text-subtle">{t('fields.emptyHint')}</p>
        </div>
      ) : fields && (
        <div className="bg-surface shadow-sm rounded-lg border border-line overflow-hidden">
          <table className="min-w-full divide-y divide-line">
            <thead className="bg-sunken">
              <tr>
                <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">{t('fields.col.name')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">{t('fields.col.display')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">{t('fields.col.type')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">{t('fields.col.required')}</th>
                <th className="px-6 py-3 text-start text-xs font-medium text-subtle uppercase tracking-wider">{t('fields.col.enabled')}</th>
                <th className="px-6 py-3 text-end text-xs font-medium text-subtle uppercase tracking-wider">{t('fields.col.actions')}</th>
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
                    <div className="text-sm text-subtle">{field.displayName}</div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <span className="text-sm text-subtle">
                      {fieldTypeKey(field.type) ? t(fieldTypeKey(field.type)!) : field.type}
                    </span>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    {field.required ? (
                      <span className="text-sm text-danger">{t('common:status.yes')}</span>
                    ) : (
                      <span className="text-sm text-subtle">{t('common:status.no')}</span>
                    )}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    {field.enabled ? (
                      <span className="text-sm text-success">{t('common:status.yes')}</span>
                    ) : (
                      <span className="text-sm text-subtle">{t('common:status.no')}</span>
                    )}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-end text-sm font-medium">
                    {canWrite && (
                      <button
                        onClick={() => startEdit(field)}
                        className="text-accent hover:text-accent me-4"
                      >
                        {t('common:actions.edit')}
                      </button>
                    )}
                    {canWrite && (
                      <button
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
        onConfirm={() => deleteFieldId && deleteMutation.mutate(deleteFieldId)}
        title={t('fields.deleteTitle')}
        message={t('fields.deleteMessage')}
        confirmText={deleteMutation.isPending ? t('fields.deleting') : t('common:actions.delete')}
        confirmDisabled={deleteMutation.isPending}
      />
    </div>
  );
}