import { useEffect, useRef } from 'react';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';

export function useFormFailure(error: unknown) {
  const formRef = useRef<HTMLFormElement>(null);
  const failure =
    error && !isAuthInterruption(error) ? normalizeApiError(error, {}) : null;
  useEffect(() => {
    if (error)
      formRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [error]);

  function fieldError(field: string) {
    // Array items (allowedIpRanges[0], scopes.1) share a single editor.
    return (
      Object.entries(failure?.fieldErrors ?? {})
        .filter(
          ([path]) =>
            path === field ||
            path.startsWith(field + '[') ||
            path.startsWith(field + '.'),
        )
        .flatMap(([, messages]) => messages)
        .join(' ') || undefined
    );
  }
  return { formRef, fieldError, failure };
}
