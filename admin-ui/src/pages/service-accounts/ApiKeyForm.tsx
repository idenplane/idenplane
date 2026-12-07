import { useState, type FormEvent } from 'react';
import type { ApiKeyFormValues } from './apiKeyFormValues';
import { parseIpRanges } from './ipRanges';
import { useT } from '../../i18n';
import { Ltr } from '../../components/ui';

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
  error: string | null;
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
  const [form, setForm] = useState(initial);
  const set = <K extends keyof ApiKeyFormValues>(
    field: K,
    value: ApiKeyFormValues[K],
  ) => setForm((f) => ({ ...f, [field]: value }));

  const { ranges, invalid } = parseIpRanges(form.allowedIpRanges);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (invalid.length > 0) return;
    onSubmit(form);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <h3 className="text-base font-semibold text-fg">{title}</h3>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label htmlFor="field-key-name" className={LABEL}>
            {t('keyForm.name')}
          </label>
          <input
            id="field-key-name"
            type="text"
            value={form.name}
            onChange={(e) => set('name', e.target.value)}
            className={INPUT}
          />
        </div>
        <div>
          <label htmlFor="field-key-scopes" className={LABEL}>
            {t('keyForm.scopes')}
          </label>
          <input
            id="field-key-scopes"
            type="text"
            value={form.scopes}
            onChange={(e) => set('scopes', e.target.value)}
            placeholder={t('keyForm.scopesPlaceholder')}
            dir="ltr"
            className={INPUT}
          />
        </div>
      </div>

      <div>
        <label htmlFor="field-key-expiresAt" className={LABEL}>
          {t('keyForm.expiresAt')}
        </label>
        <input
          id="field-key-expiresAt"
          type="date"
          value={form.expiresAt}
          onChange={(e) => set('expiresAt', e.target.value)}
          className={INPUT}
        />
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div>
          <label htmlFor="field-key-rpm" className={LABEL}>
            {t('keyForm.rateLimitPerMinute')}
          </label>
          <input
            id="field-key-rpm"
            type="number"
            min={1}
            value={form.rateLimitPerMinute}
            onChange={(e) => set('rateLimitPerMinute', e.target.value)}
            className={INPUT}
          />
        </div>
        <div>
          <label htmlFor="field-key-rpd" className={LABEL}>
            {t('keyForm.maxPerDay')}
          </label>
          <input
            id="field-key-rpd"
            type="number"
            min={1}
            value={form.maxRequestsPerDay}
            onChange={(e) => set('maxRequestsPerDay', e.target.value)}
            className={INPUT}
          />
        </div>
        <div>
          <label htmlFor="field-key-rpm2" className={LABEL}>
            {t('keyForm.maxPerMonth')}
          </label>
          <input
            id="field-key-rpm2"
            type="number"
            min={1}
            value={form.maxRequestsPerMonth}
            onChange={(e) => set('maxRequestsPerMonth', e.target.value)}
            className={INPUT}
          />
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="field-key-requireIp"
            checked={form.requireIpRestriction}
            onChange={(e) => set('requireIpRestriction', e.target.checked)}
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <label
            htmlFor="field-key-requireIp"
            className="text-sm font-medium text-muted"
          >
            {t('keyForm.requireIp')}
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
            aria-describedby="field-key-allowedIpRanges-hint"
            aria-invalid={invalid.length > 0}
            className={`${INPUT} font-mono`}
          />
          <p
            id="field-key-allowedIpRanges-hint"
            className="mt-1 text-xs text-subtle"
          >
            {t('keyForm.allowedIpRangesHint')}
          </p>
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

      {error && (
        <div className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {error}
        </div>
      )}

      <div className="flex justify-end gap-3 border-t border-line pt-4">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-line-strong px-4 py-2 text-sm font-medium text-muted hover:bg-hover"
        >
          {t('common:actions.cancel')}
        </button>
        <button
          type="submit"
          disabled={!canWrite || isPending || invalid.length > 0}
          className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {isPending ? pendingLabel : submitLabel}
        </button>
      </div>
    </form>
  );
}
