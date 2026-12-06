/**
 * SetupWizardProgress — step progress indicators for the setup wizard.
 *
 * Displays a visual progress bar and numbered step indicators showing:
 * - Current step (highlighted)
 * - Completed steps (with checkmark)
 * - Upcoming steps (dimmed)
 *
 * Follows the Breadcrumbs component pattern for accessibility and styling.
 */

import { useWizard } from '../../context/WizardContext';
import { useT } from '../../i18n';
import { STEP_KEYS } from './steps';

interface StepIndicatorProps {
  stepNumber: number;
  name: string;
  description: string;
  isCompleted: boolean;
  isCurrent: boolean;
  isClickable?: boolean;
  onClick?: () => void;
}

function StepIndicator({
  stepNumber,
  name,
  description,
  isCompleted,
  isCurrent,
  isClickable = false,
  onClick,
}: StepIndicatorProps) {
  const baseClasses = 'flex items-start gap-3 p-3 rounded-lg transition-colors';

  const stateClasses = isCurrent
    ? 'bg-accent-soft border border-accent-soft'
    : isCompleted
    ? 'bg-success-soft border border-success-soft'
    : 'bg-sunken border border-transparent hover:bg-hover';

  const clickableClasses = isClickable && !isCurrent ? ' cursor-pointer' : '';

  const content = (
    <>
      {/* Step number circle */}
      <div
        className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-sm font-semibold ${
          isCompleted
            ? 'bg-success text-white'
            : isCurrent
            ? 'bg-accent text-white'
            : 'bg-active text-muted'
        }`}
        aria-hidden="true"
      >
        {isCompleted ? (
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        ) : (
          stepNumber + 1
        )}
      </div>

      {/* Step info */}
      <div className="min-w-0 flex-1">
        <p
          className={`text-sm font-medium ${
            isCurrent ? 'text-accent' : isCompleted ? 'text-green-900' : 'text-muted'
          }`}
        >
          {name}
        </p>
        <p
          className={`mt-0.5 text-xs ${
            isCurrent ? 'text-accent' : isCompleted ? 'text-success' : 'text-subtle'
          }`}
        >
          {description}
        </p>
      </div>
    </>
  );

  if (isClickable && onClick && !isCurrent) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={`${baseClasses}${stateClasses}${clickableClasses} w-full text-start`}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      className={`${baseClasses}${stateClasses}${clickableClasses}`}
      aria-current={isCurrent ? 'step' : undefined}
    >
      {content}
    </div>
  );
}

export default function SetupWizardProgress() {
  const { t } = useT('setup-wizard');
  const { currentStep, getStepInfo, setCurrentStep } = useWizard();

  // All wizard steps with their info
  const steps = STEP_KEYS.map((key) => ({
    name: t(`steps.${key}.name`),
    description: key === 'smtp' ? t('steps.smtp.descriptionOptional') : t(`steps.${key}.description`),
  }));

  // Calculate progress percentage
  const progressPercentage = (currentStep / (steps.length - 1)) * 100;

  return (
    <div className="rounded-lg bg-surface p-4 shadow-sm" role="navigation" aria-label={t('progress.label')}>
      {/* Progress bar */}
      <div className="mb-4">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-xs font-medium text-muted">{t('page.progress')}</span>
          <span className="text-xs font-medium text-muted">
            {t('progress.stepOf', { step: currentStep + 1, total: steps.length })}
          </span>
        </div>
        <div
          className="h-2 overflow-hidden rounded-full bg-active"
          role="progressbar"
          aria-valuenow={currentStep + 1}
          aria-valuemin={1}
          aria-valuemax={steps.length}
          aria-label={t('progress.stepOfCompleted', { step: currentStep + 1, total: steps.length })}
        >
          <div
            className="h-full rounded-full bg-gradient-to-r rtl:bg-gradient-to-l from-indigo-500 to-indigo-600 transition-all duration-300 ease-out"
            style={{ width: `${progressPercentage}%` }}
          />
        </div>
      </div>

      {/* Step indicators */}
      <ol className="space-y-2" aria-label={t('progress.stepsLabel')}>
        {steps.map((step, index) => {
          const stepInfo = getStepInfo(index);
          const isCompleted = stepInfo?.completed ?? false;
          const isCurrent = index === currentStep;

          return (
            <li key={index}>
              <StepIndicator
                stepNumber={index}
                name={step.name}
                description={step.description}
                isCompleted={isCompleted}
                isCurrent={isCurrent}
                isClickable={index < currentStep || isCompleted}
                onClick={() => setCurrentStep(index)}
              />
            </li>
          );
        })}
      </ol>

      {/* Optional label */}
      <p className="mt-4 text-center text-xs text-subtle">
        {t('progress.clickCompleted')}
      </p>
    </div>
  );
}