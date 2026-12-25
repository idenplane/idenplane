import { useEffect } from 'react';
import { isAuthInterruption } from '../../../api/client';
import { normalizeApiError } from '../../../api/errors';
import { useWizard } from '../../../context/WizardContext';

export function useWizardFields(error: Error | null) {
  const { formRef, busy } = useWizard();
  const failure =
    error && !isAuthInterruption(error) ? normalizeApiError(error) : null;

  useEffect(() => {
    if (error && !busy) {
      formRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
    }
  }, [busy, error, formRef]);

  return (name: string) => {
    const messages = failure?.fieldErrors[name];
    return (
      messages &&
      ({
        'aria-invalid': true,
        'aria-description': messages.join(' '),
      } as const)
    );
  };
}
