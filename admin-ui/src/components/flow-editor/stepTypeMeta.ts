import type { StepType } from '../../api/authFlows';
import type { TranslationKey } from '../../i18n';

// ─── Step type metadata ──────────────────────────────────────

export interface StepMeta {
  /** The step type's name, a key of the `flow-editor` namespace. */
  labelKey: TranslationKey<'flow-editor'>;
  icon: string;
  color: string;
}

export const STEP_TYPE_META: Record<StepType, StepMeta> = {
  password: {
    labelKey: 'stepType.password',
    icon: '🔑',
    color: 'bg-info-soft border-info-soft',
  },
  totp: {
    labelKey: 'stepType.totp',
    icon: '📱',
    color: 'bg-purple-50 border-purple-200',
  },
  webauthn: {
    labelKey: 'stepType.webauthn',
    icon: '🔐',
    color: 'bg-accent-soft border-accent-soft',
  },
  social: {
    labelKey: 'stepType.social',
    icon: '🌐',
    color: 'bg-success-soft border-success-soft',
  },
  ldap: {
    labelKey: 'stepType.ldap',
    icon: '🗂️',
    color: 'bg-warning-soft border-warning-soft',
  },
  email_otp: {
    labelKey: 'stepType.emailOtp',
    icon: '📧',
    color: 'bg-warning-soft border-warning-soft',
  },
  magic_link: {
    labelKey: 'stepType.magicLink',
    icon: '🔗',
    color: 'bg-info-soft border-info-soft',
  },
  plugin: {
    labelKey: 'stepType.plugin',
    icon: '🧩',
    color: 'bg-accent-soft border-accent-soft',
  },
  consent: {
    labelKey: 'stepType.consent',
    icon: '✅',
    color: 'bg-teal-50 border-teal-200',
  },
};
