import { useCallback, useRef } from 'react';
import { useMutation, type UseMutationOptions, type UseMutationResult } from '@tanstack/react-query';
import { useNotify, type NoticeMessage } from './useNotify';

type Feedback =
  | { success: NoticeMessage; feedback?: never }
  | { feedback: 'local'; success?: never };

export function useActionMutation<Data, Variables = void, Context = unknown>(
  options: UseMutationOptions<Data, Error, Variables, Context> & Feedback,
): UseMutationResult<Data, Error, Variables, Context> {
  const { feedback, success, onSuccess, ...rest } = options;
  const notify = useNotify();
  const mutation = useMutation<Data, Error, Variables, Context>({
    ...rest,
    // 'notice' opts this mutation into the automatic failure notice.
    meta: { ...options.meta, feedback: feedback ?? 'notice' },
    onSuccess: async (...args) => {
      await onSuccess?.(...args);
      if (success) notify('success', success);
    },
  });

  // A disabled button alone leaves a gap before React's next render, and
  // cannot guard Enter, programmatic submits or a second trigger.
  const inFlight = useRef<Promise<Data> | null>(null);
  const { mutateAsync: execute } = mutation;
  const mutateAsync = useCallback<typeof execute>((...args) => {
    if (!inFlight.current) {
      inFlight.current = execute(...args).finally(() => {
        inFlight.current = null;
      });
    }
    return inFlight.current;
  }, [execute]);
  const mutate = useCallback<typeof mutation.mutate>((...args) => {
    void mutateAsync(...args).catch(() => { /* Observed through mutation state. */ });
  }, [mutateAsync]);
  return { ...mutation, mutate, mutateAsync };
}
