import { useState, type FormEvent } from 'react';
import { Navigate } from 'react-router';
import { isAxiosError } from 'axios';
import { changePassword } from '../api/adminAccess';
import { mfaRefusalOf } from '../api/adminMfa';
import { Alert, Button, Card, Input } from '../components/ui';
import { useAuth } from '../hooks/useAuth';
import { usePermissions } from '../hooks/usePermissions';
import { useT, type TranslationKey } from '../i18n';
import { withStepUp } from '../utils/stepUp';

interface PasswordError {
  code?: string;
  violations?: string[];
  minLength?: number;
}

interface Feedback {
  current?: 'password.incorrect';
  next?: TranslationKey<'layout'>[];
  minLength?: number;
  confirm?: 'password.mismatch';
  error?: TranslationKey<'layout'>;
  success?: boolean;
}

const ruleMessages = {
  minLength: 'password.minLength',
  uppercase: 'password.uppercase',
  lowercase: 'password.lowercase',
  digit: 'password.digit',
  special: 'password.special',
  breached: 'password.breached',
} as const;

// Keep only recognised errors. An Axios error also holds the request body.
function failure(error: unknown): Feedback {
  if (mfaRefusalOf(error)) return { error: 'password.verification' };
  const response = isAxiosError<PasswordError>(error) ? error.response : undefined;
  if (response?.status === 429) return { error: 'password.limited' };
  if (response?.status === 409) return { error: 'password.conflict' };
  const data = response?.data;
  switch (data?.code) {
    case 'incorrect_current_password':
      return { current: 'password.incorrect' };
    case 'password_reused':
      return { next: ['password.reused'] };
    case 'password_policy': {
      const messages = Object.entries(ruleMessages)
        .filter(([rule]) => data.violations?.includes(rule))
        .map(([, key]) => key);
      return {
        next: messages.length ? messages : ['password.policy'],
        minLength: data.minLength,
      };
    }
    default:
      return { error: 'password.failed' };
  }
}

export default function ChangePasswordPage() {
  const { t } = useT('layout');
  const { keepToken } = useAuth();
  const { isApiKey } = usePermissions();
  const [feedback, setFeedback] = useState<Feedback>({});
  const [busy, setBusy] = useState(false);

  if (isApiKey) return <Navigate to="/console" replace />;

  const currentError = feedback.current && t(feedback.current);
  const nextError = feedback.next?.map((key) => t(key, { min: feedback.minLength ?? 1 })).join(' ');
  const confirmError = feedback.confirm && t(feedback.confirm);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const current = fields.get('currentPassword') as string;
    const next = fields.get('newPassword') as string;
    if (next !== fields.get('confirmation')) {
      setFeedback({ confirm: 'password.mismatch' });
      return;
    }
    setFeedback({});
    setBusy(true);
    try {
      const token = await withStepUp(() => changePassword(current, next));
      keepToken(token);
      form.reset();
      setFeedback({ success: true });
    } catch (error) {
      setFeedback(failure(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="max-w-lg">
      <h1 className="text-lg font-semibold text-fg">{t('password.title')}</h1>
      <p className="mt-2 text-sm text-muted">{t('password.hint')}</p>
      <form
        method="post"
        className="mt-5 flex flex-col gap-4"
        onSubmit={submit}
        onChange={() => setFeedback({})}
        aria-busy={busy}
        aria-live="polite"
      >
        <Input
          type="password"
          name="currentPassword"
          autoComplete="current-password"
          label={t('password.current')}
          error={currentError}
          aria-description={currentError}
          aria-invalid={!!currentError}
          dir="ltr"
          disabled={busy}
          maxLength={1024}
          required
        />
        <Input
          type="password"
          name="newPassword"
          autoComplete="new-password"
          label={t('password.new')}
          error={nextError}
          aria-description={nextError}
          aria-invalid={!!nextError}
          dir="ltr"
          disabled={busy}
          maxLength={1024}
          required
        />
        <Input
          type="password"
          name="confirmation"
          autoComplete="new-password"
          label={t('password.confirm')}
          error={confirmError}
          aria-description={confirmError}
          aria-invalid={!!confirmError}
          dir="ltr"
          disabled={busy}
          maxLength={1024}
          required
        />
        {feedback.error && <Alert>{t(feedback.error)}</Alert>}
        {feedback.success && (
          <Alert variant="success" role="status">
            {t('password.success')}
          </Alert>
        )}
        <Button className="self-start" type="submit" disabled={busy}>
          {busy ? t('password.changing') : t('password.title')}
        </Button>
      </form>
    </Card>
  );
}
