import { useState, type FormEvent, useCallback } from 'react';
import { useMutation } from '@tanstack/react-query';
import { saveSmtpConfig, testSmtp, type SmtpConfigData } from '../../../api/wizard';
import { useWizard } from '../../../context/WizardContext';
import { getErrorMessage } from '../../../utils/getErrorMessage';
import PasswordInput from '../../../components/PasswordInput';
import { useT } from '../../../i18n';

/**
 * Validates email address format
 */
function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export default function SmtpConfigStep() {
  const { t, rich } = useT('setup-wizard');
  const { setSmtpConfig } = useWizard();
  const [form, setForm] = useState<SmtpConfigData>({
    host: '',
    port: 587,
    user: '',
    password: '',
    from: '',
    secure: false,
  });
  const [testEmailTo, setTestEmailTo] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [testSuccess, setTestSuccess] = useState(false);

  // SMTP config is optional, but if any fields are filled, host and from are required
  const isFormPartiallyFilled = form.host || form.port !== 587 || form.user || form.password || form.from;

  const mutation = useMutation({
    mutationFn: (data: SmtpConfigData) => saveSmtpConfig(data),
    onSuccess: (result) => {
      if (result.smtpConfig) {
        setSmtpConfig(result.smtpConfig);
      }
    },
  });

  // The server tests the saved settings, so save what is in the form first:
  // otherwise an edit made after the last save would go untested.
  const testEmailMutation = useMutation({
    mutationFn: async () => {
      const saved = await saveSmtpConfig(form);
      if (saved.smtpConfig) {
        setSmtpConfig(saved.smtpConfig);
      }
      return testSmtp({ to: testEmailTo });
    },
    onSuccess: () => {
      setTestSuccess(true);
    },
  });

  const handleSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      setLocalError(null);

      // If any SMTP fields are filled, validate required fields
      if (isFormPartiallyFilled) {
        if (!form.host) {
          setLocalError(t('smtp.error.hostRequired'));
          return;
        }
        if (!isValidEmail(form.from)) {
          setLocalError(t('smtp.error.fromInvalid'));
          return;
        }
      }

      // Only save if there's something to save (or skip entirely)
      if (isFormPartiallyFilled) {
        mutation.mutate(form);
      }
    },
    [form, isFormPartiallyFilled, mutation, t],
  );

  const handleTestEmail = useCallback(() => {
    if (!form.host) {
      setLocalError(t('smtp.error.hostRequiredForTest'));
      return;
    }
    if (!isValidEmail(form.from)) {
      setLocalError(t('smtp.error.fromInvalid'));
      return;
    }
    if (!testEmailTo || !isValidEmail(testEmailTo)) {
      setLocalError(t('smtp.error.testToInvalid'));
      return;
    }
    setTestSuccess(false);
    setLocalError(null);
    testEmailMutation.mutate();
  }, [form.host, form.from, testEmailTo, testEmailMutation, t]);

  const handleSkip = useCallback(() => {
    // No SMTP config needed, just proceed
    // The wizard context handles moving to next step
  }, []);

  return (
    <div className="max-w-xl">
      <div className="mb-6">
        <h2 className="text-xl font-semibold text-fg">{t('smtp.title')}</h2>
        <p className="mt-1 text-sm text-subtle">
          {t('smtp.subtitle')}
        </p>
        <div className="mt-3 flex items-start gap-2 rounded-md border border-indigo-100 bg-accent-soft px-3 py-2.5">
          <svg className="mt-0.5 h-4 w-4 shrink-0 text-accent" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <p className="text-xs text-accent">
            {rich('smtp.moreProviders', {
              b: (chunks) => <span className="font-semibold">{chunks}</span>,
              m: (chunks) => <span className="font-medium">{chunks}</span>,
            })}
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <div>
          <label htmlFor="smtpHost" className="mb-1.5 block text-sm font-medium text-muted">
            {t('smtp.host')}
          </label>
          <input
            id="smtpHost"
            name="host"
            type="text"
            dir="ltr"
            value={form.host}
            onChange={(e) => setForm({ ...form, host: e.target.value })}
            placeholder="smtp.example.com"
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {t('smtp.hostHint')}
          </p>
        </div>

        <div>
          <label htmlFor="smtpPort" className="mb-1.5 block text-sm font-medium text-muted">
            {t('smtp.port')}
          </label>
          <input
            id="smtpPort"
            name="port"
            type="number"
            dir="ltr"
            min={1}
            max={65535}
            value={form.port}
            onChange={(e) => setForm({ ...form, port: Number(e.target.value) })}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {t('smtp.portHint')}
          </p>
        </div>

        <div>
          <label htmlFor="smtpFrom" className="mb-1.5 block text-sm font-medium text-muted">
            {t('smtp.from')}
          </label>
          <input
            id="smtpFrom"
            name="from"
            type="email"
            dir="ltr"
            value={form.from}
            onChange={(e) => setForm({ ...form, from: e.target.value })}
            placeholder="noreply@example.com"
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {t('smtp.fromHint')}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="smtpUser" className="mb-1.5 block text-sm font-medium text-muted">
              {t('form.username')}
            </label>
            <input
              id="smtpUser"
              name="user"
              type="text"
              value={form.user || ''}
              onChange={(e) => setForm({ ...form, user: e.target.value || undefined })}
              placeholder={t('form.optional')}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="smtpPassword" className="mb-1.5 block text-sm font-medium text-muted">
              {t('form.password')}
            </label>
            <PasswordInput
              id="smtpPassword"
              name="password"
              value={form.password || ''}
              onChange={(e) => setForm({ ...form, password: e.target.value || undefined })}
              placeholder={t('form.optional')}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="smtpSecure"
            checked={form.secure ?? false}
            onChange={(e) => setForm({ ...form, secure: e.target.checked })}
            className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
          />
          <label htmlFor="smtpSecure" className="text-sm font-medium text-muted">
            {t('smtp.secure')}
          </label>
          <span className="text-xs text-subtle">{t('smtp.secureHint')}</span>
        </div>

        {localError && (
          <div
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg"
          >
            {localError}
          </div>
        )}

        {mutation.isError && (
          <div
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg"
          >
            {getErrorMessage(mutation.error, t('smtp.saveFailed'))}
          </div>
        )}

        {mutation.isSuccess && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-md bg-success-soft p-3 text-sm text-success-fg"
          >
            {t('smtp.saved')}
          </div>
        )}

        {/* Test Email Section */}
        <div className="rounded-lg border border-line bg-sunken p-4">
          <h3 className="text-sm font-semibold text-fg">{t('smtp.testTitle')}</h3>
          <p className="mt-1 text-xs text-subtle">
            {t('smtp.testHint')}
          </p>
          <div className="mt-3 flex items-end gap-3">
            <div className="flex-1">
              <label htmlFor="testEmailTo" className="mb-1.5 block text-sm font-medium text-muted">
                {t('smtp.recipient')}
              </label>
              <input
                id="testEmailTo"
                type="email"
                dir="ltr"
                value={testEmailTo}
                onChange={(e) => setTestEmailTo(e.target.value)}
                placeholder="test@example.com"
                className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={handleTestEmail}
              disabled={testEmailMutation.isPending || !testEmailTo || !form.host}
              className="rounded-md bg-gray-800 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50"
            >
              {testEmailMutation.isPending ? (
                <>
                  <svg className="inline h-4 w-4 animate-spin me-2" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  {t('smtp.sending')}
                </>
              ) : (
                t('smtp.sendTest')
              )}
            </button>
          </div>
          {testSuccess && (
            <div className="mt-3 rounded-md bg-success-soft p-3 text-sm text-success-fg">
              {t('smtp.testSent')}
            </div>
          )}
          {testEmailMutation.isError && (
            <div className="mt-3 rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
              {getErrorMessage(testEmailMutation.error, t('smtp.testFailed'))}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-3 border-t border-line pt-4">
          <button
            type="button"
            onClick={handleSkip}
            className="rounded-md border border-line-strong bg-surface px-4 py-2.5 text-sm font-medium text-muted hover:bg-hover"
          >
            {t('nav.skipForNow')}
          </button>
          <button
            type="submit"
            disabled={mutation.isPending}
            className="flex items-center gap-2 rounded-md bg-accent px-5 py-2.5 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {mutation.isPending ? (
              <>
                <svg className="h-4 w-4 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                <span>{t('form.saving')}</span>
              </>
            ) : (
              <span>{t('form.saveContinue')}</span>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
