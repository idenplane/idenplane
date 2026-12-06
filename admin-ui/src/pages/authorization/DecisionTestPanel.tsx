import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { decideForUser, type UserDecision } from '../../api/authorization';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { useT } from '../../i18n';

const INPUT =
  'w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none';

const BADGE: Record<UserDecision['decision'], string> = {
  PERMIT: 'bg-success-soft text-success-fg',
  DENY: 'bg-danger-soft text-danger-fg',
  NOT_APPLICABLE: 'bg-sunken text-muted',
};

/**
 * Asks the realm's policies about a stored user, with the subject the server
 * builds from that user (the decision API's subject, without token claims).
 */
export default function DecisionTestPanel({ realm }: { realm: string }) {
  const { t } = useT('authorization');
  const [form, setForm] = useState({
    user: '',
    clientId: '',
    action: '',
    resourceType: '',
    resourceId: '',
  });

  const mutation = useMutation({
    mutationFn: () =>
      decideForUser(realm, {
        user: form.user.trim(),
        action: form.action.trim(),
        ...(form.clientId.trim() ? { clientId: form.clientId.trim() } : {}),
        resource: {
          ...(form.resourceType.trim() ? { type: form.resourceType.trim() } : {}),
          ...(form.resourceId.trim() ? { id: form.resourceId.trim() } : {}),
        },
      }),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    mutation.mutate();
  };

  const field = (key: keyof typeof form, label: string, placeholder: string, required = false) => (
    <div>
      <label htmlFor={`decision-${key}`} className="mb-1.5 block text-sm font-medium text-muted">
        {label}
      </label>
      <input
        id={`decision-${key}`}
        value={form[key]}
        required={required}
        placeholder={placeholder}
        dir="ltr"
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        className={INPUT}
      />
    </div>
  );

  return (
    <section className="rounded-lg border border-line bg-surface p-6 shadow-sm">
      <h2 className="text-lg font-semibold text-fg">{t('decision.title')}</h2>
      <p className="mt-1 text-sm text-subtle">{t('decision.intro')}</p>
      <form onSubmit={onSubmit} className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        {field('user', t('decision.user'), t('decision.userPlaceholder'), true)}
        {field('clientId', t('decision.clientId'), 'my-api')}
        {field('action', t('decision.action'), 'read', true)}
        {field('resourceType', t('decision.resourceType'), 'document')}
        {field('resourceId', t('decision.resourceId'), 'doc-42')}
        <div className="flex items-end">
          <button
            type="submit"
            disabled={mutation.isPending}
            className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {mutation.isPending ? t('decision.deciding') : t('decision.decide')}
          </button>
        </div>
      </form>

      {mutation.isError && (
        <div role="alert" className="mt-4 rounded-md bg-danger-soft p-3 text-sm text-danger-fg">
          {getErrorMessage(mutation.error, t('decision.failed'))}
        </div>
      )}

      {mutation.data && (
        <div className="mt-4 space-y-2" aria-live="polite">
          <p className="text-sm text-fg">
            {t('decision.label')}{' '}
            <span
              data-testid="decision"
              className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${BADGE[mutation.data.decision]}`}
            >
              {mutation.data.decision}
            </span>
            {mutation.data.policies.length > 0 && (
              <span className="ms-2 text-xs text-subtle">
                {t('decision.by', { policies: mutation.data.policies.join(', ') })}
              </span>
            )}
          </p>
          <details>
            <summary className="cursor-pointer text-sm text-muted">{t('decision.subject')}</summary>
            <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-sunken p-3 font-mono text-xs text-fg">
              {JSON.stringify(mutation.data.subject, null, 2)}
            </pre>
          </details>
        </div>
      )}
    </section>
  );
}
