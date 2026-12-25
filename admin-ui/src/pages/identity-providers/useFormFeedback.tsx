import { useEffect, useId } from 'react';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { Alert } from '../../components/ui';

/** Associate field errors with their controls, including fields in nested settings panels. */
export function useFormFeedback(error: Error | null, fallback?: string) {
  const id = useId();
  const failure =
    error && !isAuthInterruption(error)
      ? normalizeApiError(error, { fallback })
      : null;

  useEffect(() => {
    if (error) {
      document
        .querySelector<HTMLElement>(
          `[aria-describedby^="${id}-"]:not(:disabled)`,
        )
        ?.focus();
    }
  }, [id, error]);

  function field(path: string, hint?: string) {
    const invalid = !!failure?.fieldErrors[path];
    return {
      'aria-invalid': invalid || undefined,
      'aria-describedby': invalid
        ? [`${id}-${path}`, hint].filter(Boolean).join(' ')
        : hint,
    };
  }

  function message(path: string) {
    const messages = failure?.fieldErrors[path];
    return (
      messages && (
        <span
          className="mt-1 block text-xs text-danger-fg"
          id={`${id}-${path}`}
        >
          {messages.join(' ')}
        </span>
      )
    );
  }

  return {
    field,
    message,
    summary: failure && <Alert>{failure.message}</Alert>,
  };
}
