import { useState, type FormEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { createPolicy, type PolicyInput } from '../../api/authorization';
import { isAuthInterruption } from '../../api/client';
import { useActionMutation } from '../../hooks/useActionMutation';
import { Alert, Button } from '../../components/ui';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useT } from '../../i18n';
import PolicyFormFields from './PolicyFormFields';
import {
  emptyPolicyForm,
  policyInputFrom,
  type PolicyFormErrors,
} from './policyForm';

export default function PolicyCreatePage() {
  const { name } = useParams<{ name: string }>();
  const { t } = useT('authorization');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [form, setForm] = useState(emptyPolicyForm);
  const [errors, setErrors] = useState<PolicyFormErrors>({});

  const createMutation = useActionMutation({
    success: ['authorization', 'create.success'],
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
    else createMutation.reset();
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-fg">{t('create.title')}</h1>

      <form
        onSubmit={handleSubmit}
        className="space-y-6 rounded-lg border border-line bg-surface p-6 shadow-sm"
      >
        <PolicyFormFields
          form={form}
          errors={errors}
          failure={createMutation.error}
          onChange={setForm}
        />

        {createMutation.isError &&
          !isAuthInterruption(createMutation.error) && (
            <Alert>
              {getErrorMessage(createMutation.error, t('create.failed'))}
            </Alert>
          )}

        <div className="flex justify-end gap-3">
          <button
            type="button"
            disabled={createMutation.isPending}
            onClick={() =>
              navigate(`/console/realms/${name}/authorization-policies`)
            }
            className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('common:actions.cancel')}
          </button>
          <Button
            type="submit"
            loading={createMutation.isPending}
            loadingLabel={t('create.creating')}
          >
            {t('create.title')}
          </Button>
        </div>
      </form>
    </div>
  );
}
