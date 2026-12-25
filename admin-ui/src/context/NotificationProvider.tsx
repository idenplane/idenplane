import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { notifyManager, useQueryClient } from '@tanstack/react-query';
import { claimForbidden, isAuthInterruption } from '../api/client';
import { normalizeApiError } from '../api/errors';
import { roleLabel } from '../auth/permissions';
import { Alert, Icons } from '../components/ui';
import { NotificationContext, type NoticeLevel, type Notify } from '../hooks/useNotify';
import { usePermissions } from '../hooks/usePermissions';
import { hasInlineFeedback } from '../utils/getErrorMessage';
import { hasTranslation, isNamespaceLoaded, loadNamespace, translate, useT, type TranslationKey } from '../i18n';

interface Notice {
  id: number;
  level: NoticeLevel;
  text: string;
  forbidden: boolean;
}

const VISIBLE = 3;
const MAX_QUEUED = 3;

function SignedInRole() {
  const permissions = usePermissions();
  const { t } = useT('layout');
  return permissions.known && (
    <p className="mt-1 text-xs">{t('forbidden.signedInAs', { role: roleLabel(permissions) })}</p>
  );
}

function Toast({ notice, dismiss }: { notice: Notice; dismiss: (id: number) => void }) {
  const { t } = useT('common');
  const { id, level, text, forbidden } = notice;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const error = level === 'error';

  useEffect(() => {
    if (error || hovered || focused) return;
    const timer = window.setTimeout(() => dismiss(id), level === 'success' ? 5000 : 8000);
    return () => window.clearTimeout(timer);
  }, [dismiss, error, focused, hovered, id, level]);

  return (
    <Alert
      variant={error ? 'danger' : level}
      role={error ? 'alert' : 'status'}
      aria-live={error ? 'assertive' : 'polite'}
      aria-atomic="true"
      className="pointer-events-auto"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          dismiss(id);
        }
      }}
    >
      <div className="flex items-start gap-3 text-start">
        <div className="min-w-0 flex-1 break-words">
          {text}
          {forbidden && <SignedInRole />}
        </div>
        <button
          type="button"
          aria-label={t('actions.dismiss')}
          className="rounded p-1 hover:bg-hover focus-visible:outline-2"
          onClick={() => dismiss(id)}
        >
          <Icons.X className="h-4 w-4" />
        </button>
      </div>
    </Alert>
  );
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const nextId = useRef(0);
  const [notices, setNotices] = useState<Notice[]>([]);
  const dismiss = useCallback((id: number) => {
    setNotices((items) => items.filter((item) => item.id !== id));
  }, []);
  const enqueue = useCallback((level: NoticeLevel, text: string, forbidden = false) => {
    const notice = { id: nextId.current++, level, text, forbidden };
    setNotices((items) => {
      if (items.some((item) => item.level === level && item.text === text)) return items;
      if (items.length < VISIBLE + MAX_QUEUED) return [...items, notice];
      // Don't evict a visible, possibly focused notice. Prefer errors over
      // transient messages in the waiting list during a burst of requests.
      const replace = items.findIndex((item, index) => index >= VISIBLE && item.level !== 'error');
      if (replace < 0) return items;
      return [...items.filter((_, index) => index !== replace), notice];
    });
  }, []);
  const notify = useCallback<Notify>((level, [ns, key]) => {
    function show() {
      if (!hasTranslation(ns, key)) return;
      // Destructuring loses the association between the namespace and its key.
      const text = translate(ns, key as TranslationKey<typeof ns>);
      if (typeof text === 'string' && !text.includes('{{')) enqueue(level, text);
    }
    if (isNamespaceLoaded(ns)) show();
    else void loadNamespace(ns).then(show, () => enqueue('error', translate('common', 'errors.loadFailed')));
  }, [enqueue]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (/^\/console\/login\/?$/.test(url.pathname) && url.searchParams.get('expired') === '1') {
      url.searchParams.delete('expired');
      window.history.replaceState(window.history.state, '', url);
      notify('warning', ['common', 'errors.expired']);
    }
  }, [notify]);

  useEffect(() => {
    // Cache events include mutations whose initiating page already unmounted.
    function report(error: unknown, feedback: unknown) {
      if (isAuthInterruption(error)) return;
      claimForbidden(error);
      if (feedback === 'local') return;
      const failure = normalizeApiError(error);
      const forbidden = failure.kind === 'forbidden';
      // Only useActionMutation opts into a notice for every failure. A page
      // not yet moved keeps its own messages, so nothing is shown twice. A
      // refusal was always announced for the whole console and still is.
      if (feedback !== 'notice' && !forbidden) return;
      // Let observers render their existing inline messages first.
      notifyManager.schedule(() => queueMicrotask(() => {
        if (!hasInlineFeedback(error)) enqueue('error', failure.message, forbidden);
      }));
    }

    const mutations = client.getMutationCache().subscribe((event) => {
      if (event.type !== 'updated') return;
      if (event.action.type === 'failed') claimForbidden(event.action.error);
      if (event.action.type === 'error') {
        report(event.action.error, event.mutation.meta?.feedback);
      }
    });
    const queries = client.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated') return;
      if (event.action.type === 'failed') claimForbidden(event.action.error);
      if (event.action.type === 'error') {
        report(event.action.error, event.query.meta?.feedback === 'local' ? 'local' : undefined);
      }
    });
    return () => { mutations(); queries(); };
  }, [client, enqueue]);

  return (
    <NotificationContext.Provider value={notify}>
      {children}
      <div className="pointer-events-none fixed bottom-4 end-4 z-[60] flex w-96 max-w-[calc(100%-2rem)] flex-col gap-2">
        {notices.slice(0, VISIBLE).map((notice) => (
          <div key={notice.id} className="rounded-md bg-canvas shadow-float">
            <Toast notice={notice} dismiss={dismiss} />
          </div>
        ))}
      </div>
    </NotificationContext.Provider>
  );
}
