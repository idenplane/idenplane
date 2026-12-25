import { Button } from '../../components/ui';
import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { createFederation } from '../../api/userFederation';
import PasswordInput from '../../components/PasswordInput';
import { useT } from '../../i18n';
import { useActionMutation } from '../../hooks/useActionMutation';
import { markInlineFeedback } from '../../utils/getErrorMessage';
import { useFormFeedback } from '../identity-providers/useFormFeedback';

export default function FederationCreatePage() {
  const { t } = useT('user-federation');
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [form, setForm] = useState({
    name: '',
    connectionUrl: '',
    bindDn: '',
    bindCredential: '',
    usersDn: '',
  });

  const mutation = useActionMutation({
    success: ['user-federation', 'create.success'],
    onError: markInlineFeedback,
    gcTime: 0,
    mutationFn: () =>
      createFederation(name!, {
        name: form.name,
        connectionUrl: form.connectionUrl,
        bindDn: form.bindDn,
        bindCredential: form.bindCredential,
        usersDn: form.usersDn,
      }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['user-federations', name] });
      navigate(`/console/realms/${name}/user-federation/${data.id}`);
    },
  });

  const feedback = useFormFeedback(mutation.error, t('create.failed'));

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    mutation.mutate();
  }

  const set = (field: string, value: string) =>
    setForm((f) => ({ ...f, [field]: value }));

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold text-fg">{t('create.title')}</h1>

      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <fieldset disabled={mutation.isPending} className="min-w-0 space-y-6">
          {/* General */}
          <div className="space-y-4">
            <h2 className="text-lg font-semibold text-fg">
              {t('form.general')}
            </h2>

            <div>
              <label
                htmlFor="field-federation-name"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.nameRequired')}
              </label>
              <input
                {...feedback.field('name')}
                id="field-federation-name"
                type="text"
                required
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              {feedback.message('name')}
            </div>
          </div>

          {/* Connection */}
          <div className="space-y-4 border-t border-line pt-4">
            <h2 className="text-lg font-semibold text-fg">
              {t('form.connection')}
            </h2>

            <div>
              <label
                htmlFor="field-federation-connectionUrl"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.connectionUrl')}
              </label>
              <input
                {...feedback.field('connectionUrl')}
                id="field-federation-connectionUrl"
                type="text"
                required
                value={form.connectionUrl}
                onChange={(e) => set('connectionUrl', e.target.value)}
                placeholder="ldap://localhost:389"
                dir="ltr"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              {feedback.message('connectionUrl')}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="field-federation-bindDn"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.bindDn')}
                </label>
                <input
                  {...feedback.field('bindDn')}
                  id="field-federation-bindDn"
                  type="text"
                  required
                  value={form.bindDn}
                  onChange={(e) => set('bindDn', e.target.value)}
                  placeholder="cn=admin,dc=example,dc=org"
                  dir="ltr"
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('bindDn')}
              </div>
              <div>
                <label
                  htmlFor="field-federation-bindCredential"
                  className="mb-1.5 block text-sm font-medium text-muted"
                >
                  {t('form.bindCredential')}
                </label>
                <PasswordInput
                  {...feedback.field('bindCredential')}
                  id="field-federation-bindCredential"
                  required
                  value={form.bindCredential}
                  onChange={(e) => set('bindCredential', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
                {feedback.message('bindCredential')}
              </div>
            </div>

            <div>
              <label
                htmlFor="field-federation-usersDn"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.usersDn')}
              </label>
              <input
                {...feedback.field('usersDn')}
                id="field-federation-usersDn"
                type="text"
                required
                value={form.usersDn}
                onChange={(e) => set('usersDn', e.target.value)}
                placeholder="ou=users,dc=example,dc=org"
                dir="ltr"
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
              {feedback.message('usersDn')}
            </div>
          </div>
        </fieldset>
        {feedback.summary}

        <div className="flex justify-end gap-3 border-t border-line pt-4">
          <Button
            variant="secondary"
            disabled={mutation.isPending}
            onClick={() => navigate(`/console/realms/${name}/user-federation`)}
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
