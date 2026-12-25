import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { useFormFeedback } from '../registration/useFormFeedback';
import { QueryState, Button, Ltr } from '../../components/ui';
import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getClientScopeById,
  updateClientScope,
  deleteClientScope,
  addMapper,
  updateMapper,
  deleteMapper,
} from '../../api/clientScopes';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import type { ProtocolMapper } from '../../types';
import {
  MAPPER_TARGETS,
  NEW_MAPPER_TARGETS,
  configWithTargets,
  configWithoutTargets,
  describeTargets,
  mapperTargetsOf,
  type MapperTargets,
} from '../../utils/mapperTargets';
import { useFormat, useT } from '../../i18n';

const DEFAULT_MAPPER_TYPE = 'oidc-usermodel-attribute-mapper';

/** Keycloak's group membership mapper: the groups claim. */
const GROUP_MEMBERSHIP_MAPPER = 'oidc-group-membership-mapper';
const ACR_AMR_MAPPER = 'oidc-acr-amr-mapper';

/** The mapper types the form offers. */
const MAPPER_TYPES = [
  'oidc-usermodel-attribute-mapper',
  'oidc-hardcoded-claim-mapper',
  'oidc-role-list-mapper',
  'oidc-usermodel-realm-role-mapper',
  ACR_AMR_MAPPER,
  'oidc-audience-mapper',
  'oidc-full-name-mapper',
  'oidc-organization-membership-mapper',
  GROUP_MEMBERSHIP_MAPPER,
];

/**
 * The config a new group membership mapper starts with, as the Keycloak
 * admin console fills it in: the `groups` claim, with full paths.
 */
const GROUP_MEMBERSHIP_CONFIG = JSON.stringify(
  { 'claim.name': 'groups', 'full.path': 'true' },
  null,
  2,
);

// Authentication claims in the tokens are always managed by the server.
function effectiveTargets(
  mapperType: string,
  targets: MapperTargets,
): MapperTargets {
  return mapperType === ACR_AMR_MAPPER
    ? { ...targets, access: false, id: false }
    : targets;
}

/** The add-mapper form, empty: a new mapper goes to all three outputs. */
function emptyMapperForm() {
  return {
    name: '',
    mapperType: DEFAULT_MAPPER_TYPE,
    targets: { ...NEW_MAPPER_TARGETS } as MapperTargets,
    config: '{}',
  };
}

export default function ClientScopeDetailPage() {
  const { t, rich } = useT('client-scopes');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const { name, scopeId } = useParams<{ name: string; scopeId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const notify = useNotify();

  const [form, setForm] = useState({ description: '' });
  const [mapperForm, setMapperForm] = useState(emptyMapperForm);
  const targetOptions =
    mapperForm.mapperType === ACR_AMR_MAPPER
      ? MAPPER_TARGETS.filter(({ target }) => target === 'userinfo')
      : MAPPER_TARGETS;
  // The mapper being edited in the form, or null when it adds a new one.
  const [editingMapper, setEditingMapper] = useState<ProtocolMapper | null>(
    null,
  );
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showDeleteMapperDialog, setShowDeleteMapperDialog] = useState(false);
  const [mapperToDelete, setMapperToDelete] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState('');

  const scopeQuery = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['clientScope', name, scopeId],
    queryFn: () => getClientScopeById(name!, scopeId!),
    enabled: !!name && !!scopeId,
  });
  const { data: scope } = scopeQuery;

  // Seed the editable form from fetched data when the loaded scope changes.
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededScope, setSeededScope] = useState<typeof scope>(undefined);
  if (scope && scope !== seededScope) {
    setSeededScope(scope);
    setForm({ description: scope.description || '' });
  }

  const updateMutation = useActionMutation({
    success: ['client-scopes', 'detail.updated'],
    mutationFn: (data: { description: string }) =>
      updateClientScope(name!, scopeId!, data),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['clientScope', name, scopeId],
      });
      queryClient.invalidateQueries({ queryKey: ['clientScopes', name] });
    },
  });

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteClientScope(name!, scopeId!),
    onSuccess: () => {
      notify('success', ['client-scopes', 'detail.deleted']);
      queryClient.invalidateQueries({ queryKey: ['clientScopes', name] });
      navigate(`/console/realms/${name}/client-scopes`);
    },
  });

  const addMapperMutation = useActionMutation({
    success: ['client-scopes', 'mappers.added'],
    mutationFn: (data: {
      name: string;
      mapperType: string;
      config: Record<string, unknown>;
    }) => addMapper(name!, scopeId!, data),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['clientScope', name, scopeId],
      });
      setMapperForm(emptyMapperForm());
    },
  });

  const updateMapperMutation = useActionMutation({
    success: ['client-scopes', 'mappers.updated'],
    mutationFn: (data: {
      id: string;
      name: string;
      config: Record<string, unknown>;
    }) =>
      updateMapper(name!, scopeId!, data.id, {
        name: data.name,
        config: data.config,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['clientScope', name, scopeId],
      });
      setEditingMapper(null);
      setMapperForm(emptyMapperForm());
    },
  });

  const deleteMapperMutation = useActionMutation({
    feedback: 'local',
    mutationFn: (mapperId: string) => deleteMapper(name!, scopeId!, mapperId),
    onSuccess: () => {
      notify('success', ['client-scopes', 'mappers.deleted']);
      queryClient.invalidateQueries({
        queryKey: ['clientScope', name, scopeId],
      });
      setShowDeleteMapperDialog(false);
      if (editingMapper?.id === mapperToDelete) cancelEditMapper();
      setMapperToDelete(null);
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (canWrite) updateMutation.mutate({ description: form.description });
  };

  const handleAddMapper = (e: FormEvent) => {
    e.preventDefault();
    if (!canWrite) return;
    setErrorMessage('');
    let rest: unknown;
    try {
      rest = JSON.parse(mapperForm.config);
    } catch {
      rest = undefined;
    }
    if (!rest || typeof rest !== 'object' || Array.isArray(rest)) {
      setErrorMessage(t('mappers.invalidJson'));
      document.getElementById('mapperConfig')?.focus();
      return;
    }
    // The three token switches come from the checkboxes; the JSON field
    // holds the rest of the config.
    const config = configWithTargets(
      rest as Record<string, unknown>,
      effectiveTargets(mapperForm.mapperType, mapperForm.targets),
    );
    if (editingMapper) {
      updateMapperMutation.mutate({
        id: editingMapper.id,
        name: mapperForm.name,
        config,
      });
    } else {
      addMapperMutation.mutate({
        name: mapperForm.name,
        mapperType: mapperForm.mapperType,
        config,
      });
    }
  };

  // A new group membership mapper starts with Keycloak's config, unless
  // something was already typed into the JSON field.
  const handleMapperTypeChange = (mapperType: string) => {
    const untouched =
      mapperForm.config.trim() === '{}' || mapperForm.config.trim() === '';
    setMapperForm({
      ...mapperForm,
      mapperType,
      config:
        !editingMapper && mapperType === GROUP_MEMBERSHIP_MAPPER && untouched
          ? GROUP_MEMBERSHIP_CONFIG
          : mapperForm.config,
    });
  };

  const handleEditMapper = (mapper: ProtocolMapper) => {
    setErrorMessage('');
    updateMapperMutation.reset();
    setEditingMapper(mapper);
    setMapperForm({
      name: mapper.name,
      mapperType: mapper.mapperType,
      targets: mapperTargetsOf(mapper.config),
      config: JSON.stringify(configWithoutTargets(mapper.config), null, 2),
    });
  };

  const cancelEditMapper = () => {
    setErrorMessage('');
    addMapperMutation.reset();
    setEditingMapper(null);
    setMapperForm(emptyMapperForm());
  };

  const setTarget = (target: keyof MapperTargets, on: boolean) =>
    setMapperForm({
      ...mapperForm,
      targets: { ...mapperForm.targets, [target]: on },
    });

  const handleDeleteMapper = (mapperId: string) => {
    setMapperToDelete(mapperId);
    setShowDeleteMapperDialog(true);
  };

  const mapperBusy =
    addMapperMutation.isPending || updateMapperMutation.isPending;
  const mapperFeedback = useFormFeedback(
    (editingMapper ? updateMapperMutation : addMapperMutation).error,
  );

  const feedback = useFormFeedback(updateMutation.error);
  return (
    <QueryState
      query={scopeQuery}
      loading={t('detail.loading')}
      failed={t('common:errors.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {scope && (
        <div className="space-y-6">
          {/* Header */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-bold text-fg">{scope.name}</h1>
              {scope.builtIn && (
                <span className="rounded-full bg-success-soft px-3 py-1 text-xs font-medium text-success-fg">
                  {t('detail.builtIn')}
                </span>
              )}
            </div>
            {canWrite && (
              <button
                onClick={() => setShowDeleteDialog(true)}
                disabled={scope.builtIn}
                className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft disabled:opacity-50"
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
            <form
              id={feedback.id}
              onSubmit={handleSubmit}
              className="space-y-4"
            >
              <div>
                <label
                  htmlFor="name"
                  className="block text-sm font-medium text-muted"
                >
                  {t('detail.name')}
                </label>
                <input
                  type="text"
                  id="name"
                  dir="ltr"
                  readOnly
                  value={scope.name}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none disabled:opacity-50"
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
              <div className="text-sm text-muted">
                {t('create.protocol')} <Ltr>{scope.protocol}</Ltr>
              </div>
              {feedback.message}
              {!canWrite && (
                <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
              )}
              <div>
                <Button
                  type="submit"
                  loading={updateMutation.isPending}
                  disabled={!canWrite}
                >
                  {t('common:actions.save')}
                </Button>
              </div>
            </form>
          </div>

          {/* Protocol Mappers Section */}
          <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-fg">
              {t('mappers.title')}
            </h2>

            {/* Existing Mappers Table */}
            {scope.protocolMappers && scope.protocolMappers.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-line">
                  <thead className="bg-sunken">
                    <tr>
                      <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                        {t('mappers.columns.name')}
                      </th>
                      <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                        {t('mappers.columns.type')}
                      </th>
                      <th className="px-6 py-3 text-start text-xs font-medium uppercase tracking-wider text-subtle">
                        {t('mappers.columns.addedTo')}
                      </th>
                      <th className="px-6 py-3 text-end text-xs font-medium uppercase tracking-wider text-subtle">
                        {t('mappers.columns.actions')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line bg-surface">
                    {scope.protocolMappers.map((mapper) => (
                      <tr key={mapper.id}>
                        <td className="whitespace-nowrap px-6 py-4 text-sm text-fg">
                          {mapper.name}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                          <Ltr>{mapper.mapperType}</Ltr>
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                          {describeTargets(
                            effectiveTargets(
                              mapper.mapperType,
                              mapperTargetsOf(mapper.config),
                            ),
                            t,
                            (items) => format.list(items, 'unit'),
                          )}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-end text-sm">
                          {canWrite && (
                            <>
                              <button
                                disabled={mapperBusy}
                                onClick={() => handleEditMapper(mapper)}
                                className="me-4 text-accent hover:text-accent-hover"
                                aria-label={t('mappers.editAria', {
                                  name: mapper.name,
                                })}
                              >
                                {t('common:actions.edit')}
                              </button>
                              <button
                                disabled={mapperBusy}
                                onClick={() => handleDeleteMapper(mapper.id)}
                                className="text-danger hover:text-danger-fg"
                              >
                                {t('common:actions.delete')}
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-subtle">{t('mappers.empty')}</p>
            )}

            {/* Add Mapper Form */}
            <div className="border-t border-line pt-4">
              <h3 className="mb-4 text-base font-medium text-fg">
                {editingMapper
                  ? t('mappers.editTitle', { name: editingMapper.name })
                  : t('mappers.addTitle')}
              </h3>
              <p className="text-sm text-subtle">
                {t('detail.protocolHint')}{' '}
                <Ltr>{editingMapper?.protocol ?? 'openid-connect'}</Ltr>
              </p>
              <form
                id={mapperFeedback.id}
                onSubmit={handleAddMapper}
                className="space-y-4"
              >
                <div>
                  <label
                    htmlFor="mapperName"
                    className="block text-sm font-medium text-muted"
                  >
                    {t('mappers.name')}
                  </label>
                  <input
                    type="text"
                    id="mapperName"
                    {...mapperFeedback.field('name')}
                    value={mapperForm.name}
                    onChange={(e) =>
                      setMapperForm({ ...mapperForm, name: e.target.value })
                    }
                    required
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="mapperType"
                    className="block text-sm font-medium text-muted"
                  >
                    {t('mappers.type')}
                  </label>
                  <select
                    id="mapperType"
                    dir="ltr"
                    {...mapperFeedback.field('mapperType')}
                    value={mapperForm.mapperType}
                    disabled={!!editingMapper}
                    onChange={(e) => handleMapperTypeChange(e.target.value)}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  >
                    {MAPPER_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ))}
                    {/* A stored mapper of another type keeps it while edited. */}
                    {editingMapper &&
                      !MAPPER_TYPES.includes(editingMapper.mapperType) && (
                        <option value={editingMapper.mapperType}>
                          {editingMapper.mapperType}
                        </option>
                      )}
                  </select>
                  {mapperForm.mapperType === GROUP_MEMBERSHIP_MAPPER && (
                    <p className="mt-1 text-xs text-subtle">
                      {rich('mappers.groupMembershipHint', {
                        claimName: <code>claim.name</code>,
                        fullPath: <code>full.path</code>,
                        introspection: <code>introspection.token.claim</code>,
                      })}
                    </p>
                  )}
                </div>
                <fieldset>
                  <legend className="block text-sm font-medium text-muted">
                    {t('mappers.tokenClaims')}
                  </legend>
                  <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
                    {targetOptions.map(({ target, key, labelKey }) => (
                      <label
                        key={key}
                        className="flex items-center gap-2 text-sm text-fg"
                      >
                        <input
                          type="checkbox"
                          checked={mapperForm.targets[target]}
                          onChange={(e) => setTarget(target, e.target.checked)}
                          className="rounded border-line-strong"
                        />
                        {t(labelKey)}
                      </label>
                    ))}
                  </div>
                  <p className="mt-1 text-xs text-subtle">
                    {rich('mappers.tokenClaimsHint', {
                      access: <code>access.token.claim</code>,
                      id: <code>id.token.claim</code>,
                      userinfo: <code>userinfo.token.claim</code>,
                    })}
                  </p>
                </fieldset>
                <div>
                  <label
                    htmlFor="mapperConfig"
                    className="block text-sm font-medium text-muted"
                  >
                    {t('mappers.config')}
                  </label>
                  <textarea
                    id="mapperConfig"
                    dir="ltr"
                    {...(errorMessage
                      ? {
                          'aria-invalid': true,
                          'aria-describedby': 'mapper-config-error',
                        }
                      : mapperFeedback.field('config'))}
                    value={mapperForm.config}
                    onChange={(e) =>
                      setMapperForm({ ...mapperForm, config: e.target.value })
                    }
                    rows={4}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm font-mono shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                </div>
                {errorMessage ? (
                  <p
                    id="mapper-config-error"
                    role="alert"
                    className="text-danger-fg"
                  >
                    {errorMessage}
                  </p>
                ) : (
                  mapperFeedback.message
                )}
                <div>
                  <Button
                    type="submit"
                    loading={mapperBusy}
                    disabled={!canWrite}
                  >
                    {editingMapper ? t('mappers.save') : t('mappers.add')}
                  </Button>
                  {editingMapper && (
                    <button
                      type="button"
                      disabled={mapperBusy}
                      onClick={cancelEditMapper}
                      className="ms-3 rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-sunken"
                    >
                      {t('common:actions.cancel')}
                    </button>
                  )}
                </div>
              </form>
            </div>
          </div>

          {/* Delete Client Scope Confirmation Dialog */}
          <ConfirmDialog
            isOpen={showDeleteDialog}
            title={t('detail.deleteTitle')}
            message={t('detail.deleteMessage', { name: scope.name })}
            onConfirm={() => deleteMutation.mutateAsync()}
            onClose={() => setShowDeleteDialog(false)}
          />

          {/* Delete Mapper Confirmation Dialog */}
          <ConfirmDialog
            isOpen={showDeleteMapperDialog}
            title={t('mappers.deleteTitle')}
            message={t('mappers.deleteMessage')}
            onConfirm={() => deleteMapperMutation.mutateAsync(mapperToDelete!)}
            onClose={() => {
              setShowDeleteMapperDialog(false);
              setMapperToDelete(null);
            }}
          />
        </div>
      )}
    </QueryState>
  );
}
