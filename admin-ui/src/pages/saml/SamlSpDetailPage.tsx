import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getSamlSp,
  updateSamlSp,
  deleteSamlSp,
} from '../../api/samlServiceProviders';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { getErrorMessage } from '../../utils/getErrorMessage';
import SamlSpAttributes from './SamlSpAttributes';
import SamlSpMetadataImport from './SamlSpMetadataImport';
import SamlSpSettingsFields from './SamlSpSettingsFields';
import {
  samlAttributesFormFrom,
  samlAttributesFromForm,
} from './samlAttributesForm';
import {
  applySpMetadata,
  emptySamlSpForm,
  samlSpFormFrom,
  samlSpPayloadFromForm,
} from './samlSpForm';

export default function SamlSpDetailPage() {
  const canWrite = useCanWriteRealm();
  const { name, id } = useParams<{ name: string; id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showDelete, setShowDelete] = useState(false);
  const [showImport, setShowImport] = useState(false);

  const { data: sp, isLoading } = useQuery({
    queryKey: ['saml-service-provider', name, id],
    queryFn: () => getSamlSp(name!, id!),
    enabled: !!name && !!id,
  });

  const [form, setForm] = useState(emptySamlSpForm);
  const [attributesForm, setAttributesForm] = useState(() =>
    samlAttributesFormFrom(undefined),
  );

  // Seed the editable form from fetched data when the loaded SP changes.
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededSp, setSeededSp] = useState(sp);
  if (sp && sp !== seededSp) {
    setSeededSp(sp);
    setForm(samlSpFormFrom(sp));
    setAttributesForm(samlAttributesFormFrom(sp.attributeStatements));
  }

  const updateMutation = useMutation({
    mutationFn: () =>
      updateSamlSp(name!, id!, {
        ...samlSpPayloadFromForm(form),
        attributeStatements: samlAttributesFromForm(
          attributesForm,
          sp?.attributeStatements,
        ),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['saml-service-provider', name, id] });
      queryClient.invalidateQueries({ queryKey: ['saml-service-providers', name] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteSamlSp(name!, id!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['saml-service-providers', name] });
      navigate(`/console/realms/${name}/saml-providers`);
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    updateMutation.mutate();
  }

  const set = (field: 'name' | 'entityId' | 'enabled', value: string | boolean) =>
    setForm((f) => ({ ...f, [field]: value }));

  if (isLoading) {
    return <div className="text-subtle">Loading service provider...</div>;
  }

  if (!sp) {
    return <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">SAML service provider not found.</div>;
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{sp.name}</h1>
          <p className="mt-1 text-sm text-subtle">{sp.entityId}</p>
        </div>
        {canWrite && (
          <button
            onClick={() => setShowDelete(true)}
            className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
          >
            Delete
          </button>
        )}
      </div>

      <form onSubmit={handleSubmit} className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
        {/* General */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-fg">General</h2>
            {canWrite && (
              <button
                type="button"
                onClick={() => setShowImport((v) => !v)}
                aria-expanded={showImport}
                className="rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover"
              >
                Update from metadata
              </button>
            )}
          </div>

          {showImport && (
            <div className="rounded-md border border-line bg-sunken/40 p-4">
              <SamlSpMetadataImport
                realmName={name!}
                title="Update from SP metadata"
                onImport={(fields) => setForm((f) => applySpMetadata(f, fields))}
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-saml-name" className="mb-1.5 block text-sm font-medium text-muted">Name *</label>
              <input
                id="field-saml-name"
                type="text"
                required
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div className="flex items-end gap-2 pb-1">
              <input
                type="checkbox"
                id="enabled"
                checked={form.enabled}
                onChange={(e) => set('enabled', e.target.checked)}
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label htmlFor="enabled" className="text-sm font-medium text-muted">
                Enabled
              </label>
            </div>
          </div>

          <div>
            <label htmlFor="field-saml-entityId" className="mb-1.5 block text-sm font-medium text-muted">Entity ID *</label>
            <input
              id="field-saml-entityId"
              type="text"
              required
              value={form.entityId}
              onChange={(e) => set('entityId', e.target.value)}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
        </div>

        <SamlSpSettingsFields realmName={name!} form={form} onChange={setForm} />

        <SamlSpAttributes form={attributesForm} onChange={setAttributesForm} />

        {updateMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            SAML service provider updated successfully.
          </div>
        )}
        {updateMutation.isError && (
          <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {getErrorMessage(updateMutation.error, 'Failed to update SAML service provider.')}
          </div>
        )}

        {!canWrite && (
          <p className="text-xs text-subtle">Read-only: your admin role can't change this realm.</p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <button
            type="submit"
            disabled={!canWrite || updateMutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>

      <ConfirmDialog
        isOpen={showDelete}
        title="Delete SAML Service Provider"
        message={`Are you sure you want to delete SAML service provider "${sp.name}"?`}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDelete(false)}
      />
    </div>
  );
}
