import { useState, type ComponentProps } from 'react';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import ConfirmDialog from '../../components/ConfirmDialog';

type Props = Pick<
  ComponentProps<typeof ConfirmDialog>,
  'isOpen' | 'title' | 'message' | 'confirmText'
> & {
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
};

/** Keep a specific server reason beside the dialog's translated summary. */
export default function ActionConfirmDialog({
  message,
  onConfirm,
  onClose,
  ...props
}: Props) {
  const [reason, setReason] = useState<string>();

  async function confirm() {
    setReason(undefined);
    try {
      await onConfirm();
    } catch (error) {
      if (!isAuthInterruption(error)) {
        const detail = normalizeApiError(error, {}).message;
        if (detail !== normalizeApiError(error).message) setReason(detail);
      }
      throw error;
    }
  }

  return (
    <ConfirmDialog
      {...props}
      message={
        <>
          {message}
          {reason && (
            <span className="mt-2 block break-words text-danger-fg">
              {reason}
            </span>
          )}
        </>
      }
      onConfirm={confirm}
      onClose={() => {
        setReason(undefined);
        onClose();
      }}
    />
  );
}
