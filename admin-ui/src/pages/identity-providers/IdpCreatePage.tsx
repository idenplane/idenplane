import { Button } from '../../components/ui';
import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { createIdentityProvider } from '../../api/identityProviders';
import PasswordInput from '../../components/PasswordInput';
import { useT } from '../../i18n';
import SamlIdpFields from './SamlIdpFields';
import {
  emptySamlForm,
  previewSpEndpoints,
  samlConfigFromForm,
} from './samlForm';
import { useActionMutation } from '../../hooks/useActionMutation';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useFormFeedback } from './useFormFeedback';

export default function IdpCreatePage() {
  const { t } = useT('identity-providers');
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [importing, setImporting] = useState(false);

  const [form, setForm] = useState({
    alias: '',
    displayName: '',
    providerType: 'oidc',
    clientId: '',
    clientSecret: '',
    authorizationUrl: '',
    tokenUrl: '',
    userinfoUrl: '',
    jwksUrl: '',
    issuer: '',
    defaultScopes: 'openid email profile',
    enabled: true,
    trustEmail: false,
    linkOnly: false,
    syncUserProfile: true,
  });
  const [samlForm, setSamlForm] = useState(emptySamlForm);
  const isSaml = form.providerType === 'saml';

  const common = () => ({
    alias: form.alias,
    displayName: form.displayName || undefined,
    providerType: form.providerType,
    enabled: form.enabled,
    trustEmail: form.trustEmail,
    linkOnly: form.linkOnly,
    syncUserProfile: form.syncUserProfile,
  });

  const mutation = useActionMutation({
    success: ['identity-providers', 'create.success'],
    onError: markInlineFeedback,
    gcTime: 0,
    mutationFn: () =>
      isSaml
        ? createIdentityProvider(name!, {
            ...common(),
            samlConfig: samlConfigFromForm(samlForm),
          })
        : createIdentityProvider(name!, {
            ...common(),
            clientId: form.clientId,
            clientSecret: form.clientSecret,
            authorizationUrl: form.authorizationUrl,
            tokenUrl: form.tokenUrl,
            userinfoUrl: form.userinfoUrl || undefined,
            jwksUrl: form.jwksUrl || undefined,
            issuer: form.issuer || undefined,
            defaultScopes: form.defaultScopes || undefined,
          }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['identity-providers', name] });
      // A SAML provider opens on its page, which shows what to give the IdP.
      navigate(
        created?.providerType === 'saml'
          ? `/console/realms/${name}/identity-providers/${created.alias}`
          : `/console/realms/${name}/identity-providers`,
      );
    },
  });

  const feedback = useFormFeedback(mutation.error, t('create.failed'));

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!importing) mutation.mutate();
  }

  const set = (field: string, value: string | boolean) =>
    setForm((f) => ({ ...f, [field]: value }));

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold text-fg">{t('create.title')}</h1>

      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <fieldset
          disabled={importing || mutation.isPending}
          className="min-w-0 space-y-6"
        >
          {/* General */}
          <div className="space-y-4">
            <h2 className="text-lg font-semibold text-fg">
              {t('form.general')}
            </h2>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-idp-alias"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.alias')} *
                </label>
                <input
                  {...feedback.field('alias')}
                  id="field-idp-alias"
                  dir="ltr"
                  type="text"
                  required
                  pattern="^[a-z0-9-]+$"
                  title={t('form.aliasPattern')}
                  value={form.alias}
                  onChange={(e) => set('alias', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('alias')}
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
          </div>

          {isSaml ? (
            <div className="space-y-4 border-t border-line pt-4">
              <h2 className="text-lg font-semibold text-fg">
                {t('form.samlConfig')}
              </h2>
              <SamlIdpFields
                onPendingChange={setImporting}
                feedback={feedback}
                realmName={name!}
                form={samlForm}
                onChange={setSamlForm}
                sp={previewSpEndpoints(
                  window.location.origin,
                  name!,
                  form.alias,
                )}
                preview
              />
            </div>
          ) : (
            <div className="space-y-4 border-t border-line pt-4">
              <h2 className="text-lg font-semibold text-fg">
                {t('form.oidcConfig')}
              </h2>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="field-idp-clientId"
                    className="mb-1.5 block text-sm font-medium text-muted"
                  >
                    {t('form.clientId')} *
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
                    {t('form.clientSecret')} *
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
                  {t('form.authorizationUrl')} *
                </label>
                <input
                  {...feedback.field('authorizationUrl')}
                  id="field-idp-authorizationUrl"
                  dir="ltr"
                  type="url"
                  required
                  value={form.authorizationUrl}
                  onChange={(e) => set('authorizationUrl', e.target.value)}
                  placeholder="https://provider.com/authorize"
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('authorizationUrl')}
              </div>

              <div>
                <label
                  htmlFor="field-idp-tokenUrl"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.tokenUrl')} *
                </label>
                <input
                  {...feedback.field('tokenUrl')}
                  id="field-idp-tokenUrl"
                  dir="ltr"
                  type="url"
                  required
                  value={form.tokenUrl}
                  onChange={(e) => set('tokenUrl', e.target.value)}
                  placeholder="https://provider.com/token"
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
            </div>
          )}

          {/* Behavior */}
          <div className="space-y-3 border-t border-line pt-4">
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
          </div>
        </fieldset>
        {feedback.summary}

        <div className="flex justify-end gap-3 border-t border-line pt-4">
          <Button
            variant="secondary"
            disabled={mutation.isPending}
            onClick={() =>
              navigate(`/console/realms/${name}/identity-providers`)
            }
          >
            {t('common:actions.cancel')}
          </Button>
          <Button
            type="submit"
            disabled={importing}
            loading={mutation.isPending}
            loadingLabel={t('create.creating')}
          >
            {t('common:actions.create')}
          </Button>
        </div>
      </form>
    </div>
  );
}
