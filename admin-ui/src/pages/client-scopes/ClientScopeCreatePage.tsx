import { useActionMutation } from '../../hooks/useActionMutation';
import { useFormFeedback } from '../registration/useFormFeedback';
import { Button } from '../../components/ui';
import { useParams, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { createClientScope } from '../../api/clientScopes';
import { useT } from '../../i18n';

interface FormData {
  name: string;
  description: string;
  protocol: string;
}

export default function ClientScopeCreatePage() {
  const { t } = useT('client-scopes');
  const { name } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [formData, setFormData] = useState<FormData>({
    name: '',
    description: '',
    protocol: 'openid-connect',
  });

  const [error, setError] = useState<string | null>(null);

  const mutation = useActionMutation({
    success: ['client-scopes', 'create.success'],
    mutationFn: () =>
      createClientScope(name!, {
        name: formData.name,
        description: formData.description,
        protocol: formData.protocol,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['clientScopes', name] });
      navigate(`/console/realms/${name}/client-scopes`);
    },
  });

  const feedback = useFormFeedback(mutation.error);
  const handleInputChange = (
    e: React.ChangeEvent<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >,
  ) => {
    const { name, value } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: value,
    }));
    setError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (!formData.name.trim()) {
      setError(t('create.nameRequired'));
      return;
    }

    mutation.mutate();
  };

  return (
    <div className="min-h-screen bg-sunken py-12 px-4 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-md w-full">
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-fg">{t('create.title')}</h1>
          <p className="mt-2 text-sm text-muted">{t('create.subtitle')}</p>
        </div>

        {error && (
          <div className="mb-4 rounded-md bg-danger-soft p-4">
            <p className="text-sm font-medium text-danger-fg">{error}</p>
          </div>
        )}

        <form id={feedback.id} onSubmit={handleSubmit} className="space-y-6">
          <div>
            <label
              htmlFor="name"
              className="block text-sm font-medium text-muted"
            >
              {t('create.name')} <span className="text-danger">*</span>
            </label>
            <input
              id="name"
              name="name"
              type="text"
              {...feedback.field('name')}
              value={formData.name}
              onChange={handleInputChange}
              dir="ltr"
              placeholder={t('create.namePlaceholder')}
              required
              className="mt-1 block w-full rounded-md border border-line-strong px-3 py-2 text-fg placeholder-gray-400 focus:border-accent focus:ring-accent sm:text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="description"
              className="block text-sm font-medium text-muted"
            >
              {t('create.description')}
            </label>
            <textarea
              id="description"
              name="description"
              {...feedback.field('description')}
              value={formData.description}
              onChange={handleInputChange}
              placeholder={t('create.descriptionPlaceholder')}
              rows={3}
              className="mt-1 block w-full rounded-md border border-line-strong px-3 py-2 text-fg placeholder-gray-400 focus:border-accent focus:ring-accent sm:text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="protocol"
              className="block text-sm font-medium text-muted"
            >
              {t('create.protocol')}
            </label>
            <select
              id="protocol"
              name="protocol"
              {...feedback.field('protocol')}
              value={formData.protocol}
              onChange={handleInputChange}
              className="mt-1 block w-full rounded-md border border-line-strong px-3 py-2 text-fg focus:border-accent focus:ring-accent sm:text-sm"
            >
              <option value="openid-connect">{t('create.oidc')}</option>
            </select>
          </div>

          {feedback.message}
          <div className="flex gap-3 pt-4">
            <button
              type="button"
              onClick={() => navigate(`/console/realms/${name}/client-scopes`)}
              className="flex-1 rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
            >
              {t('common:actions.cancel')}
            </button>
            <Button type="submit" loading={mutation.isPending}>
              {t('create.submit')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
