import { useEffect, useRef, useState } from 'react';
import { claimForbidden, isAuthInterruption } from '../api/client';
import { normalizeApiError } from '../api/errors';
import { markInlineFeedback } from '../utils/getErrorMessage';
import { Alert, Button } from './ui';
import { useT } from '../i18n';

interface ConfirmDialogProps {
  isOpen?: boolean;
  open?: boolean;
  title: string;
  message: React.ReactNode;
  onConfirm: (() => void) | (() => Promise<unknown>);
  onCancel?: () => void;
  onClose?: () => void;
  confirmText?: string;
  confirmDisabled?: boolean;
}

export default function ConfirmDialog(props: ConfirmDialogProps) {
  return (props.isOpen ?? props.open) ? <OpenDialog {...props} /> : null;
}

function OpenDialog({
  title,
  message,
  onConfirm,
  onCancel,
  onClose,
  confirmText,
  confirmDisabled,
}: ConfirmDialogProps) {
  const { t } = useT('common');
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const handleClose = onClose ?? onCancel;

  async function confirm() {
    if (confirmDisabled || submitting.current) return;
    submitting.current = true;
    setFailure(undefined);
    try {
      const result = onConfirm();
      // Existing synchronous callbacks manage their own open state.
      if (!result || typeof result.then !== 'function') return;
      setPending(true);
      dialogRef.current?.focus();
      await result;
      handleClose?.();
    } catch (error) {
      claimForbidden(error);
      markInlineFeedback(error);
      if (!isAuthInterruption(error)) setFailure(normalizeApiError(error).message);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  // Move focus into the dialog when it opens; restore focus when it closes.
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();

    return () => {
      previouslyFocused?.focus();
    };
  }, []);

  // Trap focus inside the dialog while it is open.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (!submitting.current) handleClose?.();
        return;
      }
      if (e.key !== 'Tab') return;
      if (submitting.current) {
        e.preventDefault();
        return;
      }

      const dialog = dialogRef.current;
      if (!dialog) return;

      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => !el.hasAttribute('disabled'));

      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (e.shiftKey) {
        if (document.activeElement === first || document.activeElement === dialog) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [handleClose]);

  const titleId = 'confirm-dialog-title';
  const descId = 'confirm-dialog-desc';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/50"
        onClick={() => { if (!submitting.current) handleClose?.(); }}
        aria-hidden="true"
      />
      {/* Dialog panel */}
      <div
        ref={dialogRef}
        role="alertdialog"
        tabIndex={-1}
        aria-busy={pending}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="relative z-10 w-full max-w-md rounded-lg bg-surface p-6 shadow-lift [[data-theme=midnight]_&]:bg-canvas"
      >
        <h3 id={titleId} className="text-lg font-semibold text-fg">{title}</h3>
        <p id={descId} className="mt-2 text-sm text-muted">{message}</p>
        {failure && <Alert className="mt-4">{failure}</Alert>}
        <div className="mt-6 flex justify-end gap-3">
          <Button
            ref={cancelRef}
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={handleClose}
          >
            {t('actions.cancel')}
          </Button>
          <Button
            type="button"
            variant="dangerSolid"
            onClick={confirm}
            loading={pending}
            disabled={confirmDisabled}
          >
            {confirmText ?? t('actions.confirm')}
          </Button>
        </div>
      </div>
    </div>
  );
}
