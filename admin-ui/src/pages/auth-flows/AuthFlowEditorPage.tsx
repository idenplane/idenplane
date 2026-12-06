import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router';
import {
  getAuthFlowById,
  updateAuthFlow,
  getFlowValidationErrors,
  type FlowStep,
  type AuthFlow,
  type FlowValidationError,
} from '../../api/authFlows';
import { getErrorMessage } from '../../utils/getErrorMessage';
import FlowCanvas from '../../components/flow-editor/FlowCanvas';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useT, type Translator } from '../../i18n';

export default function AuthFlowEditorPage() {
  const canWrite = useCanWriteRealm();
  const { t } = useT('auth-flows');
  const { name, flowId } = useParams<{ name: string; flowId: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();

  // ── Remote data ─────────────────────────────────────────

  const { data: remoteFlow, isLoading, error } = useQuery({
    queryKey: ['auth-flow', name, flowId],
    queryFn: () => getAuthFlowById(name!, flowId!),
    enabled: !!name && !!flowId,
  });

  // ── Local draft state ────────────────────────────────────

  const [draftName, setDraftName] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [draftIsDefault, setDraftIsDefault] = useState(false);
  const [draftSteps, setDraftSteps] = useState<FlowStep[]>([]);
  const [isDirty, setIsDirty] = useState(false);
  const [isPreview, setIsPreview] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<FlowValidationError[]>([]);

  // Seed the editable draft from fetched data when the loaded flow changes.
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededFlow, setSeededFlow] = useState(remoteFlow);
  if (remoteFlow && remoteFlow !== seededFlow) {
    setSeededFlow(remoteFlow);
    setDraftName(remoteFlow.name);
    setDraftDescription(remoteFlow.description ?? '');
    setDraftIsDefault(remoteFlow.isDefault);
    setDraftSteps(remoteFlow.steps);
    setIsDirty(false);
  }

  // ── Save mutation ────────────────────────────────────────

  const saveMutation = useMutation({
    mutationFn: (flow: Partial<AuthFlow>) =>
      updateAuthFlow(name!, flowId!, {
        name: flow.name,
        description: flow.description ?? undefined,
        isDefault: flow.isDefault,
        steps: flow.steps,
      }),
    onSuccess: (updated) => {
      qc.setQueryData(['auth-flow', name, flowId], updated);
      qc.invalidateQueries({ queryKey: ['auth-flows', name] });
      setIsDirty(false);
      setSaveError(null);
      setValidationErrors([]);
    },
    onError: (err) => {
      setSaveError(getErrorMessage(err));
      setValidationErrors(getFlowValidationErrors(err));
    },
  });

  function handleSave() {
    setSaveError(null);
    setValidationErrors([]);
    saveMutation.mutate({
      name: draftName,
      description: draftDescription,
      isDefault: draftIsDefault,
      steps: draftSteps,
    });
  }

  function handleStepsChange(steps: FlowStep[]) {
    setDraftSteps(steps);
    setIsDirty(true);
  }

  function handleNameChange(value: string) {
    setDraftName(value);
    setIsDirty(true);
  }

  function handleDescriptionChange(value: string) {
    setDraftDescription(value);
    setIsDirty(true);
  }

  function handleIsDefaultChange(value: boolean) {
    setDraftIsDefault(value);
    setIsDirty(true);
  }

  // ── Render states ────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-subtle">{t('editor.loading')}</div>
      </div>
    );
  }

  if (error || !remoteFlow) {
    return (
      <div className="rounded-md bg-danger-soft p-4 text-sm text-danger-fg">
        {t('editor.loadFailed')}
      </div>
    );
  }

  // ── Main editor ──────────────────────────────────────────

  return (
    <div className="flex h-[calc(100vh-8rem)] flex-col">
      {/* Toolbar */}
      <div className="flex shrink-0 items-center gap-3 border-b border-line bg-surface px-4 py-3">
        {/* Back */}
        <button
          onClick={() => navigate(`/console/realms/${name}/auth-flows`)}
          className="flex items-center gap-1 rounded px-2 py-1.5 text-sm text-subtle hover:bg-hover hover:text-fg"
        >
          <svg className="h-4 w-4 rtl:-scale-x-100" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
          {t('editor.back')}
        </button>

        <div className="h-5 w-px bg-active" />

        {/* Flow name */}
        <input
          value={draftName}
          onChange={(e) => handleNameChange(e.target.value)}
          className="rounded-md border border-line-strong px-3 py-1.5 text-sm font-medium text-fg focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          placeholder={t('editor.name')}
          aria-label={t('editor.name')}
        />

        {/* Default badge toggle */}
        <label className="flex cursor-pointer items-center gap-1.5 text-sm text-muted select-none">
          <input
            type="checkbox"
            checked={draftIsDefault}
            onChange={(e) => handleIsDefaultChange(e.target.checked)}
            className="rounded border-line-strong text-accent focus:ring-accent"
          />
          <span title={t('editor.defaultHint')}>
            {t('defaultDeprecated')}
          </span>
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

        {/* Save */}
        {!isPreview && (
          <button
            onClick={handleSave}
            disabled={!canWrite || saveMutation.isPending || !isDirty}
            className="rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {saveMutation.isPending ? t('saving') : t('common:actions.save')}
          </button>
        )}
      </div>

      {/* Description row */}
      {!isPreview && (
        <div className="shrink-0 border-b border-line bg-sunken px-4 py-2">
          <input
            value={draftDescription}
            onChange={(e) => handleDescriptionChange(e.target.value)}
            placeholder={t('editor.descriptionPlaceholder')}
            className="w-full bg-transparent text-sm text-muted placeholder-gray-400 focus:outline-none"
            aria-label={t('editor.description')}
          />
        </div>
      )}

      {/* Error banner */}
      {saveError && (
        <div className="shrink-0 border-b border-danger-soft bg-danger-soft px-4 py-2 text-sm text-danger-fg">
          {saveError}
          {validationErrors.length > 0 && (
            <ul className="mt-1 list-disc ps-5" data-testid="flow-validation-errors">
              {validationErrors.map((e, i) => (
                <li key={`${e.path}-${e.code}-${i}`}>
                  <span className="font-mono text-xs">{describePath(e.path, draftSteps, t)}</span>:{' '}
                  {e.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Canvas area */}
      <div className="flex-1 overflow-hidden">
        <FlowCanvas
          steps={draftSteps}
          onChange={handleStepsChange}
          isPreview={isPreview}
        />
      </div>

      {/* Preview footer */}
      {isPreview && (
        <div className="shrink-0 border-t border-line bg-sunken px-4 py-3">
          <p className="text-xs text-subtle">
            {t('editor.previewNote')}
          </p>
        </div>
      )}
    </div>
  );
}

/** `steps[1].config.digits` -> `Step "otp" (#2) config.digits`, for readable inline errors. */
function describePath(path: string, steps: FlowStep[], t: Translator<'auth-flows'>['t']): string {
  const m = /^steps\[(\d+)\]\.?(.*)$/.exec(path);
  if (!m) return path;
  const index = Number(m[1]);
  const step = steps[index];
  const label = step
    ? t('editor.stepPath', { id: step.id, number: index + 1 })
    : t('editor.stepPathUnknown', { number: index + 1 });
  return m[2] ? `${label} ${m[2]}` : label;
}
