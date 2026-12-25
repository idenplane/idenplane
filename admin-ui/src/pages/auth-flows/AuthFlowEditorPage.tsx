import { useState, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import {
  getAuthFlowById,
  updateAuthFlow,
  getFlowValidationErrors,
  type FlowStep,
  validateAuthFlow,
  type AuthFlow,
} from '../../api/authFlows';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { Alert, Button, QueryState } from '../../components/ui';
import FlowCanvas from '../../components/flow-editor/FlowCanvas';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT, type Translator } from '../../i18n';

export default function AuthFlowEditorPage() {
  const { t } = useT('auth-flows');
  const { name, flowId } = useParams<{ name: string; flowId: string }>();
  const query = useQuery({
    meta: { feedback: 'local' },
    queryKey: ['auth-flow', name, flowId],
    queryFn: () => getAuthFlowById(name!, flowId!),
    enabled: !!name && !!flowId,
  });

  return (
    <QueryState
      query={query}
      loading={t('editor.loading')}
      failed={t('editor.loadFailed')}
      notFound={t('editor.notFound')}
    >
      {name && query.data && (
        <FlowEditor key={name + '/' + flowId} name={name} flow={query.data} />
      )}
    </QueryState>
  );
}

function FlowEditor({ name, flow }: { name: string; flow: AuthFlow }) {
  const canWrite = useCanWriteRealm();
  const { t } = useT('auth-flows');
  const navigate = useNavigate();
  const notify = useNotify();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<AuthFlow | null>(null);
  const [isPreview, setIsPreview] = useState(false);
  const current = draft ?? flow;
  const draftSteps = current.steps;
  const isDirty = !!draft;

  const validation = useActionMutation({
    feedback: 'local',
    mutationFn: () => validateAuthFlow(name, flow.id),
  });
  const saveMutation = useActionMutation({
    feedback: 'local',
    mutationFn: () =>
      updateAuthFlow(name, flow.id, {
        name: current.name,
        description: current.description ?? '',
        isDefault: current.isDefault,
        steps: draftSteps,
      }),
    onSuccess: (updated) => {
      notify('success', ['auth-flows', 'editor.saved']);
      qc.setQueryData(['auth-flow', name, flow.id], updated);
      qc.invalidateQueries({ queryKey: ['auth-flows', name] });
      setDraft(null);
    },
  });
  const failure = saveMutation.error ?? validation.error;
  const error =
    failure && !isAuthInterruption(failure)
      ? normalizeApiError(failure, {})
      : null;
  const validationErrors =
    validation.data?.errors ?? (error ? getFlowValidationErrors(failure) : []);
  const editor = useRef<HTMLDivElement>(null);
  const nameInvalid = !!error?.fieldErrors.name || error?.kind === 'conflict';
  useEffect(() => {
    if (failure || validation.data?.valid === false) {
      const invalid = editor.current?.querySelector<HTMLElement>(
        '[aria-invalid="true"]',
      );
      (
        invalid ?? editor.current?.querySelector<HTMLElement>('#flow-errors')
      )?.focus();
    }
  }, [failure, validation.data]);
  const busy = saveMutation.isPending || validation.isPending;

  function update(patch: Partial<AuthFlow>) {
    if (busy || !canWrite) return;
    validation.reset();
    saveMutation.reset();
    setDraft({ ...current, ...patch });
  }

  function handleStepsChange(steps: FlowStep[]) {
    update({ steps });
  }

  return (
    <div ref={editor} className="flex h-[calc(100vh-8rem)] flex-col">
      {/* Toolbar */}
      <div className="flex flex-wrap shrink-0 items-center gap-3 border-b border-line bg-surface px-4 py-3">
        {/* Back */}
        <button
          onClick={() => navigate(`/console/realms/${name}/auth-flows`)}
          className="flex items-center gap-1 rounded px-2 py-1.5 text-sm text-subtle hover:bg-hover hover:text-fg"
        >
          <svg
            className="h-4 w-4 rtl:-scale-x-100"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M15 19l-7-7 7-7"
            />
          </svg>
          {t('editor.back')}
        </button>

        <div className="h-5 w-px bg-active" />

        {/* Flow name */}
        <input
          value={current.name}
          disabled={!canWrite || busy}
          aria-invalid={nameInvalid}
          aria-describedby={nameInvalid ? 'flow-errors' : undefined}
          onChange={(e) => update({ name: e.target.value })}
          className="rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-fg focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          placeholder={t('editor.name')}
          aria-label={t('editor.name')}
        />

        {/* Default badge toggle */}
        <label className="flex cursor-pointer items-center gap-1.5 text-sm text-muted select-none">
          <input
            type="checkbox"
            checked={current.isDefault}
            disabled={!canWrite || busy}
            onChange={(e) => update({ isDefault: e.target.checked })}
            className="rounded border-line-strong text-accent focus:ring-accent"
          />
          <span title={t('editor.defaultHint')}>{t('defaultDeprecated')}</span>
        </label>

        <div className="flex-1" />

        {/* Dirty indicator */}
        {isDirty && (
          <span className="text-xs text-warning">{t('editor.unsaved')}</span>
        )}

        {/* Preview toggle */}
        <button
          onClick={() => setIsPreview(!isPreview)}
          className={`rounded-md border px-3 py-1.5 text-sm font-medium transition-colors ${
            isPreview
              ? 'border-accent-soft bg-accent-soft text-accent'
              : 'border-line-strong bg-surface text-muted hover:bg-hover'
          }`}
        >
          {isPreview ? t('editor.exitPreview') : t('editor.preview')}
        </button>

        {canWrite && (
          <Button
            variant="secondary"
            onClick={() => validation.mutate()}
            disabled={isDirty || saveMutation.isPending}
            loading={validation.isPending}
          >
            {t('editor.validate')}
          </Button>
        )}
        {!isPreview && (
          <Button
            onClick={() => saveMutation.mutate()}
            disabled={!canWrite || !isDirty || validation.isPending}
            loading={saveMutation.isPending}
          >
            {t('common:actions.save')}
          </Button>
        )}
      </div>

      {/* Description row */}
      {!isPreview && (
        <div className="shrink-0 border-b border-line bg-sunken px-4 py-2">
          <input
            value={current.description ?? ''}
            disabled={!canWrite || busy}
            aria-invalid={!!error?.fieldErrors.description}
            aria-describedby={
              error?.fieldErrors.description ? 'flow-errors' : undefined
            }
            onChange={(e) => update({ description: e.target.value })}
            placeholder={t('editor.descriptionPlaceholder')}
            className="w-full bg-transparent text-sm text-muted placeholder-gray-400 focus:outline-none"
            aria-label={t('editor.description')}
          />
        </div>
      )}

      {validation.data?.valid && (
        <Alert role="status" variant="success">
          {t('editor.valid')}
        </Alert>
      )}
      {(error || validation.data?.valid === false) && (
        <Alert
          id="flow-errors"
          tabIndex={-1}
          className="max-h-48 overflow-auto"
        >
          {error?.message ?? t('editor.invalid')}
          {validationErrors.length > 0 && (
            <ul
              className="mt-1 list-disc ps-5"
              data-testid="flow-validation-errors"
            >
              {validationErrors.map((e, i) => (
                <li key={`${e.path}-${e.code}-${i}`}>
                  <span className="font-mono text-xs">
                    {describePath(e.path, draftSteps, t)}
                  </span>
                  : {e.message}
                </li>
              ))}
            </ul>
          )}
        </Alert>
      )}

      {/* Canvas area */}
      <div className="flex-1 overflow-hidden" inert={busy}>
        <FlowCanvas
          steps={draftSteps}
          readOnly={!canWrite}
          onChange={handleStepsChange}
          isPreview={isPreview}
        />
      </div>

      {/* Preview footer */}
      {isPreview && (
        <div className="shrink-0 border-t border-line bg-sunken px-4 py-3">
          <p className="text-xs text-subtle">{t('editor.previewNote')}</p>
        </div>
      )}
    </div>
  );
}

/** `steps[1].config.digits` -> `Step "otp" (#2) config.digits`, for readable inline errors. */
function describePath(
  path: string,
  steps: FlowStep[],
  t: Translator<'auth-flows'>['t'],
): string {
  const m = /^steps\[(\d+)\]\.?(.*)$/.exec(path);
  if (!m) return path;
  const index = Number(m[1]);
  const step = steps[index];
  const label = step
    ? t('editor.stepPath', { id: step.id, number: index + 1 })
    : t('editor.stepPathUnknown', { number: index + 1 });
  return m[2] ? `${label} ${m[2]}` : label;
}
