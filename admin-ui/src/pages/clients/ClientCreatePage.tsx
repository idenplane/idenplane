import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { createClient } from '../../api/clients';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import ClientSessionFields from './ClientSessionFields';
import CopyValue from './CopyValue';
import { useFormError } from './useFormError';
import {
  CLIENT_TEMPLATES,
  TEMPLATE_CATEGORY_LABELS,
  type ClientTemplate,
} from '../../data/clientTemplates';
import { redirectUriProblems, splitLines } from '../../utils/redirectUris';
import { Ltr, Alert, Button } from '../../components/ui';
import { useT } from '../../i18n';

const TEMPLATE_CATEGORIES = Array.from(
  new Set(CLIENT_TEMPLATES.map((t) => t.category)),
);

export default function ClientCreatePage() {
  const { name } = useParams<{ name: string }>();
  return name ? <ClientCreateForm key={name} name={name} /> : null;
}

function ClientCreateForm({ name }: { name: string }) {
  const { t, rich } = useT('clients');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [form, setForm] = useState({
    clientId: '',
    name: '',
    description: '',
    clientType: 'CONFIDENTIAL' as 'CONFIDENTIAL' | 'PUBLIC',
    redirectUris: '',
    postLogoutRedirectUris: '',
    requiredAcr: '',
    stepUpCacheDuration: '900',
    webOrigins: '',
    grantTypes: 'authorization_code',
    requireConsent: false,
    enabled: true,
  });

  const notify = useNotify();
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const selectedTemplate =
    CLIENT_TEMPLATES.find((t) => t.id === selectedTemplateId) ?? null;

  function applyTemplate(template: ClientTemplate | null) {
    if (!template) {
      setSelectedTemplateId('');
      return;
    }
    setSelectedTemplateId(template.id);
    setForm((prev) => ({
      ...prev,
      clientId: prev.clientId || template.id,
      name: template.name,
      description: t(template.descriptionKey),
      clientType: template.clientType,
      redirectUris: template.redirectUriPattern,
      grantTypes: template.grantTypes.join(', '),
    }));
  }

  const mutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () =>
      createClient(name, {
        clientId: form.clientId,
        name: form.name,
        description: form.description,
        clientType: form.clientType,
        redirectUris: splitLines(form.redirectUris),
        postLogoutRedirectUris: splitLines(form.postLogoutRedirectUris),
        requiredAcr: form.requiredAcr || null,
        stepUpCacheDuration: Number(form.stepUpCacheDuration),
        webOrigins: form.webOrigins
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        grantTypes: form.grantTypes
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        requireConsent: form.requireConsent,
        enabled: form.enabled,
      }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['clients', name] });
      if (!data.clientSecret) {
        notify('success', ['clients', 'create.success.title']);
        navigate(`/console/realms/${name}/clients`);
      }
    },
  });

  const createdSecret = mutation.data?.clientSecret;
  const feedback = useFormError(mutation.error);
  const logoutProblems = redirectUriProblems(
    splitLines(form.postLogoutRedirectUris),
    false,
  );
  // A new client always gets exact redirect URI matching: a wildcard is
  // refused here, before the server refuses it too.
  const redirectProblems = redirectUriProblems(
    splitLines(form.redirectUris),
    false,
  );

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (redirectProblems.length > 0 || logoutProblems.length > 0) return;
    mutation.mutate();
  }

  if (createdSecret) {
    return (
      <div className="mx-auto max-w-2xl">
        <div className="rounded-lg border border-success-soft bg-success-soft p-6">
          {/* The status region holds the heading only, never the secret. */}
          <div role="status">
            <h2 className="text-lg font-semibold text-success-fg">
              {t('create.success.title')}
            </h2>
          </div>
          <p className="mt-2 text-sm text-success-fg">
            {t('create.success.saveSecret')}
          </p>
          <div className="mt-4">
            <label className="mb-1.5 block text-sm font-medium text-success-fg">
              {t('create.success.secret')}
            </label>
            <div className="flex items-center gap-2">
              <code
                dir="ltr"
                className="min-w-0 break-all flex-1 rounded-md border border-success-soft bg-surface px-3 py-2 text-sm font-mono text-fg"
              >
                {createdSecret}
              </code>
              <CopyValue value={createdSecret} />
            </div>
          </div>
          <button
            onClick={() => {
              mutation.reset();
              navigate(`/console/realms/${name}/clients`);
            }}
            className="mt-6 rounded-md bg-success px-4 py-2 text-sm font-medium text-white hover:bg-green-800"
          >
            {t('create.success.goToClients')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-fg">{t('create.title')}</h1>
        <p className="mt-1 text-sm text-subtle">
          {rich('create.subtitle', {
            realm: <Ltr className="font-medium">{name}</Ltr>,
          })}
        </p>
      </div>

      <div className="mb-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <label
          htmlFor="template"
          className="mb-1.5 block text-sm font-medium text-muted"
        >
          {t('create.template.label')}
        </label>
        <select
          id="template"
          disabled={mutation.isPending}
          value={selectedTemplateId}
          onChange={(e) =>
            applyTemplate(
              CLIENT_TEMPLATES.find((t) => t.id === e.target.value) ?? null,
            )
          }
          className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
        >
          <option value="">{t('create.template.none')}</option>
          {TEMPLATE_CATEGORIES.map((category) => (
            <optgroup
              key={category}
              label={t(TEMPLATE_CATEGORY_LABELS[category])}
            >
              {CLIENT_TEMPLATES.filter((tpl) => tpl.category === category).map(
                (tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}
                  </option>
                ),
              )}
            </optgroup>
          ))}
        </select>

        {selectedTemplate && (
          <div className="mt-4 rounded-md border border-info-soft bg-info-soft p-4 text-sm">
            <p className="font-medium text-info-fg">
              {rich('create.template.pattern', {
                pattern: <code>{selectedTemplate.redirectUriPattern}</code>,
              })}
            </p>
            <p className="mt-1 text-info-fg">
              {rich('create.template.replaceBaseUrl', {
                placeholder: <code>{'{baseUrl}'}</code>,
                app: selectedTemplate.name,
              })}
            </p>
            <p className="mt-3 font-medium text-info-fg">
              {t('create.template.setup', { app: selectedTemplate.name })}
            </p>
            <ol className="mt-1 list-decimal space-y-1 ps-5 text-info-fg">
              {selectedTemplate.setupInstructionKeys.map((key) => (
                <li key={key}>{t(key)}</li>
              ))}
            </ol>
          </div>
        )}
      </div>

      <form
        id={feedback.formId}
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <fieldset disabled={mutation.isPending} className="space-y-6">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="clientId"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('create.fields.clientId')}
              </label>
              <input
                id="clientId"
                {...feedback.field(
                  'clientId',
                  feedback.error?.kind === 'conflict',
                )}
                name="clientId"
                type="text"
                dir="ltr"
                required
                value={form.clientId}
                onChange={(e) => setForm({ ...form, clientId: e.target.value })}
                placeholder={t('create.fields.clientIdPlaceholder')}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="clientName"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('create.fields.name')}
              </label>
              <input
                id="clientName"
                {...feedback.field('name')}
                name="name"
                type="text"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder={t('create.fields.namePlaceholder')}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="description"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('create.fields.description')}
            </label>
            <textarea
              id="description"
              {...feedback.field('description')}
              name="description"
              value={form.description}
              onChange={(e) =>
                setForm({ ...form, description: e.target.value })
              }
              rows={2}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="clientType"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('create.fields.clientType')}
            </label>
            <select
              id="clientType"
              {...feedback.field('clientType')}
              name="clientType"
              value={form.clientType}
              onChange={(e) =>
                setForm({
                  ...form,
                  clientType: e.target.value as 'CONFIDENTIAL' | 'PUBLIC',
                })
              }
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            >
              <option value="CONFIDENTIAL">
                {t('create.fields.confidential')}
              </option>
              <option value="PUBLIC">{t('create.fields.public')}</option>
            </select>
            <p className="mt-1 text-xs text-subtle">
              {t('create.fields.clientTypeHint')}
            </p>
          </div>

          <div>
            <label
              htmlFor="redirectUris"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('create.fields.redirectUris')}
            </label>
            <textarea
              id="redirectUris"
              name="redirectUris"
              value={form.redirectUris}
              onChange={(e) =>
                setForm({ ...form, redirectUris: e.target.value })
              }
              rows={3}
              dir="ltr"
              placeholder={t('create.fields.redirectUrisPlaceholder')}
              aria-invalid={redirectProblems.length > 0}
              aria-describedby="redirectUris-help"
              {...feedback.field('redirectUris')}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm font-mono shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <p id="redirectUris-help" className="mt-1 text-xs text-subtle">
              {rich('create.fields.redirectUrisHint', {
                wildcard: <code>/*</code>,
                loopback: <code>http://127.0.0.1/callback</code>,
              })}
            </p>
            {redirectProblems.length > 0 && (
              <ul
                role="alert"
                data-testid="redirect-uri-problems"
                className="mt-2 space-y-1 rounded-md bg-danger-soft p-3 text-sm text-danger-fg"
              >
                {redirectProblems.map((p) => (
                  <li key={`${p.reason}:${p.uri}`}>
                    {rich(`redirectUris.${p.reason}`, {
                      uri: <Ltr>{p.uri}</Ltr>,
                    })}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <ClientSessionFields
            value={form}
            onChange={(patch) => setForm({ ...form, ...patch })}
            problems={logoutProblems}
            field={feedback.field}
          />
          <div>
            <label
              htmlFor="webOrigins"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('create.fields.webOrigins')}
            </label>
            <textarea
              id="webOrigins"
              {...feedback.field('webOrigins')}
              name="webOrigins"
              value={form.webOrigins}
              onChange={(e) => setForm({ ...form, webOrigins: e.target.value })}
              rows={2}
              dir="ltr"
              placeholder={t('create.fields.webOriginsPlaceholder')}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm font-mono shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="grantTypes"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('create.fields.grantTypes')}
            </label>
            <input
              id="grantTypes"
              {...feedback.field('grantTypes')}
              name="grantTypes"
              type="text"
              dir="ltr"
              value={form.grantTypes}
              onChange={(e) => setForm({ ...form, grantTypes: e.target.value })}
              placeholder={t('create.fields.grantTypesPlaceholder')}

              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="requireConsent"
                {...feedback.field('requireConsent')}
                checked={form.requireConsent}
                onChange={(e) =>
                  setForm({ ...form, requireConsent: e.target.checked })
                }
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label
                htmlFor="requireConsent"
                className="text-sm font-medium text-muted"
              >
                {t('create.fields.requireConsent')}
              </label>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="enabled"
                {...feedback.field('enabled')}
                checked={form.enabled}
                onChange={(e) =>
                  setForm({ ...form, enabled: e.target.checked })
                }
                className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
              />
              <label
                htmlFor="enabled"
                className="text-sm font-medium text-muted"
              >
                {t('create.fields.enabled')}
              </label>
            </div>
          </div>
        </fieldset>
        {feedback.error && (
          <Alert id={feedback.id}>{feedback.error.message}</Alert>
        )}

        <div className="flex justify-end gap-3 border-t border-line pt-4">
          <button
            type="button"
            disabled={mutation.isPending}
            onClick={() => navigate(`/console/realms/${name}/clients`)}
            className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('common:actions.cancel')}
          </button>
          <Button
            type="submit"
            loading={mutation.isPending}
            loadingLabel={t('create.creating')}
            disabled={redirectProblems.length > 0 || logoutProblems.length > 0}
          >
            {t('create.submit')}
          </Button>
        </div>
      </form>
    </div>
  );
}
