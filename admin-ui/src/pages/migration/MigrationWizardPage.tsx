import { useState, type ChangeEvent } from 'react';
import { useParams, useNavigate } from 'react-router';
import {
  runMigration,
  type MigrationReport,
  type MigrationSource,
} from '../../api/migration';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { useActionMutation } from '../../hooks/useActionMutation';
import { Alert, Button, Icons } from '../../components/ui';
import { useT } from '../../i18n';
import ConfirmationReason from '../../components/realms/ConfirmationReason';
import ConfirmDialog from '../../components/ConfirmDialog';

function downloadReport(report: MigrationReport, realmName: string) {
  const blob = new Blob([JSON.stringify(report, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${realmName}-${report.source}-migration-report.json`;
  try {
    a.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

const SOURCES = [
  { id: 'keycloak', name: 'Keycloak', description: 'sources.keycloak' },
  { id: 'auth0', name: 'Auth0', description: 'sources.auth0' },
  { id: 'zitadel', name: 'Zitadel', description: 'sources.zitadel' },
  { id: 'authentik', name: 'Authentik', description: 'sources.authentik' },
] as const satisfies readonly {
  id: MigrationSource;
  name: string;
  description: string;
}[];

const STEPS = ['source', 'upload', 'preview', 'done'] as const;
type Step = (typeof STEPS)[number];

const STEP_LABELS = {
  source: 'steps.source',
  upload: 'steps.upload',
  preview: 'steps.preview',
  done: 'steps.done',
} as const satisfies Record<Step, string>;

function MigrationReportSummary({ report }: { report: MigrationReport }) {
  const { t } = useT('migration');
  const entities = Object.entries(report.summary).filter(
    ([, stats]) => stats.created > 0 || stats.skipped > 0 || stats.failed > 0,
  );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        {entities.length === 0 && (
          <p className="col-span-3 text-sm text-subtle">
            {t('summary.nothing')}
          </p>
        )}
        {entities.map(([entity, stats]) => (
          <div
            key={entity}
            className="rounded-md border border-line bg-sunken p-3"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-subtle">
              {entity}
            </p>
            <p className="mt-1 text-sm">
              <span className="text-success-fg">
                {t('summary.created', { count: stats.created })}
              </span>
              {stats.skipped > 0 && (
                <span className="text-subtle">
                  {t('summary.skipped', { count: stats.skipped })}
                </span>
              )}
              {stats.failed > 0 && (
                <span className="text-danger-fg">
                  {t('summary.failed', { count: stats.failed })}
                </span>
              )}
            </p>
          </div>
        ))}
      </div>

      {report.warnings.length > 0 && (
        <div className="rounded-md border border-warning-soft bg-warning-soft p-3">
          <p className="text-sm font-medium text-warning-fg">
            {t('summary.warnings', { n: report.warnings.length })}
          </p>
          <ul className="mt-1 list-disc space-y-1 ps-5 text-sm text-warning-fg">
            {report.warnings.map((w, i) => (
              <li key={i}>
                <span className="font-medium">[{w.entity}]</span> {w.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {report.errors.length > 0 && (
        <div className="rounded-md border border-danger-soft bg-danger-soft p-3">
          <p className="text-sm font-medium text-danger-fg">
            {t('summary.errors', { n: report.errors.length })}
          </p>
          <ul className="mt-1 list-disc space-y-1 ps-5 text-sm text-danger-fg">
            {report.errors.map((e, i) => (
              <li key={i}>
                <span className="font-medium">
                  [{e.entity}] {e.name}:
                </span>{' '}
                {e.error}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function MigrationWizardPage() {
  const { name } = useParams<{ name: string }>();
  return name && <MigrationWizard key={name} name={name} />;
}

function MigrationWizard({ name }: { name: string }) {
  const navigate = useNavigate();
  const { t, rich } = useT('migration');

  const [step, setStep] = useState<Step>('source');
  const [source, setSource] = useState<MigrationSource | null>(null);
  const [addMemberships, setAddMemberships] = useState(false);
  const [showRunConfirm, setShowRunConfirm] = useState(false);

  const upload = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    networkMode: 'always',
    mutationFn: async (file: File) => {
      const data = JSON.parse(await file.text()) as Record<string, unknown>;
      if (!data || typeof data !== 'object' || Array.isArray(data))
        throw new Error(t('errors.invalidJson'));
      return { data, name: file.name };
    },
  });

  const run = (dryRun: boolean) =>
    runMigration(source!, upload.data!.data, name, dryRun, addMemberships);
  const preview = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => run(true),
    onSuccess: () => setStep('preview'),
  });
  const execute = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: () => run(false),
    onSuccess: () => {
      upload.reset();
      preview.reset();
      setShowRunConfirm(false);
      setStep('done');
    },
  });
  const download = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    networkMode: 'always',
    mutationFn: async () => downloadReport(execute.data!, name),
  });
  const busy = upload.isPending || preview.isPending;
  const finalReport = execute.data;
  const issues =
    finalReport &&
    (finalReport.errors.length ||
      finalReport.warnings.length ||
      Object.values(finalReport.summary).some((stats) => stats.failed > 0));

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    preview.reset();
    upload.mutate(file);
  }

  function startOver() {
    setStep('source');
    setSource(null);
    setAddMemberships(false);
    upload.reset();
    preview.reset();
    execute.reset();
    download.reset();
  }

  const stepIndex = STEPS.indexOf(step);

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-fg">{t('title')}</h1>
        <p className="mt-1 text-sm text-subtle">
          {rich('subtitle', {
            realm: <span className="font-medium">{name}</span>,
          })}
        </p>
      </div>

      {/* Step indicator */}
      <ol className="mb-6 flex items-center gap-2 text-sm">
        {STEPS.map((s, i) => (
          <li key={s} className="flex items-center gap-2">
            <span
              className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${
                i < stepIndex
                  ? 'bg-success text-white'
                  : i === stepIndex
                    ? 'bg-accent text-white'
                    : 'bg-active text-muted'
              }`}
            >
              {i + 1}
            </span>
            <span
              className={
                i === stepIndex ? 'font-medium text-fg' : 'text-subtle'
              }
            >
              {t(STEP_LABELS[s])}
            </span>
            {i < STEPS.length - 1 && (
              <span className="mx-1 text-subtle">{t('steps.arrow')}</span>
            )}
          </li>
        ))}
      </ol>

      <div className="rounded-lg border border-line bg-surface p-6 shadow-sm">
        {step === 'source' && (
          <div>
            <h2 className="mb-3 text-lg font-semibold text-fg">
              {t('source.title')}
            </h2>
            <div className="space-y-2">
              {SOURCES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    if (source !== s.id) startOver();
                    setSource(s.id);
                  }}
                  className={`w-full rounded-md border p-4 text-start transition-colors ${
                    source === s.id
                      ? 'border-accent bg-accent-soft'
                      : 'border-line-strong hover:bg-hover'
                  }`}
                >
                  <p className="font-medium text-fg">{s.name}</p>
                  <p className="mt-0.5 text-sm text-subtle">
                    {t(s.description)}
                  </p>
                </button>
              ))}
            </div>
            <div className="mt-6 flex justify-end">
              <button
                type="button"
                disabled={!source}
                onClick={() => setStep('upload')}
                className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {t('common:actions.next')}
              </button>
            </div>
          </div>
        )}

        {step === 'upload' && (
          <div>
            <h2 className="mb-3 text-lg font-semibold text-fg">
              {t('upload.title', {
                source: SOURCES.find((s) => s.id === source)?.name ?? '',
              })}
            </h2>
            <input
              type="file"
              accept="application/json,.json"
              aria-label={t('upload.file')}
              disabled={busy}
              aria-busy={upload.isPending}
              onChange={handleFileChange}
              className="block w-full text-sm text-muted file:me-4 file:rounded-md file:border-0 file:bg-accent-soft file:px-4 file:py-2 file:text-sm file:font-medium file:text-accent hover:file:bg-accent-soft"
            />
            {upload.isError && <Alert>{t('errors.invalidJson')}</Alert>}
            {upload.data && (
              <p role="status" className="mt-2 text-sm text-success-fg">
                <Icons.CheckCircle className="me-1 inline h-4 w-4" />
                {t('upload.loaded', { file: upload.data.name })}
              </p>
            )}
            {source === 'authentik' && (
              <div className="mt-4 space-y-1">
                <label className="flex items-center gap-2 text-sm font-medium text-fg">
                  <input
                    type="checkbox"
                    checked={addMemberships}
                    disabled={busy}
                    aria-describedby="authentik-memberships-hint"
                    onChange={(e) => {
                      setAddMemberships(e.target.checked);
                      preview.reset();
                    }}
                  />
                  {t('upload.memberships')}
                </label>
                <p
                  id="authentik-memberships-hint"
                  className="text-sm text-muted"
                >
                  {t('upload.membershipsHint')}
                </p>
              </div>
            )}
            {preview.error && !isAuthInterruption(preview.error) && (
              <Alert className="mt-3">
                {
                  normalizeApiError(preview.error, {
                    fallback: t('errors.previewFailed'),
                  }).message
                }
              </Alert>
            )}
            <div className="mt-6 flex justify-between">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setStep('source')}
              >
                {t('common:actions.back')}
              </Button>
              <Button
                disabled={!upload.data || upload.isPending}
                loading={preview.isPending}
                loadingLabel={t('upload.previewing')}
                onClick={() => preview.mutate()}
              >
                {t('upload.preview')}
              </Button>
            </div>
          </div>
        )}

        {step === 'preview' && preview.data && (
          <div>
            <div role="status">
              <h2 className="mb-3 text-lg font-semibold text-fg">
                {t('preview.title')}
              </h2>
            </div>
            {addMemberships && (
              <Alert variant="warning" className="mb-3">
                {t('upload.membershipsHint')}
              </Alert>
            )}
            <MigrationReportSummary report={preview.data} />
            <div className="mt-6 flex justify-between">
              <button
                type="button"
                disabled={execute.isPending}
                onClick={() => setStep('upload')}
                className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
              >
                {t('common:actions.back')}
              </button>
              <Button
                loading={execute.isPending}
                loadingLabel={t('preview.importing')}
                onClick={() => {
                  execute.reset();
                  setShowRunConfirm(true);
                }}
              >
                {t('preview.run')}
              </Button>
            </div>
          </div>
        )}

        {step === 'done' && finalReport && (
          <div>
            <div role="status">
              <h2 className="mb-3 text-lg font-semibold text-fg">
                {t(issues ? 'done.issues' : 'done.title')}
              </h2>
            </div>
            <MigrationReportSummary report={finalReport} />
            {download.isSuccess && (
              <p role="status" className="text-sm text-success-fg">
                {t('done.downloading')}
              </p>
            )}
            {download.isError && <Alert>{t('errors.download')}</Alert>}
            <div className="mt-6 flex items-center justify-between">
              <button
                type="button"
                onClick={startOver}
                className="rounded-md border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
              >
                {t('done.another')}
              </button>
              <div className="flex items-center gap-3">
                <Button
                  variant="secondary"
                  loading={download.isPending}
                  onClick={() => download.mutate()}
                >
                  {t('done.download')}
                </Button>
                <button
                  type="button"
                  onClick={() => navigate(`/console/realms/${name}/users`)}
                  className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
                >
                  {t('done.viewUsers')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={showRunConfirm}
        title={t('confirm.title')}
        message={
          <>
            {t('confirm.message')}{' '}
            {addMemberships && t('upload.membershipsHint')}
            <ConfirmationReason error={execute.error} />
          </>
        }
        confirmText={t('confirm.yes')}
        onConfirm={() => execute.mutateAsync()}
        onClose={() => setShowRunConfirm(false)}
      />
    </div>
  );
}
