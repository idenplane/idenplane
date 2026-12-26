import { useEffect, useRef } from 'react';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import {
  CONDITION_CATEGORIES,
  CONDITION_OPERATORS,
} from '../../api/authorization';
import {
  CATEGORY_EXAMPLES,
  CATEGORY_LABEL_KEYS,
  type PolicyFormErrors,
  type PolicyFormState,
} from './policyForm';
import { useT } from '../../i18n';
import { Ltr } from '../../components/ui';

const INPUT =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

type Field = keyof PolicyFormState | keyof PolicyFormErrors;

interface Props {
  form: PolicyFormState;
  errors: PolicyFormErrors;
  failure: Error | null;
  onChange: (form: PolicyFormState) => void;
}

/** The fields of a policy, shared by the create and edit pages. */
export default function PolicyFormFields({
  form,
  errors,
  failure,
  onChange,
}: Props) {
  const { t, rich } = useT('authorization');
  const first = useRef<HTMLInputElement>(null);
  const fields =
    failure && !isAuthInterruption(failure)
      ? normalizeApiError(failure).fieldErrors
      : {};
  useEffect(() => {
    first.current?.form
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  }, [errors, failure]);
  const issues: Partial<Record<Field, string>> = { ...errors };
  for (const [path, messages] of Object.entries(fields)) {
    const key = path.split(/[.[]/)[0] as Field;
    issues[key] ??= messages.join(' ');
  }
  function invalid(key: Field, hint?: string) {
    return {
      'aria-invalid': issues[key] ? true : undefined,
      'aria-describedby': issues[key] ? 'policy-error-' + key : hint,
    };
  }
  function message(key: Field) {
    return (
      issues[key] && (
        <p id={'policy-error-' + key} className="mt-1 text-xs text-danger-fg">
          {issues[key]}
        </p>
      )
    );
  }
  return (
    <>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div>
          <label
            htmlFor="policy-name"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('form.name')}
          </label>
          <input
            ref={first}
            id="policy-name"
            {...invalid('name')}
            type="text"
            required
            minLength={2}
            value={form.name}
            onChange={(e) => onChange({ ...form, name: e.target.value })}
            placeholder={t('form.namePlaceholder')}
            className={INPUT}
          />
          {message('name')}
        </div>
        <div>
          <label
            htmlFor="policy-description"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('form.description')}
          </label>
          <input
            id="policy-description"
            {...invalid('description')}
            type="text"
            value={form.description}
            onChange={(e) => onChange({ ...form, description: e.target.value })}
            className={INPUT}
          />
          {message('description')}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-muted">
            {t('form.effect')}
          </legend>
          <div className="flex gap-6">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
              <input
                type="radio"
                name="effect"
                {...invalid('effect')}
                value="ALLOW"
                checked={form.effect === 'ALLOW'}
                onChange={() => onChange({ ...form, effect: 'ALLOW' })}
                className="text-accent focus:ring-accent"
              />
              <span className="inline-flex rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-fg">
                {t('effect.allow')}
              </span>
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
              <input
                type="radio"
                name="effect"
                {...invalid('effect')}
                value="DENY"
                checked={form.effect === 'DENY'}
                onChange={() => onChange({ ...form, effect: 'DENY' })}
                className="text-accent focus:ring-accent"
              />
              <span className="inline-flex rounded-full bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger-fg">
                {t('effect.deny')}
              </span>
            </label>
          </div>
          {message('effect')}
        </fieldset>
        <div>
          <label
            htmlFor="policy-priority"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('form.priority')}
          </label>
          <input
            id="policy-priority"
            {...invalid('priority', 'policy-priority-help')}
            type="number"
            min={0}
            step={1}
            value={form.priority}
            onChange={(e) => onChange({ ...form, priority: e.target.value })}
            className={INPUT}
          />
          <p id="policy-priority-help" className="mt-1 text-xs text-subtle">
            {t('form.priorityHelp')}
          </p>
          {message('priority')}
        </div>
        <div>
          <label
            htmlFor="policy-logic"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('form.logic')}
          </label>
          <select
            id="policy-logic"
            {...invalid('logic', 'policy-logic-help')}
            value={form.logic}
            onChange={(e) =>
              onChange({
                ...form,
                logic: e.target.value === 'OR' ? 'OR' : 'AND',
              })
            }
            className={INPUT}
          >
            <option value="AND">{t('form.logicAnd')}</option>
            <option value="OR">{t('form.logicOr')}</option>
          </select>
          <p id="policy-logic-help" className="mt-1 text-xs text-subtle">
            {t('form.logicHelp')}
          </p>
          {message('logic')}
        </div>
      </div>

      <div>
        <label
          htmlFor="policy-clientId"
          className="mb-1.5 block text-sm font-medium text-muted"
        >
          {t('form.client')}
        </label>
        <input
          id="policy-clientId"
          {...invalid('clientId', 'policy-clientId-help')}
          type="text"
          value={form.clientId}
          onChange={(e) => onChange({ ...form, clientId: e.target.value })}
          placeholder={t('form.clientPlaceholder')}
          dir="ltr"
          className={INPUT}
        />
        <p id="policy-clientId-help" className="mt-1 text-xs text-subtle">
          {t('form.clientHelp')}
        </p>
        {message('clientId')}
      </div>

      <div className="space-y-4">
        <p className="text-sm text-subtle">
          {rich('form.conditionsHelp', {
            code: (chunks) => <code className="font-mono">{chunks}</code>,
            operators: <Ltr>{CONDITION_OPERATORS.join(', ')}</Ltr>,
          })}
        </p>
        {CONDITION_CATEGORIES.map((category) => {
          const error = issues[category];
          return (
            <div key={category}>
              <label
                htmlFor={`policy-${category}`}
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('form.categoryLabel', {
                  category: t(CATEGORY_LABEL_KEYS[category]),
                })}
              </label>
              <textarea
                id={`policy-${category}`}
                rows={4}
                dir="ltr"
                value={form.conditions[category]}
                onChange={(e) =>
                  onChange({
                    ...form,
                    conditions: {
                      ...form.conditions,
                      [category]: e.target.value,
                    },
                  })
                }
                placeholder={CATEGORY_EXAMPLES[category]}
                {...invalid(category)}
                className={`w-full rounded-md border px-3 py-2 font-mono text-sm shadow-sm focus:ring-1 focus:outline-none ${error ? 'border-danger focus:border-danger focus:ring-danger' : 'border-line-strong focus:border-accent focus:ring-accent'}`}
              />
              {error ? (
                message(category)
              ) : (
                <p className="mt-1 text-xs text-subtle">
                  {rich('form.example', {
                    example: (
                      <Ltr className="font-mono">
                        {CATEGORY_EXAMPLES[category]}
                      </Ltr>
                    ),
                  })}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={form.enabled}
            {...invalid('enabled')}
            onChange={(e) => onChange({ ...form, enabled: e.target.checked })}
            className="rounded border-line-strong text-accent focus:ring-accent"
          />
          {t('form.enabled')}
        </label>
        {message('enabled')}
      </div>
    </>
  );
}
