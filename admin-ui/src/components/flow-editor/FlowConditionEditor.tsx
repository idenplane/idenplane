import type { FlowStepCondition, ConditionOperator } from '../../api/authFlows';
import { useT, type TranslationKey } from '../../i18n';

interface FlowConditionEditorProps {
  condition: FlowStepCondition | null | undefined;
  onChange: (condition: FlowStepCondition | null) => void;
}

const OPERATORS: { value: ConditionOperator; labelKey: TranslationKey<'flow-editor'>; hasValue: boolean }[] = [
  { value: 'eq', labelKey: 'condition.op.eq', hasValue: true },
  { value: 'neq', labelKey: 'condition.op.neq', hasValue: true },
  { value: 'in', labelKey: 'condition.op.in', hasValue: true },
  { value: 'not_in', labelKey: 'condition.op.notIn', hasValue: true },
  { value: 'exists', labelKey: 'condition.op.exists', hasValue: false },
  { value: 'not_exists', labelKey: 'condition.op.notExists', hasValue: false },
];

// Must match CONDITION_FIELDS in src/auth-flow/flow-validator.ts: the server
// rejects any other field.
const FIELD_SUGGESTIONS = [
  'user.username',
  'user.email',
  'user.emailVerified',
  'user.groups',
  'user.roles',
  'user.totpEnrolled',
  'user.webauthnEnrolled',
  'client.clientId',
  'risk.level',
];

export default function FlowConditionEditor({
  condition,
  onChange,
}: FlowConditionEditorProps) {
  const { t } = useT('flow-editor');
  const enabled = condition != null;
  const op = OPERATORS.find((o) => o.value === condition?.operator) ?? OPERATORS[0];

  function handleToggle() {
    if (enabled) {
      onChange(null);
    } else {
      onChange({ field: '', operator: 'eq', value: '' });
    }
  }

  function handleField(field: string) {
    if (!condition) return;
    onChange({ ...condition, field });
  }

  function handleOperator(operator: ConditionOperator) {
    if (!condition) return;
    const newOp = OPERATORS.find((o) => o.value === operator)!;
    onChange({ ...condition, operator, value: newOp.hasValue ? condition.value ?? '' : undefined });
  }

  function handleValue(raw: string) {
    if (!condition) return;
    const value = condition.operator === 'in' || condition.operator === 'not_in'
      ? raw.split(',').map((v) => v.trim()).filter(Boolean)
      : raw;
    onChange({ ...condition, value });
  }

  const valueDisplay = (() => {
    if (!condition?.value) return '';
    if (Array.isArray(condition.value)) return condition.value.join(', ');
    return String(condition.value);
  })();

  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={enabled}
          onChange={handleToggle}
          className="rounded border-line-strong text-accent focus:ring-accent"
        />
        <span className="text-sm font-medium text-muted">{t('condition.enable')}</span>
      </label>

      {enabled && condition && (
        <div className="ms-6 space-y-3 rounded-lg border border-warning-soft bg-warning-soft p-3">
          <p className="text-xs text-warning-fg">
            {t('condition.skipNote')}
          </p>

          {/* Field */}
          <div>
            <label htmlFor="condition-field" className="block text-xs font-medium text-muted mb-1">
              {t('condition.field')}
            </label>
            <input
              id="condition-field"
              list="field-suggestions"
              value={condition.field}
              onChange={(e) => handleField(e.target.value)}
              placeholder={t('condition.fieldPlaceholder')}
              dir="ltr"
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
            <datalist id="field-suggestions">
              {FIELD_SUGGESTIONS.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </div>

          {/* Operator */}
          <div>
            <label htmlFor="condition-operator" className="block text-xs font-medium text-muted mb-1">
              {t('condition.operator')}
            </label>
            <select
              id="condition-operator"
              value={condition.operator}
              onChange={(e) => handleOperator(e.target.value as ConditionOperator)}
              className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            >
              {OPERATORS.map((o) => (
                <option key={o.value} value={o.value}>
                  {t(o.labelKey)}
                </option>
              ))}
            </select>
          </div>

          {/* Value (only when operator needs one) */}
          {op.hasValue && (
            <div>
              <label htmlFor="condition-value" className="block text-xs font-medium text-muted mb-1">
                {t('condition.value')}
                {(condition.operator === 'in' || condition.operator === 'not_in') && (
                  <span className="ms-1 text-subtle">{t('condition.commaSeparated')}</span>
                )}
              </label>
              <input
                id="condition-value"
                value={valueDisplay}
                onChange={(e) => handleValue(e.target.value)}
                placeholder={t('condition.valuePlaceholder')}
                dir="ltr"
                className="w-full rounded-md border border-line-strong px-3 py-1.5 text-sm focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
