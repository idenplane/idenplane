import { useEffect, useId } from 'react';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { Alert } from '../../components/ui';

export function useFormFailure(error: unknown, fallback: string) {
  const id = useId();
  const failure =
    error && !isAuthInterruption(error)
      ? normalizeApiError(error, { fallback })
      : null;
  const fields = failure?.fieldErrors ?? {};

  useEffect(() => {
    if (error)
      document
        .getElementById(id)
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [error, id]);

  // A single control can represent several paths, e.g. devices.0.name.
  function field(name: string) {
    const paths = Object.keys(fields).filter(
      (path) =>
        path === name ||
        path.startsWith(name + '.') ||
        path.startsWith(name + '['),
    );
    if (!paths.length) return {};
    return {
      'aria-invalid': true,
      'aria-describedby': paths.map((path) => id + path).join(' '),
    };
  }

  const alert = failure && (
    <Alert>
      {failure.message}
      {Object.entries(fields).map(([path, messages]) => (
        <p key={path} id={id + path}>
          {messages.join(' ')}
        </p>
      ))}
    </Alert>
  );

  return { id, field, alert };
}
