import { useState, type FormEvent } from 'react';
import type { ApiKeyFormValues } from './apiKeyFormValues';
import { parseIpRanges } from './ipRanges';
import { useT } from '../../i18n';
import { Alert, Button, Input, Ltr } from '../../components/ui';
import { useFormFailure } from './useFormFailure';

/** Documentation ranges only (RFC 5737 / RFC 3849). */
const IP_RANGES_EXAMPLE = '198.51.100.0/24\n203.0.113.7\n2001:db8::/32';

const INPUT =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';
const LABEL = 'mb-1.5 block text-sm font-medium text-muted';

interface Props {
  /** "New API Key" or "Edit API Key ...". */
  title: string;
  submitLabel: string;
  pendingLabel: string;
  initial: ApiKeyFormValues;
  isPending: boolean;
  error: Error | null;
  canWrite: boolean;
  onSubmit: (values: ApiKeyFormValues) => void;
  onCancel: () => void;
}

/** Creates an API key, or changes one's name, scopes, expiry and restrictions. */
export default function ApiKeyForm({
  title,
  submitLabel,
  pendingLabel,
  initial,
  isPending,
  error,
  canWrite,
  onSubmit,
  onCancel,
}: Props) {
  const { t, rich } = useT('service-accounts');
  const { formRef, failure, fieldError } = useFormFailure(error);
  const [form, setForm] = useState(initial);
  const set = <K extends keyof ApiKeyFormValues>(
    field: K,
    value: ApiKeyFormValues[K],
  ) => setForm((f) => ({ ...f, [field]: value }));

  const { ranges, invalid } = parseIpRanges(form.allowedIpRanges);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canWrite || isPending || invalid.length > 0) return;
    onSubmit(form);
  }

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <h3 className="text-base font-semibold text-fg">{title}</h3>

      <fieldset disabled={!canWrite || isPending} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            id="field-key-name"
            label={t('keyForm.name')}
            value={form.name}
            onChange={(e) => set('name', e.target.value)}
            error={fieldError('name')}
          />
          <Input
            id="field-key-scopes"
            label={t('keyForm.scopes')}
            value={form.scopes}
            onChange={(e) => set('scopes', e.target.value)}
            placeholder={t('keyForm.scopesPlaceholder')}
            dir="ltr"
            error={fieldError('scopes')}
          />
        </div>
        <Input
          id="field-key-expiresAt"
          type="date"
          label={t('keyForm.expiresAt')}
          value={form.expiresAt}
          onChange={(e) => set('expiresAt', e.target.value)}
          error={fieldError('expiresAt')}
        />
        <div className="grid gap-4 sm:grid-cols-3">
          <Input
            id="field-key-rpm"
            type="number"
            min={1}
            label={t('keyForm.rateLimitPerMinute')}
            value={form.rateLimitPerMinute}
            onChange={(e) => set('rateLimitPerMinute', e.target.value)}
            error={fieldError('rateLimitPerMinute')}
          />
          <Input
            id="field-key-rpd"
            type="number"
            min={1}
            label={t('keyForm.maxPerDay')}
            value={form.maxRequestsPerDay}
            onChange={(e) => set('maxRequestsPerDay', e.target.value)}
            error={fieldError('maxRequestsPerDay')}
          />
          <Input
            id="field-key-rpm2"
            type="number"
            min={1}
            label={t('keyForm.maxPerMonth')}
            value={form.maxRequestsPerMonth}
            onChange={(e) => set('maxRequestsPerMonth', e.target.value)}
            error={fieldError('maxRequestsPerMonth')}
          />
        </div>
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="field-key-requireIp"
              checked={form.requireIpRestriction}
              aria-invalid={!!fieldError('requireIpRestriction')}
              aria-describedby="key-ip-error"
              onChange={(e) => set('requireIpRestriction', e.target.checked)}
              className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label
              htmlFor="field-key-requireIp"
              className="text-sm font-medium text-muted"
            >
              {t('keyForm.requireIp')}
              <span id="key-ip-error" className="text-xs text-danger">
                {fieldError('requireIpRestriction')}
              </span>
            </label>
          </div>
          <div>
            <label htmlFor="field-key-allowedIpRanges" className={LABEL}>
              {t('keyForm.allowedIpRanges')}
            </label>
            <textarea
              id="field-key-allowedIpRanges"
              rows={4}
              value={form.allowedIpRanges}
              onChange={(e) => set('allowedIpRanges', e.target.value)}
              placeholder={IP_RANGES_EXAMPLE}
              dir="ltr"
              aria-describedby="field-key-allowedIpRanges-hint key-ranges-error"
              aria-invalid={
                invalid.length > 0 || !!fieldError('allowedIpRanges')
              }
              className={`${INPUT} font-mono`}
            />
            <p
              id="field-key-allowedIpRanges-hint"
              className="mt-1 text-xs text-subtle"
            >
              {t('keyForm.allowedIpRangesHint')}
            </p>
            <span id="key-ranges-error" className="text-xs text-danger">
              {fieldError('allowedIpRanges')}
            </span>
            {invalid.length > 0 && (
              <p role="alert" className="mt-1 text-xs text-danger-fg">
                {rich('keyForm.invalidRanges', {
                  ranges: <Ltr>{invalid.join(', ')}</Ltr>,
                })}
              </p>
            )}
            {invalid.length === 0 &&
              form.requireIpRestriction &&
              ranges.length === 0 && (
                <p className="mt-1 text-xs text-warning-fg">
                  {t('keyForm.noRanges')}
                </p>
              )}
            {invalid.length === 0 &&
              !form.requireIpRestriction &&
              ranges.length > 0 && (
                <p className="mt-1 text-xs text-warning-fg">
                  {t('keyForm.notEnforced')}
                </p>
              )}
          </div>
        </div>
      </fieldset>
      {failure && <Alert>{failure.message}</Alert>}
      <div className="flex justify-end gap-3 border-t border-line pt-4">
        <Button variant="secondary" disabled={isPending} onClick={onCancel}>
          {t('common:actions.cancel')}
        </Button>
        <Button
          type="submit"
          loading={isPending}
          loadingLabel={pendingLabel}
          disabled={!canWrite || invalid.length > 0}
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
