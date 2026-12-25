import { useEffect, useId } from 'react';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';

export function useFormError(failure: Error | null, fallback?: string) {
  const formId = useId();
  const id = useId();
  const error =
    failure && !isAuthInterruption(failure)
      ? normalizeApiError(failure, { fallback })
      : null;
  useEffect(() => {
    if (failure)
      document
        .getElementById(formId)
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [failure, formId]);
  function field(name: string, related = false) {
    const invalid =
      error &&
      (related ||
        Object.keys(error.fieldErrors).some(
          (key) =>
            key === name ||
            key.startsWith(name + '.') ||
            key.startsWith(name + '['),
        ));
    return invalid
      ? { 'aria-invalid': true as const, 'aria-describedby': id }
      : {};
  }
  return { formId, id, error, field };
}
