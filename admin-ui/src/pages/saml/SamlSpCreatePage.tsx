import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createSamlSp } from '../../api/samlServiceProviders';
import { useT } from '../../i18n';
import { getErrorMessage } from '../../utils/getErrorMessage';
import SamlSpMetadataImport from './SamlSpMetadataImport';
import SamlSpSettingsFields from './SamlSpSettingsFields';
import {
  applySpMetadata,
  emptySamlSpForm,
  samlSpPayloadFromForm,
} from './samlSpForm';

export default function SamlSpCreatePage() {
  const { t } = useT('saml');
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [form, setForm] = useState(emptySamlSpForm);

  const mutation = useMutation({
    mutationFn: () => createSamlSp(name!, samlSpPayloadFromForm(form)),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['saml-service-providers', name] });
      navigate(`/console/realms/${name}/saml-providers/${data.id}`);
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  const set = (field: 'name' | 'entityId' | 'enabled', value: string | boolean) =>
    setForm((f) => ({ ...f, [field]: value }));

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold text-fg">{t('create.title')}</h1>

      <form onSubmit={handleSubmit} className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm">
        <div className="rounded-md border border-line bg-sunken/40 p-4">
          <SamlSpMetadataImport
            realmName={name!}
            onImport={(fields) => setForm((f) => applySpMetadata(f, fields))}
          />
        </div>

        <div className="space-y-4">
          <h2 className="text-lg font-semibold text-fg">{t('form.general')}</h2>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="field-saml-name" className="mb-1.5 block text-sm font-medium text-muted">{t('form.name')}</label>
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
                {t('common:status.enabled')}
              </label>
            </div>
          </div>

          <div>
            <label htmlFor="field-saml-entityId" className="mb-1.5 block text-sm font-medium text-muted">{t('form.entityId')}</label>
            <input
              id="field-saml-entityId"
              type="text"
              dir="ltr"
              required
              value={form.entityId}
              onChange={(e) => set('entityId', e.target.value)}
              placeholder="https://sp.example.com/metadata"
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
        </div>

        <SamlSpSettingsFields realmName={name!} form={form} onChange={setForm} />

        {mutation.isError && (
          <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {getErrorMessage(mutation.error, t('create.failed'))}
          </div>
        )}

        <div className="flex justify-end gap-3 border-t border-line pt-4">
          <button
            type="button"
            onClick={() => navigate(`/console/realms/${name}/saml-providers`)}
            className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('common:actions.cancel')}
          </button>
          <button
            type="submit"
            disabled={mutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {mutation.isPending ? t('create.creating') : t('common:actions.create')}
          </button>
        </div>
      </form>
    </div>
  );
}
