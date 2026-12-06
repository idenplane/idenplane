import { useState } from 'react';
import type { FlowStep, StepType } from '../../api/authFlows';
import { STEP_TYPE_META } from './stepTypeMeta';
import FlowConditionEditor from './FlowConditionEditor';
import { useT } from '../../i18n';

interface FlowStepEditorProps {
  step: FlowStep;
  allSteps: FlowStep[];
  onChange: (updated: FlowStep) => void;
  onClose: () => void;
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

export default function FlowStepEditor({
  step,
  allSteps,
  onChange,
  onClose,
}: FlowStepEditorProps) {
  const { t } = useT('flow-editor');
  const [activeTab, setActiveTab] = useState<
    'general' | 'condition' | 'config'
  >('general');

  // Other steps that can be selected as fallback
  const fallbackCandidates = allSteps.filter((s) => s.id !== step.id);

  function update(patch: Partial<FlowStep>) {
    onChange({ ...step, ...patch });
  }

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <div className="flex items-center gap-2">
          <span
            className="text-lg"
            role="img"
            aria-label={t(STEP_TYPE_META[step.type].labelKey)}
          >
            {STEP_TYPE_META[step.type].icon}
          </span>
          <h3 className="text-sm font-semibold text-fg">{t('editor.title')}</h3>
        </div>
        <button
          onClick={onClose}
          aria-label={t('editor.close')}
          className="rounded p-1 text-subtle hover:bg-hover hover:text-muted"
        >
          <svg
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-line px-4">
        {(['general', 'condition', 'config'] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-3 py-2 text-xs font-medium capitalize transition-colors ${
              activeTab === tab
                ? 'border-b-2 border-accent text-accent'
                : 'text-subtle hover:text-fg'
            }`}
          >
            {t(`editor.tab.${tab}`)}
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {activeTab === 'general' && (
          <>
            {/* Step ID (read-only) */}
            <div>
              <label
                htmlFor="step-id"
                className="block text-xs font-medium text-muted mb-1"
              >
                {t('editor.stepId')}
              </label>
              <input
                id="step-id"
                readOnly
                value={step.id}
                dir="ltr"
                className="w-full rounded-md border border-line bg-sunken px-3 py-1.5 text-sm text-subtle font-mono"
              />
            </div>

            {/* Type */}
            <div>
              <label
                htmlFor="step-type"
                className="block text-xs font-medium text-muted mb-1"
              >
                {t('editor.type')}
              </label>
              <select
                id="step-type"
                value={step.type}
                onChange={(e) => update({ type: e.target.value as StepType })}
                className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              >
                {ALL_STEP_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {STEP_TYPE_META[type].icon}{' '}
                    {t(STEP_TYPE_META[type].labelKey)}
                  </option>
                ))}
              </select>
            </div>

            {/* Required */}
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={step.required}
                onChange={(e) => update({ required: e.target.checked })}
                className="rounded border-line-strong text-accent focus:ring-accent"
              />
              <span className="text-sm font-medium text-muted">
                {t('node.required')}
              </span>
            </label>

            {/* Fallback step */}
            <div>
              <label
                htmlFor="step-fallback"
                className="block text-xs font-medium text-muted mb-1"
              >
                {t('editor.fallback')}
              </label>
              <select
                id="step-fallback"
                value={step.fallbackStepId ?? ''}
                onChange={(e) =>
                  update({ fallbackStepId: e.target.value || null })
                }
                className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              >
                <option value="">{t('editor.noFallback')}</option>
                {fallbackCandidates.map((s) => (
                  <option key={s.id} value={s.id}>
                    {t('editor.fallbackOption', {
                      label: t(STEP_TYPE_META[s.type].labelKey),
                      order: s.order,
                      id: s.id,
                    })}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}

        {activeTab === 'condition' && (
          <FlowConditionEditor
            condition={step.condition}
            onChange={(condition) => update({ condition })}
          />
        )}

        {activeTab === 'config' && (
          <StepConfigEditor
            type={step.type}
            config={step.config ?? {}}
            onChange={(config) => update({ config })}
          />
        )}
      </div>
    </div>
  );
}

// ─── Per-type config editor ──────────────────────────────────

interface StepConfigEditorProps {
  type: StepType;
  config: Record<string, unknown>;
  onChange: (config: Record<string, unknown>) => void;
}

function StepConfigEditor({ type, config, onChange }: StepConfigEditorProps) {
  const { t } = useT('flow-editor');
  function set(key: string, value: unknown) {
    onChange({ ...config, [key]: value });
  }

  switch (type) {
    case 'totp':
      return (
        <div className="space-y-3">
          <ConfigField label={t('config.totpIssuer')}>
            <input
              value={String(config.issuer ?? '')}
              onChange={(e) => set('issuer', e.target.value)}
              placeholder={t('config.totpIssuerPlaceholder')}
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </ConfigField>
          <ConfigField label={t('config.digits')}>
            <select
              value={String(config.digits ?? '6')}
              onChange={(e) => set('digits', Number(e.target.value))}
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              <option value="6">6</option>
              <option value="8">8</option>
            </select>
          </ConfigField>
          <ConfigField label={t('config.algorithm')}>
            <select
              value={String(config.algorithm ?? 'SHA1')}
              onChange={(e) => set('algorithm', e.target.value)}
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              {['SHA1', 'SHA256', 'SHA512'].map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </ConfigField>
        </div>
      );

    case 'webauthn':
      return (
        <div className="space-y-3">
          <ConfigField label={t('config.rpName')}>
            <input
              value={String(config.rpName ?? '')}
              onChange={(e) => set('rpName', e.target.value)}
              placeholder={t('config.rpNamePlaceholder')}
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </ConfigField>
          <ConfigField label={t('config.userVerification')}>
            <select
              value={String(config.userVerification ?? 'preferred')}
              onChange={(e) => set('userVerification', e.target.value)}
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              {['required', 'preferred', 'discouraged'].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </ConfigField>
        </div>
      );

    case 'social':
      return (
        <div className="space-y-3">
          <ConfigField label={t('config.providerAlias')}>
            <input
              value={String(config.providerAlias ?? '')}
              onChange={(e) => set('providerAlias', e.target.value)}
              placeholder={t('config.providerAliasPlaceholder')}
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </ConfigField>
          <p className="text-xs text-subtle">{t('config.providerAliasHelp')}</p>
        </div>
      );

    case 'ldap':
      return (
        <div className="space-y-3">
          <ConfigField label={t('config.federationProviderId')}>
            <input
              value={String(config.federationProviderId ?? '')}
              onChange={(e) => set('federationProviderId', e.target.value)}
              placeholder={t('config.federationProviderIdPlaceholder')}
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm font-mono focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </ConfigField>
        </div>
      );

    case 'email_otp':
      return (
        <div className="space-y-3">
          <ConfigField label={t('config.otpLength')}>
            <select
              value={String(config.otpLength ?? '6')}
              onChange={(e) => set('otpLength', Number(e.target.value))}
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              {[6, 8].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </ConfigField>
          <ConfigField label={t('config.otpExpiry')}>
            <input
              type="number"
              min={60}
              max={600}
              value={Number(config.expirySeconds ?? 300)}
              onChange={(e) => set('expirySeconds', Number(e.target.value))}
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </ConfigField>
        </div>
      );

    case 'magic_link':
      return (
        <div className="space-y-3">
          <ConfigField label={t('config.linkExpiry')}>
            <input
              type="number"
              min={60}
              max={600}
              value={Number(config.expirySeconds ?? 600)}
              onChange={(e) => set('expirySeconds', Number(e.target.value))}
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </ConfigField>
          <p className="text-xs text-subtle">{t('config.linkHelp')}</p>
        </div>
      );

    case 'plugin':
      return (
        <div className="space-y-3">
          <ConfigField label={t('config.plugin')}>
            <input
              value={String(config.plugin ?? '')}
              onChange={(e) => set('plugin', e.target.value)}
              placeholder={t('config.pluginPlaceholder')}
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
          </ConfigField>
          <p className="text-xs text-subtle">{t('config.pluginHelp')}</p>
        </div>
      );

    default:
      return <p className="text-sm text-subtle">{t('config.none')}</p>;
  }
}

function ConfigField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-muted mb-1">
        {label}
      </label>
      {children}
    </div>
  );
}
