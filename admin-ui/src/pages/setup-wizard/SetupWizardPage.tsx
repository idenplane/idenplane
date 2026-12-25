import { useState } from 'react';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useIsMutating } from '@tanstack/react-query';
import { Link } from 'react-router';
import {
  completeWizard,
  markSdkGenerated,
  resetWizard,
  skipSmtp,
  skipWizard,
} from '../../api/wizard';
import ConfirmDialog from '../../components/ConfirmDialog';
import SetupWizardSidebar from '../../components/SetupWizard/SetupWizardSidebar';
import SetupWizardFooter from '../../components/SetupWizard/SetupWizardFooter';
import { STEP_KEYS } from '../../components/SetupWizard/steps';
import { isAuthInterruption } from '../../api/client';
import { useNotify } from '../../hooks/useNotify';
import { Alert, Ltr } from '../../components/ui';
import { useWizard } from '../../context/WizardContext';
import { useFormat, useT } from '../../i18n';
import { getErrorMessage } from '../../utils/getErrorMessage';
import AdminAccountStep from './steps/AdminAccountStep';
import RealmSettingsStep from './steps/RealmSettingsStep';
import SmtpConfigStep from './steps/SmtpConfigStep';
import FirstClientStep from './steps/FirstClientStep';
import SdkIntegrationStep from './steps/SdkIntegrationStep';
import ReviewStep from './steps/ReviewStep';

const STEP_COMPONENTS = [
  AdminAccountStep,
  RealmSettingsStep,
  SmtpConfigStep,
  FirstClientStep,
  SdkIntegrationStep,
  ReviewStep,
] as const;

const actions = {
  reset: resetWizard,
  skip: skipWizard,
  skipSmtp,
  sdk: markSdkGenerated,
};
type Confirmation = 'reset' | 'skip' | 'skipSmtp';

export default function SetupWizardPage() {
  const { t, rich } = useT('setup-wizard');
  const format = useFormat();
  const {
    currentStep,
    draft,
    formRef,
    next,
    previous,
    progress,
    isLastStep,
    busy,
    reset,
    setDraft,
  } = useWizard();
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const Step = STEP_COMPONENTS[currentStep];
  const step = STEP_KEYS[currentStep];

  const testingEmail =
    useIsMutating({ mutationKey: ['setup-wizard', 'test-email'] }) > 0;
  const notify = useNotify();
  const update = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationKey: ['setup-wizard', step],
    mutationFn: async (action: keyof typeof actions | 'finish') => {
      if (action === 'finish') {
        const result = await completeWizard();
        if (!result.success) throw new Error(t('actions.failed'));
        return { action, result } as const;
      }
      return { action, result: await actions[action]() } as const;
    },
    onSuccess({ action, result: saved }) {
      if (action === 'finish') return;
      if (action === 'reset') {
        notify('success', ['setup-wizard', 'actions.resetDone']);
        reset(saved);
      } else if (action === 'skip') setDraft(saved);
      else {
        notify('success', [
          'setup-wizard',
          action === 'sdk' ? 'sdk.saved' : 'smtp.skipped',
        ]);
        next(saved);
      }
    },
  });
  const skippingSmtp = update.isPending && update.variables === 'skipSmtp';
  const created = update.data?.action === 'finish' ? update.data.result : null;

  function handleNext() {
    if (isLastStep) update.mutate('finish');
    else if (step === 'sdk') update.mutate('sdk');
    else formRef.current?.requestSubmit();
  }

  if (draft.skipped || created) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-sunken px-4">
        <div className="mx-auto w-full max-w-lg rounded-lg bg-surface p-8 text-center shadow-lg">
          <h1 className="text-2xl font-bold text-fg">
            <span role="status">
              {draft.skipped ? t('page.skippedTitle') : t('page.completeTitle')}
            </span>
          </h1>
          {created ? (
            <>
              <p className="mt-2 text-sm text-subtle">
                {rich('page.completeBody', {
                  username: <bdi>{created.adminUsername}</bdi>,
                  realm: <Ltr>{created.realmName}</Ltr>,
                })}
              </p>
              <a
                href={`/realms/${encodeURIComponent(created.realmName)}/account`}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-5 inline-block rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover"
              >
                {t('page.signIn')}
              </a>
            </>
          ) : (
            <p className="mt-2 text-sm text-subtle">{t('page.skippedBody')}</p>
          )}
          <Link
            to="/console"
            className="mt-5 block text-sm font-medium text-accent hover:underline"
          >
            {t('route.goToConsole')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-sunken">
      <div className="hidden md:block">
        <SetupWizardSidebar />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="border-b border-line bg-surface px-4 py-4 sm:px-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-xl font-semibold text-fg">
                {t('page.title')}
              </h1>
              <p className="mt-0.5 text-sm text-subtle">
                {t('page.stepOf', {
                  step: currentStep + 1,
                  total: STEP_KEYS.length,
                  name: t(`steps.${step}.title`),
                })}
              </p>
            </div>
            <div className="flex gap-4 text-sm font-medium">
              {(['reset', 'skip'] as const).map((action) => (
                <button
                  type="button"
                  key={action}
                  disabled={busy}
                  onClick={() => setConfirmation(action)}
                  className="text-accent hover:underline disabled:opacity-50"
                >
                  {t(`actions.${action}`)}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-subtle">
            <span>{t('page.progress')}</span>
            <span>{format.percent(Math.round(progress) / 100)}</span>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-active">
            <div
              className="h-full rounded-full bg-accent transition-all"
              style={{ width: `${progress}%` }}
            />
          </div>
        </header>
        <main className="flex-1 px-4 py-6 sm:px-8">
          <fieldset
            disabled={busy}
            className="mx-auto min-w-0 max-w-2xl rounded-lg bg-surface p-5 shadow-sm sm:p-8"
          >
            <Step />
            {update.error &&
              !confirmation &&
              !isAuthInterruption(update.error) && (
                <Alert className="mt-4">
                  {getErrorMessage(update.error, t('actions.failed'))}
                </Alert>
              )}
          </fieldset>
        </main>
        <SetupWizardFooter
          onNext={handleNext}
          onBack={previous}
          showSkip={step === 'smtp'}
          onSkip={() =>
            draft.smtpConfig
              ? setConfirmation('skipSmtp')
              : update.mutate('skipSmtp')
          }
          nextLabel={
            step === 'sdk' ? t('common:actions.next') : t('form.saveContinue')
          }
          isLoading={busy}
          skipping={!confirmation && skippingSmtp}
          nextBusy={busy && !testingEmail && !confirmation && !skippingSmtp}
        />
      </div>
      {confirmation && (
        <ConfirmDialog
          open
          title={t(`actions.${confirmation}`)}
          message={t(`confirm.${confirmation}`)}
          confirmText={t(`actions.${confirmation}`)}
          onConfirm={() => update.mutateAsync(confirmation)}
          onClose={() => {
            update.reset();
            setConfirmation(null);
          }}
        />
      )}
    </div>
  );
}
