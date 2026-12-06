import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createPolicy, type PolicyInput } from '../../api/authorization';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useT } from '../../i18n';
import PolicyFormFields from './PolicyFormFields';
import { emptyPolicyForm, policyInputFrom, type PolicyFormErrors } from './policyForm';

export default function PolicyCreatePage() {
  const { name } = useParams<{ name: string }>();
  const { t } = useT('authorization');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [form, setForm] = useState(emptyPolicyForm);
  const [errors, setErrors] = useState<PolicyFormErrors>({});

  const createMutation = useMutation({
    mutationFn: (input: PolicyInput) => createPolicy(name!, input),
    onSuccess: (policy) => {
      queryClient.invalidateQueries({ queryKey: ['policies', name] });
      navigate(`/console/realms/${name}/authorization-policies/${policy.id}`);
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const { input, errors: found } = policyInputFrom(form, false);
    setErrors(found);
    if (input) createMutation.mutate(input);
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-fg">{t('create.title')}</h1>

      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <PolicyFormFields form={form} errors={errors} onChange={setForm} />

        {createMutation.isError && (
          <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
            {getErrorMessage(createMutation.error, t('create.failed'))}
          </div>
        )}

        <div className="flex justify-end gap-3">
          <button
            type="button"
            onClick={() => navigate(`/console/realms/${name}/authorization-policies`)}
            className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('common:actions.cancel')}
          </button>
          <button
            type="submit"
            disabled={createMutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {createMutation.isPending ? t('create.creating') : t('create.title')}
          </button>
        </div>
      </form>
    </div>
  );
}
