import { useState, type FormEvent } from 'react';
import { isAuthInterruption } from '../../../api/client';
import { useWizardFields } from './useWizardFields';
import { Button } from '../../../components/ui';
import { useActionMutation } from '../../../hooks/useActionMutation';
import {
  saveSmtpConfig,
  skipSmtp,
  testSmtp,
  type SmtpConfigData,
} from '../../../api/wizard';
import { useWizard } from '../../../context/WizardContext';
import { getErrorMessage } from '../../../utils/getErrorMessage';
import PasswordInput, {
  SECRET_PLACEHOLDER,
} from '../../../components/PasswordInput';
import { useT } from '../../../i18n';

/**
 * Validates email address format
 */
function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export default function SmtpConfigStep() {
  const { t, rich } = useT('setup-wizard');
  const { draft, formRef, next, setDraft } = useWizard();
  const [form, setForm] = useState<SmtpConfigData>(
    draft.smtpConfig ?? {
      host: '',
      port: 587,
      user: '',
      password: '',
      from: '',
      secure: false,
    },
  );
  const [testEmailTo, setTestEmailTo] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const saved = draft.smtpConfig;
  const hasSettings =
    saved ||
    form.host ||
    form.port !== 587 ||
    form.user ||
    form.password ||
    form.from ||
    form.secure;

  const mutation = useActionMutation({
    success: ['setup-wizard', hasSettings ? 'smtp.saved' : 'smtp.skipped'],
    mutationKey: ['setup-wizard'],
    gcTime: 0,
    mutationFn: () => (hasSettings ? saveSmtpConfig(form) : skipSmtp()),
    onSuccess: next,
  });

  // The server tests the saved settings, so save what is in the form first:
  // otherwise an edit made after the last save would go untested.
  const testEmailMutation = useActionMutation({
    feedback: 'local',
    mutationKey: ['setup-wizard', 'test-email'],
    gcTime: 0,
    mutationFn: async () => {
      const saved = await saveSmtpConfig(form);
      setDraft(saved);
      if (saved.smtpConfig) setForm(saved.smtpConfig);
      const result = await testSmtp({ to: testEmailTo });
      if (!result.success) throw new Error(t('smtp.testFailed'));
    },
  });

  const field = useWizardFields(mutation.error ?? testEmailMutation.error);

  function validate(test: boolean) {
    if (!form.host)
      return t(
        test ? 'smtp.error.hostRequiredForTest' : 'smtp.error.hostRequired',
      );
    if (!isValidEmail(form.from)) return t('smtp.error.fromInvalid');
    if (
      form.password === SECRET_PLACEHOLDER &&
      (!saved?.password ||
        form.host !== saved.host ||
        form.port !== saved.port ||
        (form.user ?? '') !== (saved.user ?? '') ||
        (form.secure ?? false) !== (saved.secure ?? false))
    )
      return t('smtp.error.passwordRequired');
    if (test && !isValidEmail(testEmailTo))
      return t('smtp.error.testToInvalid');
    return null;
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const error = hasSettings ? validate(false) : null;
    setLocalError(error);
    if (!error) mutation.mutate();
  }

  function handleTestEmail() {
    const error = validate(true);
    setLocalError(error);
    if (!error) testEmailMutation.mutate();
  }

  function clearFeedback() {
    setLocalError(null);
    if (mutation.isError) mutation.reset();
    if (!testEmailMutation.isIdle) testEmailMutation.reset();
  }

  return (
    <div className="max-w-xl">
      <div className="mb-6">
        <h2 className="text-xl font-semibold text-fg">{t('smtp.title')}</h2>
        <p className="mt-1 text-sm text-subtle">{t('smtp.subtitle')}</p>
        <div className="mt-3 flex items-start gap-2 rounded-md border border-indigo-100 bg-accent-soft px-3 py-2.5">
          <svg
            className="mt-0.5 h-4 w-4 shrink-0 text-accent"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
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

      <form
        ref={formRef}
        onSubmit={handleSubmit}
        onChange={clearFeedback}
        className="space-y-6"
      >
        <div>
          <label
            htmlFor="smtpHost"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('smtp.host')}
          </label>
          <input
            id="smtpHost"
            name="host"
            {...field('host')}
            type="text"
            dir="ltr"
            value={form.host}
            onChange={(e) => setForm({ ...form, host: e.target.value })}
            placeholder="smtp.example.com"
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">{t('smtp.hostHint')}</p>
        </div>

        <div>
          <label
            htmlFor="smtpPort"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('smtp.port')}
          </label>
          <input
            id="smtpPort"
            name="port"
            {...field('port')}
            type="number"
            dir="ltr"
            min={1}
            max={65535}
            value={form.port}
            onChange={(e) => setForm({ ...form, port: Number(e.target.value) })}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">{t('smtp.portHint')}</p>
        </div>

        <div>
          <label
            htmlFor="smtpFrom"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('smtp.from')}
          </label>
          <input
            id="smtpFrom"
            name="from"
            {...field('from')}
            type="email"
            dir="ltr"
            value={form.from}
            onChange={(e) => setForm({ ...form, from: e.target.value })}
            placeholder="noreply@example.com"
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">{t('smtp.fromHint')}</p>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="smtpUser"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('form.username')}
            </label>
            <input
              id="smtpUser"
              name="user"
              {...field('user')}
              type="text"
              value={form.user || ''}
              onChange={(e) =>
                setForm({ ...form, user: e.target.value || undefined })
              }
              placeholder={t('form.optional')}
              className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="smtpPassword"
              className="mb-1.5 block text-sm font-medium text-muted"
            >
              {t('form.password')}
            </label>
            <PasswordInput
              id="smtpPassword"
              name="password"
              {...field('password')}
              autoComplete="new-password"
              value={form.password || ''}
              onChange={(e) =>
                setForm({ ...form, password: e.target.value || undefined })
              }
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
          <label
            htmlFor="smtpSecure"
            className="text-sm font-medium text-muted"
          >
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

        {mutation.isError && !isAuthInterruption(mutation.error) && (
          <div
            role="alert"
            aria-live="assertive"
            aria-atomic="true"
            className="rounded-md bg-danger-soft p-3 text-sm text-danger-fg"
          >
            {getErrorMessage(mutation.error, t('smtp.saveFailed'))}
          </div>
        )}

        {/* Test Email Section */}
        <div className="rounded-lg border border-line bg-sunken p-4">
          <h3 className="text-sm font-semibold text-fg">
            {t('smtp.testTitle')}
          </h3>
          <p className="mt-1 text-xs text-subtle">{t('smtp.testHint')}</p>
          <div className="mt-3 flex items-end gap-3">
            <div className="flex-1">
              <label
                htmlFor="testEmailTo"
                className="mb-1.5 block text-sm font-medium text-muted"
              >
                {t('smtp.recipient')}
              </label>
              <input
                id="testEmailTo"
                {...field('to')}
                type="email"
                dir="ltr"
                value={testEmailTo}
                onChange={(e) => setTestEmailTo(e.target.value)}
                placeholder="test@example.com"
                className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <Button
              onClick={handleTestEmail}
              loading={testEmailMutation.isPending}
              loadingLabel={t('smtp.sending')}
              disabled={!testEmailTo || !form.host}
            >
              {t('smtp.sendTest')}
            </Button>
          </div>
          {testEmailMutation.isSuccess && (
            <div
              role="status"
              className="mt-3 rounded-md bg-success-soft p-3 text-sm text-success-fg"
            >
              {t('smtp.testSent')}
            </div>
          )}
          {testEmailMutation.isError &&
            !isAuthInterruption(testEmailMutation.error) && (
              <div
                role="alert"
                className="mt-3 rounded-md bg-danger-soft p-3 text-sm text-danger-fg"
              >
                {getErrorMessage(testEmailMutation.error, t('smtp.testFailed'))}
              </div>
            )}
        </div>

        <button type="submit" hidden />
      </form>
    </div>
  );
}
