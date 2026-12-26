import { useEffect, useRef } from 'react';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';

export function useFormFailure(error: unknown, confirming: boolean) {
  const formRef = useRef<HTMLFormElement>(null);
  const failure =
    error && !isAuthInterruption(error) ? normalizeApiError(error, {}) : null;
  useEffect(() => {
    if (error && !confirming) {
      formRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
    }
  }, [error, confirming]);
  return { formRef, failure, errors: failure?.fieldErrors ?? {} };
}
