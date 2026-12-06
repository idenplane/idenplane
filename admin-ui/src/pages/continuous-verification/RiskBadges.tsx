import { useT, type TranslationKey } from '../../i18n';

type Key = TranslationKey<'continuous-verification'>;

const RISK_LEVELS: Record<string, { bg: string; text: string; label: Key }> = {
  LOW: {
    bg: 'bg-success-soft',
    text: 'text-success-fg',
    label: 'riskLevel.low',
  },
  MEDIUM: {
    bg: 'bg-warning-soft',
    text: 'text-warning-fg',
    label: 'riskLevel.medium',
  },
  HIGH: {
    bg: 'bg-warning-soft',
    text: 'text-warning-fg',
    label: 'riskLevel.high',
  },
  CRITICAL: {
    bg: 'bg-danger-soft',
    text: 'text-danger-fg',
    label: 'riskLevel.critical',
  },
};

/** A session's risk level (`LOW` … `CRITICAL`) as a coloured, translated badge. */
export function RiskLevelBadge({ level }: { level: string }) {
  const { t } = useT('continuous-verification');
  const c = RISK_LEVELS[level];
  return (
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${c?.bg ?? 'bg-sunken'} ${c?.text ?? 'text-muted'}`}
    >
      {c ? t(c.label) : level}
    </span>
  );
}

// Policies use STEP_UP / TERMINATE; risk events use STEP_UP_REQUIRED / TERMINATE_SESSION.
const ACTIONS: Record<string, { bg: string; text: string; label: Key }> = {
  NO_ACTION: { bg: 'bg-sunken', text: 'text-muted', label: 'action.noAction' },
  NOTIFY: { bg: 'bg-info-soft', text: 'text-info-fg', label: 'action.notify' },
  STEP_UP: {
    bg: 'bg-warning-soft',
    text: 'text-warning-fg',
    label: 'action.stepUp',
  },
  STEP_UP_REQUIRED: {
    bg: 'bg-warning-soft',
    text: 'text-warning-fg',
    label: 'action.stepUp',
  },
  TERMINATE: {
    bg: 'bg-danger-soft',
    text: 'text-danger-fg',
    label: 'action.terminate',
  },
  TERMINATE_SESSION: {
    bg: 'bg-danger-soft',
    text: 'text-danger-fg',
    label: 'action.terminate',
  },
};

/** A risk policy's or risk event's action as a coloured, translated badge. */
export function ActionBadge({ action }: { action: string }) {
  const { t } = useT('continuous-verification');
  const c = ACTIONS[action];
  return (
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${c?.bg ?? 'bg-sunken'} ${c?.text ?? 'text-muted'}`}
    >
      {c ? t(c.label) : action}
    </span>
  );
}
