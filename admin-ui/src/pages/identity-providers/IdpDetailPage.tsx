import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getIdentityProvider,
  updateIdentityProvider,
  deleteIdentityProvider,
} from '../../api/identityProviders';
import ConfirmDialog from '../../components/ConfirmDialog';
import PasswordInput from '../../components/PasswordInput';
import { Ltr } from '../../components/ui';
import { useT } from '../../i18n';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import SamlIdpFields from './SamlIdpFields';
import IdpMappers from './IdpMappers';
import {
  emptySamlForm,
  previewSpEndpoints,
  samlConfigFromForm,
  samlFormFromConfig,
} from './samlForm';
import { getErrorMessage } from '../../utils/getErrorMessage';

export default function IdpDetailPage() {
  const { t, rich } = useT('identity-providers');
  const canWrite = useCanWriteRealm();
  const { name, alias } = useParams<{ name: string; alias: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showDelete, setShowDelete] = useState(false);

  const { data: idp, isLoading } = useQuery({
    queryKey: ['identity-provider', name, alias],
    queryFn: () => getIdentityProvider(name!, alias!),
    enabled: !!name && !!alias,
  });

  const [form, setForm] = useState({
    displayName: '',
    providerType: 'oidc',
    clientId: '',
    clientSecret: '',
    authorizationUrl: '',
    tokenUrl: '',
    userinfoUrl: '',
    jwksUrl: '',
    issuer: '',
    defaultScopes: '',
    enabled: true,
    trustEmail: false,
    linkOnly: false,
    syncUserProfile: true,
  });
  const [samlForm, setSamlForm] = useState(emptySamlForm);
  const isSaml = form.providerType === 'saml';

  // Seed the editable form from fetched data when the loaded IdP changes.
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededIdp, setSeededIdp] = useState(idp);
  if (idp && idp !== seededIdp) {
    setSeededIdp(idp);
    setForm({
      displayName: idp.displayName ?? '',
      providerType: idp.providerType.toLowerCase(),
      clientId: idp.clientId,
      clientSecret: idp.clientSecret,
      authorizationUrl: idp.authorizationUrl,
      tokenUrl: idp.tokenUrl,
      userinfoUrl: idp.userinfoUrl ?? '',
      jwksUrl: idp.jwksUrl ?? '',
      issuer: idp.issuer ?? '',
      defaultScopes: idp.defaultScopes,
      enabled: idp.enabled,
      trustEmail: idp.trustEmail,
      linkOnly: idp.linkOnly,
      syncUserProfile: idp.syncUserProfile,
    });
    setSamlForm(samlFormFromConfig(idp.samlConfig));
  }

  const updateMutation = useMutation({
    mutationFn: () =>
      isSaml
        ? updateIdentityProvider(name!, alias!, {
            displayName: form.displayName || undefined,
            providerType: form.providerType,
            enabled: form.enabled,
            trustEmail: form.trustEmail,
            linkOnly: form.linkOnly,
            syncUserProfile: form.syncUserProfile,
            samlConfig: samlConfigFromForm(samlForm),
          })
        : updateIdentityProvider(name!, alias!, {
        displayName: form.displayName || undefined,
        providerType: form.providerType,
        clientId: form.clientId,
        clientSecret: form.clientSecret,
        authorizationUrl: form.authorizationUrl,
        tokenUrl: form.tokenUrl,
        userinfoUrl: form.userinfoUrl || undefined,
        jwksUrl: form.jwksUrl || undefined,
        issuer: form.issuer || undefined,
        defaultScopes: form.defaultScopes || undefined,
        enabled: form.enabled,
        trustEmail: form.trustEmail,
        linkOnly: form.linkOnly,
        syncUserProfile: form.syncUserProfile,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['identity-provider', name, alias] });
      queryClient.invalidateQueries({ queryKey: ['identity-providers', name] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => deleteIdentityProvider(name!, alias!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['identity-providers', name] });
      navigate(`/console/realms/${name}/identity-providers`);
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    updateMutation.mutate();
  }

  const set = (field: string, value: string | boolean) =>
    setForm((f) => ({ ...f, [field]: value }));

  if (isLoading) {
    return <div className="text-subtle">{t('detail.loading')}</div>;
  }

  if (!idp) {
    return <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">{t('detail.notFound')}</div>;
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">
            <Ltr>{idp.alias}</Ltr>
          </h1>
          {idp.displayName && (
            <p className="mt-1 text-sm text-subtle">{idp.displayName}</p>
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

      <form onSubmit={handleSubmit} className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
        {/* General */}
        <div className="space-y-4">
          <h2 className="text-lg font-semibold text-fg">{t('form.general')}</h2>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-idp-alias" className="mb-1.5 block text-sm font-medium text-muted">{t('form.alias')}</label>
              <input
                id="field-idp-alias"
                dir="ltr"
                type="text"
                value={idp.alias}
                disabled
                className="w-full rounded-md border border-line bg-sunken px-3 py-2 text-sm text-subtle"
              />
            </div>
            <div>
              <label htmlFor="field-idp-displayName" className="mb-1.5 block text-sm font-medium text-muted">{t('form.displayName')}</label>
              <input
                id="field-idp-displayName"
                type="text"
                value={form.displayName}
                onChange={(e) => set('displayName', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-idp-providerType" className="mb-1.5 block text-sm font-medium text-muted">{t('form.providerType')}</label>
              <select
                id="field-idp-providerType"
                value={form.providerType}
                onChange={(e) => set('providerType', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="oidc">OpenID Connect</option>
                <option value="oauth2">OAuth 2.0</option>
                <option value="saml">SAML 2.0</option>
              </select>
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
                {t('common:status.enabled')}
              </label>
            </div>
          </div>
        </div>

        {isSaml ? (
          <div className="space-y-4 border-t border-line pt-4">
            <h2 className="text-lg font-semibold text-fg">{t('form.samlConfig')}</h2>
            <SamlIdpFields
              realmName={name!}
              form={samlForm}
              onChange={setSamlForm}
              sp={idp.samlSp ?? previewSpEndpoints(window.location.origin, name!, idp.alias)}
              preview={!idp.samlSp}
              disabled={!canWrite}
            />
          </div>
        ) : (
        <div className="space-y-4 border-t border-line pt-4">
          <h2 className="text-lg font-semibold text-fg">{t('form.oidcConfig')}</h2>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-idp-clientId" className="mb-1.5 block text-sm font-medium text-muted">{t('form.clientId')}</label>
              <input
                id="field-idp-clientId"
                dir="ltr"
                type="text"
                required
                value={form.clientId}
                onChange={(e) => set('clientId', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="field-idp-clientSecret" className="mb-1.5 block text-sm font-medium text-muted">{t('form.clientSecret')}</label>
              <PasswordInput
                id="field-idp-clientSecret"
                required
                value={form.clientSecret}
                onChange={(e) => set('clientSecret', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="field-idp-authorizationUrl" className="mb-1.5 block text-sm font-medium text-muted">{t('form.authorizationUrl')}</label>
            <input
              id="field-idp-authorizationUrl"
              dir="ltr"
              type="url"
              required
              value={form.authorizationUrl}
              onChange={(e) => set('authorizationUrl', e.target.value)}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="field-idp-tokenUrl" className="mb-1.5 block text-sm font-medium text-muted">{t('form.tokenUrl')}</label>
            <input
              id="field-idp-tokenUrl"
              dir="ltr"
              type="url"
              required
              value={form.tokenUrl}
              onChange={(e) => set('tokenUrl', e.target.value)}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-idp-userinfoUrl" className="mb-1.5 block text-sm font-medium text-muted">{t('form.userinfoUrl')}</label>
              <input
                id="field-idp-userinfoUrl"
                dir="ltr"
                type="url"
                value={form.userinfoUrl}
                onChange={(e) => set('userinfoUrl', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="field-idp-jwksUrl" className="mb-1.5 block text-sm font-medium text-muted">{t('form.jwksUrl')}</label>
              <input
                id="field-idp-jwksUrl"
                dir="ltr"
                type="url"
                value={form.jwksUrl}
                onChange={(e) => set('jwksUrl', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-idp-issuer" className="mb-1.5 block text-sm font-medium text-muted">{t('form.issuer')}</label>
              <input
                id="field-idp-issuer"
                dir="ltr"
                type="text"
                value={form.issuer}
                onChange={(e) => set('issuer', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="field-idp-defaultScopes" className="mb-1.5 block text-sm font-medium text-muted">{t('form.defaultScopes')}</label>
              <input
                id="field-idp-defaultScopes"
                dir="ltr"
                type="text"
                value={form.defaultScopes}
                onChange={(e) => set('defaultScopes', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>
        </div>
        )}

        {/* Behavior */}
        <div className="space-y-3 border-t border-line pt-4">
          <h2 className="text-lg font-semibold text-fg">{t('form.behavior')}</h2>

          <div className="space-y-2">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.trustEmail}
                onChange={(e) => set('trustEmail', e.target.checked)}
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <span className="text-sm text-muted">{t('form.trustEmail')}</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.syncUserProfile}
                onChange={(e) => set('syncUserProfile', e.target.checked)}
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <span className="text-sm text-muted">{t('form.syncUserProfile')}</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={form.linkOnly}
                onChange={(e) => set('linkOnly', e.target.checked)}
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <span className="text-sm text-muted">{t('form.linkOnly')}</span>
            </label>
          </div>
        </div>

        {updateMutation.isSuccess && (
          <div className="rounded-md bg-success-soft p-3 text-sm text-success-fg">
            {t('detail.updated')}
          </div>
        )}
        {updateMutation.isError && (
          <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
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
            {updateMutation.isPending ? t('detail.saving') : t('common:actions.saveChanges')}
          </button>
        </div>
      </form>

      <IdpMappers
        realmName={name!}
        alias={idp.alias}
        saml={idp.providerType.toLowerCase() === 'saml'}
        canWrite={canWrite}
      />

      <ConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteTitle')}
        message={rich('detail.deleteMessage', { alias: <Ltr>{idp.alias}</Ltr> })}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setShowDelete(false)}
      />
    </div>
  );
}
