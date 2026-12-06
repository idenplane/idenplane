import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import ConfirmDialog from '../../components/ConfirmDialog';
import {
  getSystemVersion,
  runPreValidation,
  checkConfigCompatibility,
  startUpgrade,
  type UpgradeResult,
  type PreUpgradeCheck,
} from '../../api/upgrade';
import { Ltr } from '../../components/ui';
import { useT } from '../../i18n';

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const CHECK_STATUS = {
  pass: 'checkStatus.pass',
  warn: 'checkStatus.warn',
  fail: 'checkStatus.fail',
} as const;

const STEP_NAMES = ['start.steps.target', 'start.steps.preflight', 'start.steps.review'] as const;

function CheckRow({ check }: { check: PreUpgradeCheck }) {
  const { t } = useT('upgrade');
  const tone =
    check.status === 'pass'
      ? 'bg-success-soft text-success-fg'
      : check.status === 'warn'
        ? 'bg-warning-soft text-warning-fg'
        : 'bg-danger-soft text-danger-fg';

  return (
    <li className="flex items-start gap-3 py-2 border-b border-line last:border-0">
      <span
        className={`px-2 py-0.5 rounded text-xs font-medium uppercase ${tone}`}
      >
        {t(CHECK_STATUS[check.status])}
      </span>
      <div className="min-w-0">
        <p className="text-sm text-fg">{check.message}</p>
        <p className="text-xs text-subtle">
          <Ltr>{check.name}</Ltr>
        </p>
        {check.details && (
          <p className="text-xs text-subtle mt-1 break-words">
            {check.details}
          </p>
        )}
      </div>
    </li>
  );
}

export default function StartUpgradePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t, rich } = useT('upgrade');

  const [step, setStep] = useState(0);
  const [toVersion, setToVersion] = useState('');
  // Simulation is the default action. A real upgrade must be chosen.
  const [dryRun, setDryRun] = useState(true);
  const [force, setForce] = useState(false);
  const [note, setNote] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [typedConfirm, setTypedConfirm] = useState('');
  const [result, setResult] = useState<UpgradeResult | null>(null);

  const versionQuery = useQuery({
    queryKey: ['system-version'],
    queryFn: getSystemVersion,
  });

  const preValidation = useQuery({
    queryKey: ['preValidation'],
    queryFn: runPreValidation,
    enabled: step === 1,
  });

  const compatibility = useQuery({
    queryKey: ['configCompatibility', toVersion],
    queryFn: () => checkConfigCompatibility(toVersion),
    enabled: step === 1 && SEMVER.test(toVersion),
  });

  const mutation = useMutation({
    mutationFn: () =>
      startUpgrade({
        toVersion,
        dryRun,
        force,
        note: note || undefined,
        // Only meaningful for a real upgrade; the server ignores it on dry runs.
        ...(dryRun ? {} : { confirm: toVersion }),
      }),
    retry: false,
    onSuccess: (data) => {
      setResult(data);
      setConfirmOpen(false);
      for (const key of [
        'upgradeStatus',
        'upgradeHistory',
        'migration-history',
        'rollbackCapability',
        'system-version',
      ]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
  });

  const currentVersion = versionQuery.data?.version;
  const versionValid = SEMVER.test(toVersion) && toVersion !== currentVersion;

  const blockingChecks =
    preValidation.data?.checks.filter((c) => c.status === 'fail') ?? [];
  const compatibilityErrors = compatibility.data?.summary.errors ?? 0;
  const preflightBlocked =
    preValidation.data?.canProceed === false || compatibilityErrors > 0;
  // Mirror the server's own gates, so the UI never promises what it will reject.
  const canProceedPastPreflight =
    !preValidation.isLoading &&
    !preValidation.isError &&
    (!preflightBlocked || force);

  // ── Result view ───────────────────────────────────────────────────────────
  if (result) {
    return (
      <div className="max-w-3xl">
        <h1 className="text-2xl font-semibold text-fg mb-1">
          {dryRun ? t('start.result.dryRunComplete') : t('start.result.upgradeComplete')}
        </h1>
        <p className="text-sm text-subtle mb-6">
          <Ltr>
            {result.fromVersion ?? currentVersion} → {result.toVersion}
          </Ltr>
        </p>

        {/* A rollback that ran and failed is the state an operator most needs
            to tell apart from one that ran and worked — the database is left
            modified with no recovery applied. Never report a restore that did
            not happen. */}
        {result.rollbackTriggered && (
          <div className="mb-6 rounded border border-danger-soft bg-danger-soft p-4">
            <p className="text-sm font-medium text-danger-fg">
              {result.rollbackSucceeded === false
                ? t('start.result.rollbackFailedTitle')
                : t('start.result.rollbackTitle')}
            </p>
            <p className="text-sm text-danger-fg mt-1">
              {result.rollbackSucceeded === false
                ? t('start.result.rollbackFailedBody')
                : t('start.result.rollbackBody')}
            </p>
          </div>
        )}

        {result.error && (
          <div className="mb-6 rounded border border-danger-soft bg-danger-soft p-4">
            <p className="text-sm text-danger-fg break-words">{result.error}</p>
          </div>
        )}

        <div className="bg-surface border border-line rounded-lg p-4 mb-6">
          <h2 className="text-sm font-semibold text-fg mb-3">{t('start.result.stages')}</h2>
          <ol className="space-y-2">
            {result.stages.map((s, i) => (
              <li key={`${s.stage}-${i}`} className="flex items-start gap-3">
                <span
                  className={`mt-0.5 px-2 py-0.5 rounded text-xs font-medium ${
                    s.success
                      ? 'bg-success-soft text-success-fg'
                      : 'bg-danger-soft text-danger-fg'
                  }`}
                >
                  {s.success ? t('start.result.stageOk') : t('start.result.stageFail')}
                </span>
                <div className="min-w-0">
                  <p className="text-sm text-fg">
                    <Ltr>{s.stage}</Ltr>
                  </p>
                  <p className="text-xs text-muted break-words">
                    {s.message}
                  </p>
                  {s.details && (
                    <p className="text-xs text-subtle mt-0.5 break-words">
                      {s.details}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </div>

        <div className="flex gap-3">
          <button
            onClick={() => navigate('/console/upgrade')}
            className="px-4 py-2 rounded bg-accent text-white text-sm hover:bg-accent-hover"
          >
            {t('start.result.backToUpgrade')}
          </button>
          {/* Staying put on failure is deliberate: navigating away from a
              failure report is the wrong default. */}
          <button
            onClick={() => {
              setResult(null);
              setStep(0);
            }}
            className="px-4 py-2 rounded border border-line-strong text-muted text-sm hover:bg-hover"
          >
            {t('start.result.startAnother')}
          </button>
        </div>
      </div>
    );
  }

  // ── Wizard ────────────────────────────────────────────────────────────────
  return (
    <div className="max-w-3xl">
      <h1 className="text-2xl font-semibold text-fg mb-1">
        {t('start.title')}
      </h1>
      <p className="text-sm text-subtle mb-6">
        {t('start.stepOf', { step: step + 1, total: 3 })} &middot; {t(STEP_NAMES[step])}
      </p>

      {mutation.isPending && (
        <div className="mb-6 rounded border border-info-soft bg-info-soft p-4">
          <p className="text-sm font-medium text-blue-900">
            {dryRun ? t('start.running.dryRun') : t('start.running.upgrade')}
          </p>
          <p className="text-sm text-info-fg mt-1">
            {t('start.running.hint')}
          </p>
        </div>
      )}

      {/* Step 1 — target */}
      {step === 0 && (
        <div className="bg-surface border border-line rounded-lg p-4 space-y-4">
          <div>
            <p className="text-sm text-subtle">{t('start.target.current')}</p>
            <p className="text-lg font-medium text-fg">
              {versionQuery.isLoading ? t('common:status.loading') : currentVersion ? <Ltr>{currentVersion}</Ltr> : t('unknown')}
            </p>
          </div>

          {versionQuery.data?.databaseUpToDate === false && (
            <div className="rounded border border-warning-soft bg-warning-soft p-3">
              <p className="text-sm font-medium text-yellow-900">
                {t('start.target.pendingMigrations')}
              </p>
              <p className="text-xs text-warning-fg mt-1 break-words">
                <Ltr>{versionQuery.data.pendingMigrations.join(', ')}</Ltr>
              </p>
            </div>
          )}

          <div>
            <label
              htmlFor="toVersion"
              className="block text-sm font-medium text-muted mb-1"
            >
              {t('start.target.targetVersion')}
            </label>
            <input
              id="toVersion"
              value={toVersion}
              onChange={(e) => setToVersion(e.target.value)}
              placeholder="0.4.0"
              dir="ltr"
              className="w-full border border-line-strong rounded px-3 py-2 text-sm"
            />
            {toVersion && !SEMVER.test(toVersion) && (
              <p className="text-xs text-danger mt-1">
                {t('start.target.invalidVersion')}
              </p>
            )}
            {toVersion && toVersion === currentVersion && (
              <p className="text-xs text-danger mt-1">
                {t('start.target.sameVersion')}
              </p>
            )}
          </div>

          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={dryRun}
              onChange={(e) => setDryRun(e.target.checked)}
              className="mt-1"
            />
            <span className="text-sm text-muted">
              {t('start.target.dryRun')}
              <span className="block text-xs text-subtle">{t('start.target.dryRunHint')}</span>
            </span>
          </label>

          <div>
            <label
              htmlFor="note"
              className="block text-sm font-medium text-muted mb-1"
            >
              {t('start.target.note')} <span className="text-subtle">{t('start.target.optional')}</span>
            </label>
            <input
              id="note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('start.target.notePlaceholder')}
              className="w-full border border-line-strong rounded px-3 py-2 text-sm"
            />
          </div>

          <div className="flex justify-end">
            <button
              disabled={!versionValid}
              onClick={() => setStep(1)}
              className="px-4 py-2 rounded bg-accent text-white text-sm disabled:bg-active hover:bg-accent-hover"
            >
              {t('common:actions.next')}
            </button>
          </div>
        </div>
      )}

      {/* Step 2 — preflight */}
      {step === 1 && (
        <div className="bg-surface border border-line rounded-lg p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-fg">
              {t('start.preflight.title')}
            </h2>
            <button
              onClick={() => {
                void preValidation.refetch();
                void compatibility.refetch();
              }}
              className="text-sm text-accent hover:underline"
            >
              {t('start.preflight.rerun')}
            </button>
          </div>

          {preValidation.isLoading && (
            <p className="text-sm text-subtle">{t('start.preflight.running')}</p>
          )}
          {preValidation.isError && (
            <p className="text-sm text-danger">
              {t('start.preflight.failed')}
            </p>
          )}

          {preValidation.data && (
            <ul>
              {preValidation.data.checks.map((c) => (
                <CheckRow key={c.name} check={c} />
              ))}
            </ul>
          )}

          {compatibility.data && compatibility.data.issues.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-fg mt-4 mb-2">
                {t('start.preflight.configuration')}
              </h3>
              <ul className="space-y-1">
                {compatibility.data.issues.map((issue, i) => (
                  <li key={`${issue.path}-${i}`} className="text-sm">
                    <span
                      className={
                        issue.type === 'error'
                          ? 'text-danger-fg'
                          : 'text-warning-fg'
                      }
                    >
                      <Ltr>{issue.path}</Ltr>
                    </span>
                    <span className="text-muted"> — {issue.message}</span>
                    {issue.requiredValue && (
                      <span className="text-subtle">
                        {' '}
                        {rich('start.preflight.expected', { value: <Ltr>{issue.requiredValue}</Ltr> })}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {preflightBlocked && (
            <div className="rounded border border-danger-soft bg-danger-soft p-3">
              <p className="text-sm font-medium text-danger-fg">
                {t('start.preflight.blocking', { count: blockingChecks.length + compatibilityErrors })}
              </p>
              <label className="flex items-start gap-2 mt-3">
                <input
                  type="checkbox"
                  checked={force}
                  onChange={(e) => setForce(e.target.checked)}
                  className="mt-1"
                />
                <span className="text-sm text-danger-fg">
                  {t('start.preflight.force')}
                  <span className="block text-xs text-danger-fg">{t('start.preflight.forceHint')}</span>
                </span>
              </label>
            </div>
          )}

          <div className="flex justify-between">
            <button
              onClick={() => setStep(0)}
              className="px-4 py-2 rounded border border-line-strong text-muted text-sm hover:bg-hover"
            >
              {t('common:actions.back')}
            </button>
            <button
              disabled={!canProceedPastPreflight}
              onClick={() => setStep(2)}
              className="px-4 py-2 rounded bg-accent text-white text-sm disabled:bg-active hover:bg-accent-hover"
            >
              {t('common:actions.next')}
            </button>
          </div>
        </div>
      )}

      {/* Step 3 — review */}
      {step === 2 && (
        <div className="bg-surface border border-line rounded-lg p-4 space-y-4">
          <h2 className="text-sm font-semibold text-fg">{t('start.review.title')}</h2>

          <dl className="text-sm">
            <div className="flex justify-between py-1 border-b border-line">
              <dt className="text-subtle">{t('start.review.from')}</dt>
              <dd className="text-fg">{currentVersion ? <Ltr>{currentVersion}</Ltr> : t('unknown')}</dd>
            </div>
            <div className="flex justify-between py-1 border-b border-line">
              <dt className="text-subtle">{t('start.review.to')}</dt>
              <dd className="text-fg">
                <Ltr>{toVersion}</Ltr>
              </dd>
            </div>
            <div className="flex justify-between py-1 border-b border-line">
              <dt className="text-subtle">{t('start.review.mode')}</dt>
              <dd className="text-fg">
                {dryRun ? t('start.review.modeDryRun') : t('start.review.modeReal')}
              </dd>
            </div>
            <div className="flex justify-between py-1 border-b border-line">
              <dt className="text-subtle">{t('start.review.backup')}</dt>
              <dd className="text-fg">
                {dryRun ? t('start.review.backupSkipped') : t('start.review.backupTaken')}
              </dd>
            </div>
            {force && (
              <div className="flex justify-between py-1 border-b border-line">
                <dt className="text-subtle">{t('start.review.force')}</dt>
                <dd className="text-danger-fg">{t('start.review.forceSkipped')}</dd>
              </div>
            )}
          </dl>

          {mutation.isError && (
            <div className="rounded border border-danger-soft bg-danger-soft p-3">
              <p className="text-sm text-danger-fg">
                {t('start.review.requestFailed')}
              </p>
            </div>
          )}

          <div className="flex justify-between">
            <button
              onClick={() => setStep(1)}
              disabled={mutation.isPending}
              className="px-4 py-2 rounded border border-line-strong text-muted text-sm disabled:opacity-50 hover:bg-hover"
            >
              {t('common:actions.back')}
            </button>
            {dryRun ? (
              <button
                onClick={() => mutation.mutate()}
                disabled={mutation.isPending}
                className="px-4 py-2 rounded bg-accent text-white text-sm disabled:bg-active hover:bg-accent-hover"
              >
                {t('start.review.runDryRun')}
              </button>
            ) : (
              <button
                onClick={() => {
                  setTypedConfirm('');
                  setConfirmOpen(true);
                }}
                disabled={mutation.isPending}
                className="px-4 py-2 rounded bg-danger text-white text-sm disabled:bg-active hover:bg-danger"
              >
                {t('start.review.startUpgrade')}
              </button>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={confirmOpen}
        title={t('start.confirm.title')}
        confirmText={t('start.review.startUpgrade')}
        confirmDisabled={typedConfirm !== toVersion || mutation.isPending}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => mutation.mutate()}
        // ConfirmDialog renders `message` inside a <p>, so this must be
        // phrasing content — a <div> or nested <p> here is invalid HTML.
        message={
          <>
            <span className="block">
              {t('start.confirm.body')}
            </span>
            <label className="block mt-3">
              <span className="block text-sm text-muted mb-1">
                {rich('start.confirm.typeVersion', { version: <strong><Ltr>{toVersion}</Ltr></strong> })}
              </span>
              <input
                aria-label={t('start.confirm.typeLabel')}
                dir="ltr"
                value={typedConfirm}
                onChange={(e) => setTypedConfirm(e.target.value)}
                className="w-full border border-line-strong rounded px-3 py-2 text-sm"
              />
            </label>
          </>
        }
      />
    </div>
  );
}
