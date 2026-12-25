import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getSamlSp,
  updateSamlSp,
  deleteSamlSp,
} from '../../api/samlServiceProviders';
import ActionConfirmDialog from '../identity-providers/ActionConfirmDialog';
import { useNotify } from '../../hooks/useNotify';
import type { SamlServiceProvider } from '../../types';
import { Button, Ltr, QueryState } from '../../components/ui';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT } from '../../i18n';
import { useActionMutation } from '../../hooks/useActionMutation';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useFormFeedback } from '../identity-providers/useFormFeedback';
import SamlSpAttributes from './SamlSpAttributes';
import SamlSpMetadataImport from './SamlSpMetadataImport';
import SamlSpSettingsFields from './SamlSpSettingsFields';
import {
  samlAttributesFormFrom,
  samlAttributesFromForm,
} from './samlAttributesForm';
import {
  applySpMetadata,
  samlSpFormFrom,
  samlSpPayloadFromForm,
} from './samlSpForm';

export default function SamlSpDetailPage() {
  const { t } = useT('saml');
  const { name, id } = useParams<{ name: string; id: string }>();
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['saml-service-provider', name, id],
    queryFn: () => getSamlSp(name!, id!),
    enabled: !!name && !!id,
  });
  return (
    <QueryState
      query={query}
      loading={t('detail.loading')}
      failed={t('detail.loadFailed')}
      notFound={t('detail.notFound')}
    >
      {name && id && query.data && (
        <SamlSpDetails
          key={`${name}/${id}`}
          name={name}
          id={id}
          sp={query.data}
        />
      )}
    </QueryState>
  );
}

function SamlSpDetails({
  name,
  id,
  sp,
}: {
  name: string;
  id: string;
  sp: SamlServiceProvider;
}) {
  const notify = useNotify();
  const { t } = useT('saml');
  const canWrite = useCanWriteRealm();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [importing, setImporting] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showImport, setShowImport] = useState(false);

  const initialForm = samlSpFormFrom(sp);
  const [draft, setDraft] = useState<typeof initialForm>();
  const form = draft ?? initialForm;
  const [attributesDraft, setAttributesDraft] =
    useState<ReturnType<typeof samlAttributesFormFrom>>();
  const attributesForm =
    attributesDraft ?? samlAttributesFormFrom(sp.attributeStatements);

  const updateMutation = useActionMutation({
    success: ['saml', 'detail.updated'],
    onError: markInlineFeedback,
    mutationFn: () =>
      updateSamlSp(name, id, {
        ...samlSpPayloadFromForm(form),
        attributeStatements: samlAttributesFromForm(
          attributesForm,
          sp.attributeStatements,
        ),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ['saml-service-provider', name, id],
      });
      setDraft(undefined);
      setAttributesDraft(undefined);

      queryClient.invalidateQueries({
        queryKey: ['saml-service-providers', name],
      });
    },
  });

  const feedback = useFormFeedback(
    updateMutation.error,
    t('detail.updateFailed'),
  );

  const deleteMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () => deleteSamlSp(name, id),
    onSuccess: () => {
      notify('success', ['saml', 'detail.deleted']);
      queryClient.invalidateQueries({
        queryKey: ['saml-service-providers', name],
      });
      navigate(`/console/realms/${name}/saml-providers`);
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (canWrite && !importing) updateMutation.mutate();
  }

  const set = (
    field: 'name' | 'entityId' | 'enabled',
    value: string | boolean,
  ) => setDraft({ ...form, [field]: value });

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-fg">{sp.name}</h1>
          <p className="mt-1 text-sm text-subtle">
            <Ltr>{sp.entityId}</Ltr>
          </p>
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
          disabled={!canWrite || importing || updateMutation.isPending}
          className="min-w-0 space-y-6"
        >
          {/* General */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-fg">
                {t('form.general')}
              </h2>
              {canWrite && (
                <button
                  type="button"
                  onClick={() => setShowImport((v) => !v)}
                  aria-expanded={showImport}
                  className="rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-muted hover:bg-hover"
                >
                  {t('detail.updateFromMetadata')}
                </button>
              )}
            </div>

            {showImport && (
              <div className="rounded-md border border-line bg-sunken/40 p-4">
                <SamlSpMetadataImport
                  onPendingChange={setImporting}
                  realmName={name}
                  title={t('detail.updateFromSpMetadata')}
                  onImport={(fields) => setDraft(applySpMetadata(form, fields))}
                />
              </div>
            )}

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
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              {feedback.message('entityId')}
            </div>
          </div>

          <SamlSpSettingsFields
            feedback={feedback}
            realmName={name}
            form={form}
            onChange={setDraft}
          />

          <SamlSpAttributes
            feedback={feedback}
            form={attributesForm}
            onChange={setAttributesDraft}
          />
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

      <ActionConfirmDialog
        isOpen={showDelete}
        title={t('detail.deleteTitle')}
        message={t('detail.deleteMessage', { name: sp.name })}
        onConfirm={() => deleteMutation.mutateAsync()}
        onClose={() => setShowDelete(false)}
      />
    </div>
  );
}
