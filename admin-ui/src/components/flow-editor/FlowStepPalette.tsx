import type { StepType } from '../../api/authFlows';
import { STEP_TYPE_META } from './stepTypeMeta';
import { useT } from '../../i18n';

interface FlowStepPaletteProps {
  onAddStep: (type: StepType) => void;
}

const ALL_STEP_TYPES: StepType[] = [
  'password',
  'totp',
  'webauthn',
  'social',
  'ldap',
  'email_otp',
  'magic_link',
  'plugin',
  'consent',
];

/** Step types the server accepts today; others are rejected on save. */
const SUPPORTED_STEP_TYPES: ReadonlySet<StepType> = new Set([
  'password',
  'ldap',
  'totp',
  'webauthn',
  'email_otp',
  'magic_link',
  'social',
  'plugin',
]);

export default function FlowStepPalette({ onAddStep }: FlowStepPaletteProps) {
  const { t } = useT('flow-editor');
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs font-semibold uppercase tracking-wider text-subtle mb-1">
        {t('palette.title')}
      </p>
      {ALL_STEP_TYPES.map((type) => {
        const meta = STEP_TYPE_META[type];
        return (
          <button
            key={type}
            data-testid={`palette-step-${type}`}
            onClick={() => onAddStep(type)}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-step-type', type);
              e.dataTransfer.effectAllowed = 'copy';
            }}
            className={`flex cursor-grab items-center gap-2 rounded-lg border px-3 py-2 text-start text-sm font-medium transition-shadow hover:shadow-md active:cursor-grabbing ${meta.color}`}
          >
            <span role="img" aria-label={t(meta.labelKey)} className="text-lg">
              {meta.icon}
            </span>
            <span className="text-muted">{t(meta.labelKey)}</span>
            {!SUPPORTED_STEP_TYPES.has(type) && (
              <span
                className="ms-auto text-xs text-subtle"
                title={t('palette.comingHint')}
              >
                {t('palette.coming')}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
