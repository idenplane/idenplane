import { useState, type FormEvent, useCallback } from 'react';
import { isAuthInterruption } from '../../../api/client';
import { useWizardFields } from './useWizardFields';
import { useActionMutation } from '../../../hooks/useActionMutation';
import { saveAdminAccount, type AdminAccountData } from '../../../api/wizard';
import { useWizard } from '../../../context/WizardContext';
import { getErrorMessage } from '../../../utils/getErrorMessage';
import PasswordInput from '../../../components/PasswordInput';
import { useT } from '../../../i18n';

/**
 * Password strength levels for validation feedback
 */
type PasswordStrength = 'weak' | 'fair' | 'good' | 'strong';

function evaluatePasswordStrength(password: string) {
  let score = 0;
  const checks = {
    length: password.length >= 8,
    uppercase: /[A-Z]/.test(password),
    lowercase: /[a-z]/.test(password),
    number: /[0-9]/.test(password),
    special: /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(password),
  };

  if (checks.length) score += 20;
  if (checks.uppercase) score += 20;
  if (checks.lowercase) score += 20;
  if (checks.number) score += 20;
  if (checks.special) score += 20;

  // Bonus for longer passwords
  if (password.length >= 12) score += 10;
  if (password.length >= 16) score += 10;

  score = Math.min(100, score);

  let level: PasswordStrength;
  let color: string;

  if (score < 40) {
    level = 'weak';
    color = 'bg-danger';
  } else if (score < 60) {
    level = 'fair';
    color = 'bg-warning';
  } else if (score < 80) {
    level = 'good';
    color = 'bg-info';
  } else {
    level = 'strong';
    color = 'bg-success';
  }

  return { level, color, score, checks };
}

export default function AdminAccountStep() {
  const { t } = useT('setup-wizard');
  const { draft, formRef, next } = useWizard();
  const [form, setForm] = useState<AdminAccountData>({
    username: draft.adminUsername ?? '',
    email: draft.adminEmail ?? '',
    password: '',
  });
  const [confirmPassword, setConfirmPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const passwordStrength = evaluatePasswordStrength(form.password);
  const { checks } = passwordStrength;
  const passwordsMatch =
    confirmPassword === '' || form.password === confirmPassword;
  const unchanged =
    !!draft.adminUsername &&
    form.username === draft.adminUsername &&
    form.email === draft.adminEmail;

  const mutation = useActionMutation({
    success: ['setup-wizard', 'admin.saved'],
    mutationKey: ['setup-wizard'],
    gcTime: 0,
    mutationFn: () => saveAdminAccount(form),
    onSuccess: next,
  });
  const field = useWizardFields(mutation.error);

  const handleSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      setLocalError(null);

      if (form.username.trim().length < 3 || /[<>]/.test(form.username)) {
        setLocalError(t('admin.usernameInvalid'));
        return;
      }

      if (unchanged && !form.password && !confirmPassword) {
        next();
        return;
      }

      if (form.password !== confirmPassword) {
        setLocalError(t('admin.mismatchError'));
        return;
      }

      if (
        !checks.length ||
        !checks.uppercase ||
        !checks.lowercase ||
        !checks.number
      ) {
        setLocalError(t('admin.tooWeak'));
        return;
      }

      mutation.mutate();
    },
    [form, unchanged, next, confirmPassword, checks, mutation, t],
  );

  return (
    <div className="max-w-xl">
      <div className="mb-6">
        <h2 className="text-xl font-semibold text-fg">{t('admin.title')}</h2>
        <p className="mt-1 text-sm text-subtle">{t('admin.subtitle')}</p>
      </div>

      <form ref={formRef} onSubmit={handleSubmit} className="space-y-6">
        <div>
          <label
            htmlFor="username"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('form.username')}
          </label>
          <input
            id="username"
            name="username"
            {...field('username')}
            type="text"
            minLength={3}
            required
            value={form.username}
            onChange={(e) => setForm({ ...form, username: e.target.value })}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            placeholder={t('admin.usernamePlaceholder')}
          />
          <p className="mt-1 text-xs text-subtle">{t('admin.usernameHint')}</p>
        </div>

        <div>
          <label
            htmlFor="email"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('admin.email')}
          </label>
          <input
            id="email"
            name="email"
            {...field('email')}
            type="email"
            dir="ltr"
            required
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            placeholder="admin@example.com"
          />
          <p className="mt-1 text-xs text-subtle">{t('admin.emailHint')}</p>
        </div>

        <div>
          <label
            htmlFor="password"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('form.password')}
          </label>
          <PasswordInput
            id="password"
            name="password"
            {...field('password')}
            autoComplete="new-password"
            required={!unchanged || !!confirmPassword}
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          {unchanged && (
            <p className="mt-1 text-xs text-subtle">
              {t('admin.savedPassword')}
            </p>
          )}
          {form.password && (
            <div className="mt-2">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-xs text-subtle">
                  {t('admin.strength')}
                </span>
                <span
                  className={`text-xs font-medium ${passwordStrength.level === 'weak' ? 'text-danger' : passwordStrength.level === 'fair' ? 'text-warning' : passwordStrength.level === 'good' ? 'text-info' : 'text-success'}`}
                >
                  {t(`admin.strength.${passwordStrength.level}`)}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-active">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${passwordStrength.color}`}
                  style={{ width: `${passwordStrength.score}%` }}
                />
              </div>
              <ul className="mt-2 space-y-1 text-xs text-subtle">
                <li className={checks.length ? 'text-success' : ''}>
                  {t('admin.rule.length')}
                </li>
                <li className={checks.uppercase ? 'text-success' : ''}>
                  {t('admin.rule.uppercase')}
                </li>
                <li className={checks.lowercase ? 'text-success' : ''}>
                  {t('admin.rule.lowercase')}
                </li>
                <li className={checks.number ? 'text-success' : ''}>
                  {t('admin.rule.number')}
                </li>
                <li className={checks.special ? 'text-success' : ''}>
                  {t('admin.rule.special')}
                </li>
              </ul>
            </div>
          )}
        </div>

        <div>
          <label
            htmlFor="confirmPassword"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('admin.confirmPassword')}
          </label>
          <PasswordInput
            id="confirmPassword"
            name="confirmPassword"
            autoComplete="new-password"
            required={!unchanged || !!form.password}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className={`w-full rounded-md border px-3 py-2 text-sm shadow-sm focus:ring-1 focus:outline-none ${confirmPassword && !passwordsMatch ? 'border-danger focus:border-danger focus:ring-danger' : 'border-line-strong focus:border-accent focus:ring-accent'}`}
          />
          {confirmPassword && !passwordsMatch && (
            <p className="mt-1 text-xs text-danger">{t('admin.mismatch')}</p>
          )}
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
            {getErrorMessage(mutation.error, t('admin.saveFailed'))}
          </div>
        )}

        <div className="border-t border-line pt-4">
          <div className="flex items-start gap-2">
            <input
              type="checkbox"
              id="acknowledge"
              defaultChecked={unchanged}
              required
              className="mt-1 h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
            />
            <label htmlFor="acknowledge" className="text-sm text-muted">
              {t('admin.acknowledge')}
            </label>
          </div>
        </div>

        <button type="submit" hidden />
      </form>
    </div>
  );
}
