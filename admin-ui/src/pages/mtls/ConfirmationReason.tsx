import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';

// ConfirmDialog reports a translated summary. Keep a more specific API reason local.
export function ConfirmationReason({ error }: { error: unknown }) {
  if (!error || isAuthInterruption(error)) return null;
  const { message } = normalizeApiError(error, {});
  if (message === normalizeApiError(error).message) return null;
  return (
    <span className="mt-2 block break-words text-danger-fg">{message}</span>
  );
}
