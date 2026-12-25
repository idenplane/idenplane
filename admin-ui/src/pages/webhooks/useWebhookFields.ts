import { useEffect, useRef } from 'react';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { getErrorMessage } from '../../utils/getErrorMessage';

export function useWebhookFields(error: Error | null, fallback: string) {
  const ref = useRef<HTMLFormElement>(null);
  const failure = error && !isAuthInterruption(error) ? error : null;
  const fields = normalizeApiError(failure).fieldErrors;
  useEffect(() => {
    if (failure)
      ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [failure]);
  return {
    ref,
    message: failure && getErrorMessage(failure, fallback),
    field: (name: string) =>
      fields[name] &&
      ({
        'aria-invalid': true,
        'aria-description': fields[name].join(' '),
      } as const),
  };
}
