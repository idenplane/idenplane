import { useEffect, useId } from 'react';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { Alert } from '../../components/ui';

export function useFormFeedback(error: unknown, sensitive: string[] = []) {
  const id = useId();
  const failure =
    error && !isAuthInterruption(error) ? normalizeApiError(error, {}) : null;
  useEffect(() => {
    if (error)
      document
        .getElementById(id)
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [error, id]);
  function field(name: string) {
    const paths = Object.keys(failure?.fieldErrors ?? {}).filter(
      (path) =>
        path === name ||
        path.startsWith(name + '[') ||
        path.startsWith(name + '.'),
    );
    return {
      'aria-invalid': paths.length ? true : undefined,
      'aria-describedby': paths.length
        ? paths.map((path) => id + path).join(' ')
        : undefined,
    };
  }
  const reason =
    failure &&
    sensitive.some((value) => value && failure.message.includes(value))
      ? normalizeApiError(error).message
      : failure?.message;
  const message = failure && (
    <Alert>
      {reason}
      {Object.entries(failure.fieldErrors).map(([name, messages]) => (
        <p key={name} id={id + name}>
          {messages.join(' ')}
        </p>
      ))}
    </Alert>
  );
  return { id, field, message };
}
