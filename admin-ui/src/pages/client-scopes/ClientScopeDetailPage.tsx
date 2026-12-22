import { useState, type FormEvent } from 'react'
import { useParams, useNavigate } from 'react-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  getClientScopeById,
  updateClientScope,
  deleteClientScope,
  addMapper,
  updateMapper,
  deleteMapper
} from '../../api/clientScopes'
import ConfirmDialog from '../../components/ConfirmDialog'
import { getErrorMessage } from '../../utils/getErrorMessage'
import { useCanWriteRealm } from '../../hooks/usePermissions'
import type { ProtocolMapper } from '../../types'
import {
  MAPPER_TARGETS,
  NEW_MAPPER_TARGETS,
  configWithTargets,
  configWithoutTargets,
  describeTargets,
  mapperTargetsOf,
  type MapperTargets
} from '../../utils/mapperTargets'
import { useFormat, useT } from '../../i18n'
import { Ltr } from '../../components/ui'

const DEFAULT_MAPPER_TYPE = 'oidc-usermodel-attribute-mapper'

/** Keycloak's group membership mapper: the groups claim. */
const GROUP_MEMBERSHIP_MAPPER = 'oidc-group-membership-mapper'
const ACR_AMR_MAPPER = 'oidc-acr-amr-mapper'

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
  GROUP_MEMBERSHIP_MAPPER
]

/**
 * The config a new group membership mapper starts with, as the Keycloak
 * admin console fills it in: the `groups` claim, with full paths.
 */
const GROUP_MEMBERSHIP_CONFIG = JSON.stringify({ 'claim.name': 'groups', 'full.path': 'true' }, null, 2)

// Authentication claims in the tokens are always managed by the server.
function effectiveTargets(mapperType: string, targets: MapperTargets): MapperTargets {
  return mapperType === ACR_AMR_MAPPER ? { ...targets, access: false, id: false } : targets
}

/** The add-mapper form, empty: a new mapper goes to all three outputs. */
function emptyMapperForm() {
  return {
    name: '',
    mapperType: DEFAULT_MAPPER_TYPE,
    targets: { ...NEW_MAPPER_TARGETS } as MapperTargets,
    config: '{}'
  }
}

export default function ClientScopeDetailPage() {
  const { t, rich } = useT('client-scopes')
  const format = useFormat()
  const canWrite = useCanWriteRealm()
  const { name, scopeId } = useParams<{ name: string; scopeId: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [form, setForm] = useState({ description: '' })
  const [mapperForm, setMapperForm] = useState(emptyMapperForm)
  const targetOptions = mapperForm.mapperType === ACR_AMR_MAPPER
    ? MAPPER_TARGETS.filter(({ target }) => target === 'userinfo')
    : MAPPER_TARGETS
  // The mapper being edited in the form, or null when it adds a new one.
  const [editingMapper, setEditingMapper] = useState<ProtocolMapper | null>(null)
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [showDeleteMapperDialog, setShowDeleteMapperDialog] = useState(false)
  const [mapperToDelete, setMapperToDelete] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')

  const { data: scope, isLoading } = useQuery({
    queryKey: ['clientScope', name, scopeId],
    queryFn: () => getClientScopeById(name!, scopeId!),
    enabled: !!name && !!scopeId
  })

  // Seed the editable form from fetched data when the loaded scope changes.
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededScope, setSeededScope] = useState(scope)
  if (scope && scope !== seededScope) {
    setSeededScope(scope)
    setForm({ description: scope.description || '' })
  }

  const updateMutation = useMutation({
    mutationFn: (data: { description: string }) =>
      updateClientScope(name!, scopeId!, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clientScope', name, scopeId] })
      queryClient.invalidateQueries({ queryKey: ['clientScopes', name] })
      setSuccessMessage(t('detail.updated'))
      setErrorMessage('')
      setTimeout(() => setSuccessMessage(''), 3000)
    },
    onError: (error: Error) => {
      setErrorMessage(getErrorMessage(error, t('detail.updateFailed')))
      setSuccessMessage('')
    }
  })

  const deleteMutation = useMutation({
    mutationFn: () => deleteClientScope(name!, scopeId!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clientScopes', name] })
      navigate(`/console/realms/${name}/client-scopes`)
    },
    onError: (error: Error) => {
      setErrorMessage(getErrorMessage(error, t('detail.deleteFailed')))
      setSuccessMessage('')
      setShowDeleteDialog(false)
    }
  })

  const addMapperMutation = useMutation({
    mutationFn: (data: { name: string; mapperType: string; config: Record<string, unknown> }) =>
      addMapper(name!, scopeId!, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clientScope', name, scopeId] })
      setMapperForm(emptyMapperForm())
      setSuccessMessage(t('mappers.added'))
      setErrorMessage('')
      setTimeout(() => setSuccessMessage(''), 3000)
    },
    onError: (error: Error) => {
      setErrorMessage(getErrorMessage(error, t('mappers.addFailed')))
      setSuccessMessage('')
    }
  })

  const updateMapperMutation = useMutation({
    mutationFn: (data: { id: string; name: string; config: Record<string, unknown> }) =>
      updateMapper(name!, scopeId!, data.id, { name: data.name, config: data.config }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clientScope', name, scopeId] })
      setEditingMapper(null)
      setMapperForm(emptyMapperForm())
      setSuccessMessage(t('mappers.updated'))
      setErrorMessage('')
      setTimeout(() => setSuccessMessage(''), 3000)
    },
    onError: (error: Error) => {
      setErrorMessage(getErrorMessage(error, t('mappers.updateFailed')))
      setSuccessMessage('')
    }
  })

  const deleteMapperMutation = useMutation({
    mutationFn: (mapperId: string) => deleteMapper(name!, scopeId!, mapperId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clientScope', name, scopeId] })
      setSuccessMessage(t('mappers.deleted'))
      setErrorMessage('')
      setShowDeleteMapperDialog(false)
      setMapperToDelete(null)
      setTimeout(() => setSuccessMessage(''), 3000)
    },
    onError: (error: Error) => {
      setErrorMessage(getErrorMessage(error, t('mappers.deleteFailed')))
      setSuccessMessage('')
      setShowDeleteMapperDialog(false)
      setMapperToDelete(null)
    }
  })

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    updateMutation.mutate({ description: form.description })
  }

  const handleAddMapper = (e: FormEvent) => {
    e.preventDefault()
    let rest: unknown
    try {
      rest = JSON.parse(mapperForm.config)
    } catch {
      rest = undefined
    }
    if (!rest || typeof rest !== 'object' || Array.isArray(rest)) {
      setErrorMessage(t('mappers.invalidJson'))
      setSuccessMessage('')
      return
    }
    // The three token switches come from the checkboxes; the JSON field
    // holds the rest of the config.
    const config = configWithTargets(
      rest as Record<string, unknown>,
      effectiveTargets(mapperForm.mapperType, mapperForm.targets)
    )
    if (editingMapper) {
      updateMapperMutation.mutate({ id: editingMapper.id, name: mapperForm.name, config })
    } else {
      addMapperMutation.mutate({
        name: mapperForm.name,
        mapperType: mapperForm.mapperType,
        config
      })
    }
  }

  // A new group membership mapper starts with Keycloak's config, unless
  // something was already typed into the JSON field.
  const handleMapperTypeChange = (mapperType: string) => {
    const untouched = mapperForm.config.trim() === '{}' || mapperForm.config.trim() === ''
    setMapperForm({
      ...mapperForm,
      mapperType,
      config:
        !editingMapper && mapperType === GROUP_MEMBERSHIP_MAPPER && untouched
          ? GROUP_MEMBERSHIP_CONFIG
          : mapperForm.config
    })
  }

  const handleEditMapper = (mapper: ProtocolMapper) => {
    setEditingMapper(mapper)
    setMapperForm({
      name: mapper.name,
      mapperType: mapper.mapperType,
      targets: mapperTargetsOf(mapper.config),
      config: JSON.stringify(configWithoutTargets(mapper.config), null, 2)
    })
  }

  const cancelEditMapper = () => {
    setEditingMapper(null)
    setMapperForm(emptyMapperForm())
  }

  const setTarget = (target: keyof MapperTargets, on: boolean) =>
    setMapperForm({ ...mapperForm, targets: { ...mapperForm.targets, [target]: on } })

  const handleDeleteMapper = (mapperId: string) => {
    setMapperToDelete(mapperId)
    setShowDeleteMapperDialog(true)
  }

  const confirmDeleteMapper = () => {
    if (mapperToDelete) {
      deleteMapperMutation.mutate(mapperToDelete)
    }
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">{t('detail.loading')}</div>
      </div>
    )
  }

  if (!scope) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">{t('detail.notFound')}</div>
      </div>
    )
  }

  return (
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

      {/* Success/Error Messages */}
      {successMessage && (
        <div className="rounded-md bg-success-soft p-4">
          <p className="text-sm text-success-fg">{successMessage}</p>
        </div>
      )}
      {errorMessage && (
        <div className="rounded-md bg-danger-soft p-4">
          <p className="text-sm text-danger-fg">{errorMessage}</p>
        </div>
      )}

      {/* Settings Form */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('detail.settings')}</h2>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="name" className="block text-sm font-medium text-muted">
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
            <label htmlFor="description" className="block text-sm font-medium text-muted">
              {t('detail.description')}
            </label>
            <textarea
              id="description"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              rows={3}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
          {!canWrite && (
            <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
          )}
          <div>
            <button
              type="submit"
              disabled={!canWrite || updateMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {updateMutation.isPending ? t('detail.saving') : t('common:actions.save')}
            </button>
          </div>
        </form>
      </div>

      {/* Protocol Mappers Section */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">{t('mappers.title')}</h2>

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
                        effectiveTargets(mapper.mapperType, mapperTargetsOf(mapper.config)),
                        t,
                        (items) => format.list(items, 'unit')
                      )}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-end text-sm">
                      {canWrite && (
                        <>
                          <button
                            onClick={() => handleEditMapper(mapper)}
                            className="me-4 text-accent hover:text-accent-hover"
                            aria-label={t('mappers.editAria', { name: mapper.name })}
                          >
                            {t('common:actions.edit')}
                          </button>
                          <button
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
            {editingMapper ? t('mappers.editTitle', { name: editingMapper.name }) : t('mappers.addTitle')}
          </h3>
          <form onSubmit={handleAddMapper} className="space-y-4">
            <div>
              <label htmlFor="mapperName" className="block text-sm font-medium text-muted">
                {t('mappers.name')}
              </label>
              <input
                type="text"
                id="mapperName"
                value={mapperForm.name}
                onChange={(e) => setMapperForm({ ...mapperForm, name: e.target.value })}
                required
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="mapperType" className="block text-sm font-medium text-muted">
                {t('mappers.type')}
              </label>
              <select
                id="mapperType"
                dir="ltr"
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
                {editingMapper && !MAPPER_TYPES.includes(editingMapper.mapperType) && (
                  <option value={editingMapper.mapperType}>{editingMapper.mapperType}</option>
                )}
              </select>
              {mapperForm.mapperType === GROUP_MEMBERSHIP_MAPPER && (
                <p className="mt-1 text-xs text-subtle">
                  {rich('mappers.groupMembershipHint', {
                    claimName: <code>claim.name</code>,
                    fullPath: <code>full.path</code>,
                    introspection: <code>introspection.token.claim</code>
                  })}
                </p>
              )}
            </div>
            <fieldset>
              <legend className="block text-sm font-medium text-muted">{t('mappers.tokenClaims')}</legend>
              <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
                {targetOptions.map(({ target, key, labelKey }) => (
                  <label key={key} className="flex items-center gap-2 text-sm text-fg">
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
                  userinfo: <code>userinfo.token.claim</code>
                })}
              </p>
            </fieldset>
            <div>
              <label htmlFor="mapperConfig" className="block text-sm font-medium text-muted">
                {t('mappers.config')}
              </label>
              <textarea
                id="mapperConfig"
                dir="ltr"
                value={mapperForm.config}
                onChange={(e) => setMapperForm({ ...mapperForm, config: e.target.value })}
                rows={4}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm font-mono shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <button
                type="submit"
                disabled={!canWrite || addMapperMutation.isPending || updateMapperMutation.isPending}
                className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {editingMapper
                  ? updateMapperMutation.isPending
                    ? t('mappers.saving')
                    : t('mappers.save')
                  : addMapperMutation.isPending
                    ? t('mappers.adding')
                    : t('mappers.add')}
              </button>
              {editingMapper && (
                <button
                  type="button"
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
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDeleteDialog(false)}
      />

      {/* Delete Mapper Confirmation Dialog */}
      <ConfirmDialog
        isOpen={showDeleteMapperDialog}
        title={t('mappers.deleteTitle')}
        message={t('mappers.deleteMessage')}
        onConfirm={confirmDeleteMapper}
        onCancel={() => {
          setShowDeleteMapperDialog(false)
          setMapperToDelete(null)
        }}
      />
    </div>
  )
}
