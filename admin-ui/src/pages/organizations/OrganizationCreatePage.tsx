import { Button } from '../../components/ui';
import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { createOrganization } from '../../api/organizations';
import { useT } from '../../i18n';
import { useActionMutation } from '../../hooks/useActionMutation';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useFormFeedback } from '../identity-providers/useFormFeedback';

export default function OrganizationCreatePage() {
  const { t } = useT('organizations');
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [form, setForm] = useState({
    slug: '',
    name: '',
    displayName: '',
    description: '',
    logoUrl: '',
    primaryColor: '#6366f1',
    requireMfa: false,
    enabled: true,
  });

  const mutation = useActionMutation({
    success: ['organizations', 'create.success'],
    onError: markInlineFeedback,
    mutationFn: () =>
      createOrganization(name!, {
        slug: form.slug,
        name: form.name,
        displayName: form.displayName || undefined,
        description: form.description || undefined,
        logoUrl: form.logoUrl || undefined,
        primaryColor: form.primaryColor || undefined,
        requireMfa: form.requireMfa,
        enabled: form.enabled,
      }),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['organizations', name] });
      navigate(`/console/realms/${name}/organizations/${result.slug}`);
    },
  });

  const feedback = useFormFeedback(mutation.error, t('create.failed'));

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    mutation.mutate();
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
        <fieldset disabled={mutation.isPending} className="min-w-0 space-y-6">
          <div className="space-y-4">
            <h2 className="text-lg font-semibold text-fg">
              {t('form.general')}
            </h2>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-org-slug"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.slugRequired')}
                </label>
                <input
                  {...feedback.field('slug')}
                  id="field-org-slug"
                  type="text"
                  dir="ltr"
                  required
                  pattern="^[a-z0-9-]+$"
                  title={t('form.slugHint')}
                  placeholder="my-org"
                  value={form.slug}
                  onChange={(e) => set('slug', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('slug')}
                <p className="mt-1 text-xs text-subtle">{t('form.slugHint')}</p>
              </div>
              <div>
                <label
                  htmlFor="field-org-name"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.nameRequired')}
                </label>
                <input
                  {...feedback.field('name')}
                  id="field-org-name"
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => set('name', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('name')}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-org-displayName"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.displayName')}
                </label>
                <input
                  {...feedback.field('displayName')}
                  id="field-org-displayName"
                  type="text"
                  value={form.displayName}
                  onChange={(e) => set('displayName', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('displayName')}
              </div>
              <div>
                <label
                  htmlFor="field-org-logoUrl"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.logoUrl')}
                </label>
                <input
                  {...feedback.field('logoUrl')}
                  id="field-org-logoUrl"
                  type="url"
                  dir="ltr"
                  value={form.logoUrl}
                  onChange={(e) => set('logoUrl', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('logoUrl')}
              </div>
            </div>

            <div>
              <label
                htmlFor="field-org-description"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.description')}
              </label>
              <textarea
                {...feedback.field('description')}
                id="field-org-description"
                rows={3}
                value={form.description}
                onChange={(e) => set('description', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              {feedback.message('description')}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-org-primaryColor"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.primaryColor')}
                </label>
                <input
                  {...feedback.field('primaryColor')}
                  id="field-org-primaryColor"
                  type="color"
                  value={form.primaryColor}
                  onChange={(e) => set('primaryColor', e.target.value)}
                  className="h-10 w-full cursor-pointer rounded-md border border-line-strong px-1 py-1"
                />
                {feedback.message('primaryColor')}
              </div>
              <div className="space-y-3 pt-6">
                <label className="flex items-center gap-2">
                  <input
                    {...feedback.field('requireMfa')}
                    type="checkbox"
                    id="field-org-requireMfa"
                    checked={form.requireMfa}
                    onChange={(e) => set('requireMfa', e.target.checked)}
                    className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                  />
                  {feedback.message('requireMfa')}
                  <span className="text-sm font-medium text-muted">
                    {t('form.requireMfa')}
                  </span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    {...feedback.field('enabled')}
                    type="checkbox"
                    id="field-org-enabled"
                    checked={form.enabled}
                    onChange={(e) => set('enabled', e.target.checked)}
                    className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
                  />
                  {feedback.message('enabled')}
                  <span className="text-sm font-medium text-muted">
                    {t('common:status.enabled')}
                  </span>
                </label>
              </div>
            </div>
          </div>
        </fieldset>
        {feedback.summary}

        <div className="flex justify-end gap-3 border-t border-line pt-4">
          <Button
            variant="secondary"
            disabled={mutation.isPending}
            onClick={() => navigate(`/console/realms/${name}/organizations`)}
          >
            {t('common:actions.cancel')}
          </Button>
          <Button
            type="submit"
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
