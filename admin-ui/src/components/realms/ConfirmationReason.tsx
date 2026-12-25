import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';

/** ConfirmDialog already announces the translated summary. Keep any extra server detail inline. */
export default function ConfirmationReason({ error }: { error: Error | null }) {
  if (!error || isAuthInterruption(error)) return null;
  const detail = normalizeApiError(error, {}).message;
  if (detail === normalizeApiError(error).message) return null;
  return (
    <span dir="auto" className="mt-2 block break-words text-danger-fg">
      {detail}
    </span>
  );
}
