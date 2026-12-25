import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getIdentityProvider,
  updateIdentityProvider,
  deleteIdentityProvider,
} from '../../api/identityProviders';
import ActionConfirmDialog from './ActionConfirmDialog';
import PasswordInput from '../../components/PasswordInput';
import { useNotify } from '../../hooks/useNotify';
import type { IdentityProvider } from '../../types';
import { Button, Ltr, QueryState } from '../../components/ui';
import { useT } from '../../i18n';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import SamlIdpFields from './SamlIdpFields';
import IdpMappers from './IdpMappers';
import {
  previewSpEndpoints,
  samlConfigFromForm,
  samlFormFromConfig,
} from './samlForm';
import { useActionMutation } from '../../hooks/useActionMutation';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useFormFeedback } from './useFormFeedback';

export default function IdpDetailPage() {
  const { t } = useT('identity-providers');
  const { name, alias } = useParams<{ name: string; alias: string }>();
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['identity-provider', name, alias],
    queryFn: () => getIdentityProvider(name!, alias!),
    enabled: !!name && !!alias,
  });
  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('detail.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {name && alias && query.data && (
        <IdpDetails
          key={`${name}/${alias}`}
          name={name}
          alias={alias}
          idp={query.data}
        />
      )}
    </QueryState>
  );
}

function IdpDetails({
  name,
  alias,
  idp,
}: {
  name: string;
  alias: string;
  idp: IdentityProvider;
}) {
  const notify = useNotify();
  const { t, rich } = useT('identity-providers');
  const canWrite = useCanWriteRealm();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [importing, setImporting] = useState(false);
  const [showDelete, setShowDelete] = useState(false);

  const initialForm = {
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
  };
  const [draft, setDraft] = useState<typeof initialForm>();
  const form = draft ?? initialForm;
  const [samlDraft, setSamlDraft] =
    useState<ReturnType<typeof samlFormFromConfig>>();
  const samlForm = samlDraft ?? samlFormFromConfig(idp.samlConfig);
  const isSaml = form.providerType === 'saml';

  const updateMutation = useActionMutation({
    success: ['identity-providers', 'detail.updated'],
    onError: markInlineFeedback,
    gcTime: 0,
    mutationFn: () =>
      isSaml
        ? updateIdentityProvider(name, alias, {
            displayName: form.displayName || null,
            providerType: form.providerType,
            enabled: form.enabled,
            trustEmail: form.trustEmail,
            linkOnly: form.linkOnly,
            syncUserProfile: form.syncUserProfile,
            samlConfig: samlConfigFromForm(samlForm),
          })
        : updateIdentityProvider(name, alias, {
            displayName: form.displayName || null,
            providerType: form.providerType,
            clientId: form.clientId,
            clientSecret: form.clientSecret,
            authorizationUrl: form.authorizationUrl,
            tokenUrl: form.tokenUrl,
            userinfoUrl: form.userinfoUrl || null,
            jwksUrl: form.jwksUrl || null,
            issuer: form.issuer || null,
            defaultScopes: form.defaultScopes,
            enabled: form.enabled,
            trustEmail: form.trustEmail,
            linkOnly: form.linkOnly,
            syncUserProfile: form.syncUserProfile,
          }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['identity-provider', name, alias],
      });
      setDraft(undefined);
      setSamlDraft(undefined);

      queryClient.invalidateQueries({ queryKey: ['identity-providers', name] });
    },
  });

  const feedback = useFormFeedback(
    updateMutation.error,
    t('detail.updateFailed'),
  );

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteIdentityProvider(name, alias),
    onSuccess: () => {
      notify('success', ['identity-providers', 'detail.deleted']);
      queryClient.invalidateQueries({ queryKey: ['identity-providers', name] });
      navigate(`/console/realms/${name}/identity-providers`);
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (canWrite && !importing) updateMutation.mutate();
  }

  const set = (field: string, value: string | boolean) =>
    setDraft({ ...form, [field]: value });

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
            disabled={importing || updateMutation.isPending}
            onClick={() => setShowDelete(true)}
            className="rounded-md border border-danger-soft px-4 py-2 text-sm font-medium text-danger-fg hover:bg-danger-soft"
          >
            {t('common:actions.delete')}
          </button>
        )}
      </div>

      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <fieldset
          disabled={importing || updateMutation.isPending}
          className="min-w-0 space-y-6"
        >
          {/* General */}
          <fieldset disabled={!canWrite} className="min-w-0 space-y-4">
            <h2 className="text-lg font-semibold text-fg">
              {t('form.general')}
            </h2>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-idp-alias"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.alias')}
                </label>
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
                <label
                  htmlFor="field-idp-displayName"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.displayName')}
                </label>
                <input
                  {...feedback.field('displayName')}
                  id="field-idp-displayName"
                  type="text"
                  value={form.displayName}
                  onChange={(e) => set('displayName', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('displayName')}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-idp-providerType"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.providerType')}
                </label>
                <select
                  {...feedback.field('providerType')}
                  id="field-idp-providerType"
                  value={form.providerType}
                  onChange={(e) => set('providerType', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="oidc">OpenID Connect</option>
                  <option value="oauth2">OAuth 2.0</option>
                  <option value="saml">SAML 2.0</option>
                </select>
                {feedback.message('providerType')}
              </div>
              <div className="flex items-end gap-2 pb-1">
                <input
                  {...feedback.field('enabled')}
                  type="checkbox"
                  id="enabled"
                  checked={form.enabled}
                  onChange={(e) => set('enabled', e.target.checked)}
                  className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                />
                {feedback.message('enabled')}
                <label
                  htmlFor="enabled"
                  className="text-sm font-medium text-muted"
                >
                  {t('common:status.enabled')}
                </label>
              </div>
            </div>
          </fieldset>

          {isSaml ? (
            <div className="space-y-4 border-t border-line pt-4">
              <h2 className="text-lg font-semibold text-fg">
                {t('form.samlConfig')}
              </h2>
              <SamlIdpFields
                onPendingChange={setImporting}
                feedback={feedback}
                realmName={name}
                form={samlForm}
                onChange={setSamlDraft}
                sp={
                  idp.samlSp ??
                  previewSpEndpoints(window.location.origin, name, idp.alias)
                }
                preview={!idp.samlSp}
                disabled={!canWrite}
              />
            </div>
          ) : (
            <fieldset
              disabled={!canWrite}
              className="min-w-0 space-y-4 border-t border-line pt-4"
            >
              <h2 className="text-lg font-semibold text-fg">
                {t('form.oidcConfig')}
              </h2>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="field-idp-clientId"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('form.clientId')}
                  </label>
                  <input
                    {...feedback.field('clientId')}
                    id="field-idp-clientId"
                    dir="ltr"
                    type="text"
                    required
                    value={form.clientId}
                    onChange={(e) => set('clientId', e.target.value)}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                  {feedback.message('clientId')}
                </div>
                <div>
                  <label
                    htmlFor="field-idp-clientSecret"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('form.clientSecret')}
                  </label>
                  <PasswordInput
                    {...feedback.field('clientSecret')}
                    id="field-idp-clientSecret"
                    required
                    value={form.clientSecret}
                    onChange={(e) => set('clientSecret', e.target.value)}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                  {feedback.message('clientSecret')}
                </div>
              </div>

              <div>
                <label
                  htmlFor="field-idp-authorizationUrl"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.authorizationUrl')}
                </label>
                <input
                  {...feedback.field('authorizationUrl')}
                  id="field-idp-authorizationUrl"
                  dir="ltr"
                  type="url"
                  required
                  value={form.authorizationUrl}
                  onChange={(e) => set('authorizationUrl', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('authorizationUrl')}
              </div>

              <div>
                <label
                  htmlFor="field-idp-tokenUrl"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.tokenUrl')}
                </label>
                <input
                  {...feedback.field('tokenUrl')}
                  id="field-idp-tokenUrl"
                  dir="ltr"
                  type="url"
                  required
                  value={form.tokenUrl}
                  onChange={(e) => set('tokenUrl', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('tokenUrl')}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="field-idp-userinfoUrl"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('form.userinfoUrl')}
                  </label>
                  <input
                    {...feedback.field('userinfoUrl')}
                    id="field-idp-userinfoUrl"
                    dir="ltr"
                    type="url"
                    value={form.userinfoUrl}
                    onChange={(e) => set('userinfoUrl', e.target.value)}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                  {feedback.message('userinfoUrl')}
                </div>
                <div>
                  <label
                    htmlFor="field-idp-jwksUrl"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('form.jwksUrl')}
                  </label>
                  <input
                    {...feedback.field('jwksUrl')}
                    id="field-idp-jwksUrl"
                    dir="ltr"
                    type="url"
                    value={form.jwksUrl}
                    onChange={(e) => set('jwksUrl', e.target.value)}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                  {feedback.message('jwksUrl')}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="field-idp-issuer"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('form.issuer')}
                  </label>
                  <input
                    {...feedback.field('issuer')}
                    id="field-idp-issuer"
                    dir="ltr"
                    type="text"
                    value={form.issuer}
                    onChange={(e) => set('issuer', e.target.value)}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                  {feedback.message('issuer')}
                </div>
                <div>
                  <label
                    htmlFor="field-idp-defaultScopes"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('form.defaultScopes')}
                  </label>
                  <input
                    {...feedback.field('defaultScopes')}
                    id="field-idp-defaultScopes"
                    dir="ltr"
                    type="text"
                    value={form.defaultScopes}
                    onChange={(e) => set('defaultScopes', e.target.value)}
                    className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  />
                  {feedback.message('defaultScopes')}
                </div>
              </div>
            </fieldset>
          )}

          {/* Behavior */}
          <fieldset
            disabled={!canWrite}
            className="min-w-0 space-y-3 border-t border-line pt-4"
          >
            <h2 className="text-lg font-semibold text-fg">
              {t('form.behavior')}
            </h2>

            <div className="space-y-2">
              <label className="flex items-center gap-2">
                <input
                  {...feedback.field('trustEmail')}
                  type="checkbox"
                  checked={form.trustEmail}
                  onChange={(e) => set('trustEmail', e.target.checked)}
                  className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                />
                {feedback.message('trustEmail')}
                <span className="text-sm text-muted">
                  {t('form.trustEmail')}
                </span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  {...feedback.field('syncUserProfile')}
                  type="checkbox"
                  checked={form.syncUserProfile}
                  onChange={(e) => set('syncUserProfile', e.target.checked)}
                  className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                />
                {feedback.message('syncUserProfile')}
                <span className="text-sm text-muted">
                  {t('form.syncUserProfile')}
                </span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  {...feedback.field('linkOnly')}
                  type="checkbox"
                  checked={form.linkOnly}
                  onChange={(e) => set('linkOnly', e.target.checked)}
                  className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                />
                {feedback.message('linkOnly')}
                <span className="text-sm text-muted">{t('form.linkOnly')}</span>
              </label>
            </div>
          </fieldset>
        </fieldset>
        {feedback.summary}

        {!canWrite && (
          <p className="text-xs text-subtle">{t('detail.readOnly')}</p>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <Button
            type="submit"
            disabled={!canWrite || importing}
            loading={updateMutation.isPending}
            loadingLabel={t('detail.saving')}
          >
            {t('common:actions.saveChanges')}
          </Button>
        </div>
      </form>

      <IdpMappers
        realmName={name}
        alias={idp.alias}
        saml={idp.providerType.toLowerCase() === 'saml'}
        canWrite={canWrite}
      />

      <ActionConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteTitle')}
        message={rich('detail.deleteMessage', {
          alias: <Ltr>{idp.alias}</Ltr>,
        })}
        onConfirm={() => deleteMutation.mutateAsync()}
        onClose={() => setShowDelete(false)}
      />
    </div>
  );
}
