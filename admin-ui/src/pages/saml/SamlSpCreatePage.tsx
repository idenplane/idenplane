import { Button } from '../../components/ui';
import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { createSamlSp } from '../../api/samlServiceProviders';
import { useT } from '../../i18n';
import { useActionMutation } from '../../hooks/useActionMutation';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useFormFeedback } from '../identity-providers/useFormFeedback';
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
  const [importing, setImporting] = useState(false);

  const [form, setForm] = useState(emptySamlSpForm);

  const mutation = useActionMutation({
    success: ['saml', 'create.success'],
    onError: markInlineFeedback,
    mutationFn: () => createSamlSp(name!, samlSpPayloadFromForm(form)),
    onSuccess: (data) => {
      queryClient.invalidateQueries({
        queryKey: ['saml-service-providers', name],
      });
      navigate(`/console/realms/${name}/saml-providers/${data.id}`);
    },
  });

  const feedback = useFormFeedback(mutation.error, t('create.failed'));

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!importing) mutation.mutate();
  }

  const set = (
    field: 'name' | 'entityId' | 'enabled',
    value: string | boolean,
  ) => setForm((f) => ({ ...f, [field]: value }));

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
          <div className="rounded-md border border-line bg-sunken/40 p-4">
            <SamlSpMetadataImport
              onPendingChange={setImporting}
              realmName={name!}
              onImport={(fields) => setForm((f) => applySpMetadata(f, fields))}
            />
          </div>

          <div className="space-y-4">
            <h2 className="text-lg font-semibold text-fg">
              {t('form.general')}
            </h2>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-saml-name"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.name')}
                </label>
                <input
                  {...feedback.field('name')}
                  id="field-saml-name"
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => set('name', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('name')}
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

            <div>
              <label
                htmlFor="field-saml-entityId"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.entityId')}
              </label>
              <input
                {...feedback.field('entityId')}
                id="field-saml-entityId"
                type="text"
                dir="ltr"
                required
                value={form.entityId}
                onChange={(e) => set('entityId', e.target.value)}
                placeholder="https://sp.example.com/metadata"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              {feedback.message('entityId')}
            </div>
          </div>

          <SamlSpSettingsFields
            feedback={feedback}
            realmName={name!}
            form={form}
            onChange={setForm}
          />
        </fieldset>
        {feedback.summary}

        <div className="flex justify-end gap-3 border-t border-line pt-4">
          <Button
            variant="secondary"
            disabled={mutation.isPending}
            onClick={() => navigate(`/console/realms/${name}/saml-providers`)}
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
