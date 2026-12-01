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

const DEFAULT_MAPPER_TYPE = 'oidc-usermodel-attribute-mapper'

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
  const canWrite = useCanWriteRealm()
  const { name, scopeId } = useParams<{ name: string; scopeId: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [form, setForm] = useState({ name: '', description: '' })
  const [mapperForm, setMapperForm] = useState(emptyMapperForm)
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
    setForm({ name: scope.name, description: scope.description || '' })
  }

  const updateMutation = useMutation({
    mutationFn: (data: { name: string; description: string }) =>
      updateClientScope(name!, scopeId!, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clientScope', name, scopeId] })
      queryClient.invalidateQueries({ queryKey: ['clientScopes', name] })
      setSuccessMessage('Client scope updated successfully')
      setErrorMessage('')
      setTimeout(() => setSuccessMessage(''), 3000)
    },
    onError: (error: Error) => {
      setErrorMessage(error.message || 'Failed to update client scope')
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
      setErrorMessage(error.message || 'Failed to delete client scope')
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
      setSuccessMessage('Mapper added successfully')
      setErrorMessage('')
      setTimeout(() => setSuccessMessage(''), 3000)
    },
    onError: (error: Error) => {
      setErrorMessage(error.message || 'Failed to add mapper')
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
      setSuccessMessage('Mapper updated successfully')
      setErrorMessage('')
      setTimeout(() => setSuccessMessage(''), 3000)
    },
    onError: (error: Error) => {
      setErrorMessage(error.message || 'Failed to update mapper')
      setSuccessMessage('')
    }
  })

  const deleteMapperMutation = useMutation({
    mutationFn: (mapperId: string) => deleteMapper(name!, scopeId!, mapperId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clientScope', name, scopeId] })
      setSuccessMessage('Mapper deleted successfully')
      setErrorMessage('')
      setShowDeleteMapperDialog(false)
      setMapperToDelete(null)
      setTimeout(() => setSuccessMessage(''), 3000)
    },
    onError: (error: Error) => {
      setErrorMessage(error.message || 'Failed to delete mapper')
      setSuccessMessage('')
      setShowDeleteMapperDialog(false)
      setMapperToDelete(null)
    }
  })

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    updateMutation.mutate({ name: form.name, description: form.description })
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
      setErrorMessage('Invalid JSON in config field')
      setSuccessMessage('')
      return
    }
    // The three token switches come from the checkboxes; the JSON field
    // holds the rest of the config.
    const config = configWithTargets(rest as Record<string, unknown>, mapperForm.targets)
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
        <div className="text-subtle">Loading...</div>
      </div>
    )
  }

  if (!scope) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">Client scope not found</div>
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
              Built-in
            </span>
          )}
        </div>
        {canWrite && (
          <button
            onClick={() => setShowDeleteDialog(true)}
            disabled={scope.builtIn}
            className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft disabled:opacity-50"
          >
            Delete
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
        <h2 className="text-lg font-semibold text-fg">Settings</h2>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="name" className="block text-sm font-medium text-muted">
              Name
            </label>
            <input
              type="text"
              id="name"
              disabled={scope.builtIn}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none disabled:opacity-50"
            />
          </div>
          <div>
            <label htmlFor="description" className="block text-sm font-medium text-muted">
              Description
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
            <p className="text-xs text-subtle">Read-only: your admin role can't change this realm.</p>
          )}
          <div>
            <button
              type="submit"
              disabled={!canWrite || updateMutation.isPending}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {updateMutation.isPending ? 'Saving...' : 'Save'}
            </button>
          </div>
        </form>
      </div>

      {/* Protocol Mappers Section */}
      <div className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-fg">Protocol Mappers</h2>

        {/* Existing Mappers Table */}
        {scope.protocolMappers && scope.protocolMappers.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-line">
              <thead className="bg-sunken">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                    Name
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                    Type
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-subtle">
                    Added to
                  </th>
                  <th className="px-6 py-3 text-right text-xs font-medium uppercase tracking-wider text-subtle">
                    Actions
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
                      {mapper.mapperType}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-subtle">
                      {describeTargets(mapperTargetsOf(mapper.config))}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-right text-sm">
                      {canWrite && (
                        <>
                          <button
                            onClick={() => handleEditMapper(mapper)}
                            className="mr-4 text-accent hover:text-accent-hover"
                            aria-label={`Edit mapper ${mapper.name}`}
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => handleDeleteMapper(mapper.id)}
                            className="text-danger hover:text-danger-fg"
                          >
                            Delete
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
          <p className="text-sm text-subtle">No protocol mappers configured</p>
        )}

        {/* Add Mapper Form */}
        <div className="border-t border-line pt-4">
          <h3 className="mb-4 text-base font-medium text-fg">
            {editingMapper ? `Edit Mapper "${editingMapper.name}"` : 'Add Mapper'}
          </h3>
          <form onSubmit={handleAddMapper} className="space-y-4">
            <div>
              <label htmlFor="mapperName" className="block text-sm font-medium text-muted">
                Name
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
                Mapper Type
              </label>
              <select
                id="mapperType"
                value={mapperForm.mapperType}
                disabled={!!editingMapper}
                onChange={(e) => setMapperForm({ ...mapperForm, mapperType: e.target.value })}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="oidc-usermodel-attribute-mapper">oidc-usermodel-attribute-mapper</option>
                <option value="oidc-hardcoded-claim-mapper">oidc-hardcoded-claim-mapper</option>
                <option value="oidc-role-list-mapper">oidc-role-list-mapper</option>
                <option value="oidc-audience-mapper">oidc-audience-mapper</option>
                <option value="oidc-full-name-mapper">oidc-full-name-mapper</option>
                <option value="oidc-organization-membership-mapper">oidc-organization-membership-mapper</option>
                {/* A stored mapper of another type keeps it while edited. */}
                {editingMapper &&
                  ![
                    'oidc-usermodel-attribute-mapper',
                    'oidc-hardcoded-claim-mapper',
                    'oidc-role-list-mapper',
                    'oidc-audience-mapper',
                    'oidc-full-name-mapper',
                    'oidc-organization-membership-mapper'
                  ].includes(editingMapper.mapperType) && (
                    <option value={editingMapper.mapperType}>{editingMapper.mapperType}</option>
                  )}
              </select>
            </div>
            <fieldset>
              <legend className="block text-sm font-medium text-muted">Token claims</legend>
              <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
                {MAPPER_TARGETS.map(({ target, key, label }) => (
                  <label key={key} className="flex items-center gap-2 text-sm text-fg">
                    <input
                      type="checkbox"
                      checked={mapperForm.targets[target]}
                      onChange={(e) => setTarget(target, e.target.checked)}
                      className="rounded border-line-strong"
                    />
                    {label}
                  </label>
                ))}
              </div>
              <p className="mt-1 text-xs text-subtle">
                Sets <code>access.token.claim</code>, <code>id.token.claim</code> and{' '}
                <code>userinfo.token.claim</code> in the mapper&apos;s config.
              </p>
            </fieldset>
            <div>
              <label htmlFor="mapperConfig" className="block text-sm font-medium text-muted">
                Config (JSON, without the token claim switches)
              </label>
              <textarea
                id="mapperConfig"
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
                    ? 'Saving...'
                    : 'Save Mapper'
                  : addMapperMutation.isPending
                    ? 'Adding...'
                    : 'Add Mapper'}
              </button>
              {editingMapper && (
                <button
                  type="button"
                  onClick={cancelEditMapper}
                  className="ml-3 rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-sunken"
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        </div>
      </div>

      {/* Delete Client Scope Confirmation Dialog */}
      <ConfirmDialog
        isOpen={showDeleteDialog}
        title="Delete Client Scope"
        message={`Are you sure you want to delete the client scope "${scope.name}"? This action cannot be undone.`}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDeleteDialog(false)}
      />

      {/* Delete Mapper Confirmation Dialog */}
      <ConfirmDialog
        isOpen={showDeleteMapperDialog}
        title="Delete Mapper"
        message="Are you sure you want to delete this mapper? This action cannot be undone."
        onConfirm={confirmDeleteMapper}
        onCancel={() => {
          setShowDeleteMapperDialog(false)
          setMapperToDelete(null)
        }}
      />
    </div>
  )
}
