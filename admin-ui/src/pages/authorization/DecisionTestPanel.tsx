import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  decideForUser,
  evaluatePolicies,
  type PolicyEvaluationRequest,
  type UserDecisionRequest,
} from '../../api/authorization';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { Alert, Button, Input } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useT } from '../../i18n';

const BADGE = {
  PERMIT: 'bg-success-soft text-success-fg',
  ALLOW: 'bg-success-soft text-success-fg',
  DENY: 'bg-danger-soft text-danger-fg',
  NOT_APPLICABLE: 'bg-sunken text-muted',
};

const initialForm = {
  user: '',
  subject: '{}',
  clientId: '',
  action: '',
  resourceType: '',
  resourceId: '',
  ownerId: '',
  resourceAttributes: '',
  ip: '',
  time: '',
  environmentAttributes: '',
};

type Field = keyof typeof initialForm;
type Errors = Partial<Record<Field, string>>;
const paths: Partial<Record<Field, string>> = {
  resourceType: 'resource.type',
  resourceId: 'resource.id',
  ownerId: 'resource.ownerId',
  resourceAttributes: 'resource.attributes',
  ip: 'environment.ip',
  time: 'environment.time',
  environmentAttributes: 'environment.attributes',
};

export default function DecisionTestPanel({ realm }: { realm: string }) {
  const { t } = useT('authorization');
  const formRef = useRef<HTMLFormElement>(null);
  const [hypothetical, setHypothetical] = useState(false);
  const [form, setForm] = useState(initialForm);
  const [errors, setErrors] = useState<Errors>({});

  const mutation = useActionMutation({
    feedback: 'local',
    gcTime: 0,
    mutationFn: async (
      request: UserDecisionRequest | PolicyEvaluationRequest,
    ) =>
      'subject' in request
        ? evaluatePolicies(realm, request)
        : decideForUser(realm, request),
  });
  const failure =
    mutation.error && !isAuthInterruption(mutation.error)
      ? normalizeApiError(mutation.error, { fallback: t('decision.failed') })
      : null;
  const result = mutation.data;

  useEffect(() => {
    const invalid = formRef.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"]',
    );
    const advanced = invalid?.closest('details');
    if (advanced) advanced.open = true;
    invalid?.focus();
  }, [errors, mutation.error]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const found: Errors = {};
    function object(
      key: 'subject' | 'resourceAttributes' | 'environmentAttributes',
    ) {
      if (!form[key].trim()) {
        if (key === 'subject') found.subject = t('test.notObject');
        return undefined;
      }
      try {
        const parsed: unknown = JSON.parse(form[key]);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
        found[key] = t('test.notObject');
      } catch {
        found[key] = t('test.invalidJson');
      }
    }
    const subject = hypothetical ? object('subject') : undefined;
    const attributes = object('resourceAttributes');
    const extra = hypothetical ? undefined : object('environmentAttributes');
    if (!form.action.trim()) found.action = t('test.actionRequired');
    if (!hypothetical && !form.user.trim())
      found.user = t('common:errors.required');
    setErrors(found);
    if (Object.keys(found).length) return;

    const environment = {
      ...(form.ip.trim() && { ip: form.ip.trim() }),
      ...(form.time.trim() && { time: form.time.trim() }),
      ...(extra && { attributes: extra }),
    };
    const context = {
      action: form.action.trim(),
      ...(form.clientId.trim() && { clientId: form.clientId.trim() }),
      resource: {
        ...(form.resourceType.trim() && { type: form.resourceType.trim() }),
        ...(form.resourceId.trim() && { id: form.resourceId.trim() }),
        ...(form.ownerId.trim() && { ownerId: form.ownerId.trim() }),
        ...(attributes && { attributes }),
      },
      ...(Object.keys(environment).length && { environment }),
    };
    mutation.mutate(
      hypothetical
        ? { ...context, subject: subject ?? {} }
        : { ...context, user: form.user.trim() },
    );
  }

  function resetResult() {
    if (Object.keys(errors).length) setErrors({});
    if (!mutation.isIdle) mutation.reset();
  }

  function field(
    key: Field,
    label: string,
    placeholder?: string,
    required = false,
  ) {
    const path = paths[key] ?? key;
    const error =
      errors[key] ??
      Object.entries(failure?.fieldErrors ?? {})
        .find(
          ([name]) =>
            name === path ||
            name.startsWith(path + '.') ||
            name.startsWith(path + '['),
        )?.[1]
        .join(' ');
    const id = 'decision-' + key;
    const props = {
      id,
      required,
      placeholder,
      value: form[key],
      onChange: (
        e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
      ) => {
        resetResult();
        setForm({ ...form, [key]: e.target.value });
      },
    };
    if (
      key !== 'subject' &&
      key !== 'resourceAttributes' &&
      key !== 'environmentAttributes'
    ) {
      return <Input {...props} dir="ltr" label={label} error={error} />;
    }
    return (
      <div>
        <label
          htmlFor={id}
          className="mb-1.5 block text-sm font-medium text-muted"
        >
          {label}
        </label>
        <textarea
          {...props}
          dir="ltr"
          rows={3}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? id + '-error' : undefined}
          className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-fg focus:border-accent"
        />
        {error && (
          <p id={id + '-error'} role="alert" className="text-sm text-danger-fg">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <section className="rounded-lg border border-line bg-surface p-6 shadow-sm">
      <h2 className="text-lg font-semibold text-fg">{t('decision.title')}</h2>
      <form ref={formRef} onSubmit={submit} className="mt-4 space-y-4">
        <fieldset disabled={mutation.isPending} className="space-y-4">
          <div className="flex flex-wrap gap-4 text-sm text-fg">
            {[false, true].map((mode) => (
              <label key={String(mode)} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="decision-mode"
                  checked={mode === hypothetical}
                  onChange={() => {
                    resetResult();
                    setHypothetical(mode);
                  }}
                />
                {t(mode ? 'decision.hypothetical' : 'decision.stored')}
              </label>
            ))}
          </div>
          <p className="text-sm text-subtle">
            {t(hypothetical ? 'decision.hypotheticalHelp' : 'decision.intro')}
          </p>
          {hypothetical &&
            field('subject', t('decision.subjectJson'), undefined, true)}
          <div className="grid gap-4 sm:grid-cols-2">
            {!hypothetical &&
              field(
                'user',
                t('decision.user'),
                t('decision.userPlaceholder'),
                true,
              )}
            {field(
              'clientId',
              t('decision.clientId'),
              t('form.clientPlaceholder'),
            )}
            {field(
              'action',
              t('decision.action'),
              t('decision.actionExample'),
              true,
            )}
            {field(
              'resourceType',
              t('decision.resourceType'),
              t('decision.typeExample'),
            )}
            {field(
              'resourceId',
              t('decision.resourceId'),
              t('decision.idExample'),
            )}
          </div>
          <details>
            <summary className="cursor-pointer text-sm font-medium text-muted">
              {t('decision.advanced')}
            </summary>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              {field('ownerId', t('decision.ownerId'))}
              {field('resourceAttributes', t('decision.resourceAttributes'))}
              {field('ip', t('decision.ip'), t('decision.ipExample'))}
              {field('time', t('decision.time'), t('decision.timeExample'))}
              {!hypothetical &&
                field(
                  'environmentAttributes',
                  t('decision.environmentAttributes'),
                )}
            </div>
          </details>
        </fieldset>
        {failure && <Alert>{failure.message}</Alert>}
        <Button
          type="submit"
          loading={mutation.isPending}
          loadingLabel={t('decision.deciding')}
        >
          {t(hypothetical ? 'decision.evaluate' : 'decision.decide')}
        </Button>
      </form>
      {result && (
        <div className="mt-4 space-y-2 text-sm text-fg">
          <p role="status">
            {t('decision.label')}{' '}
            <span
              dir="ltr"
              data-testid="decision"
              className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${BADGE[result.decision]}`}
            >
              {result.decision}
            </span>
          </p>
          {result.reason && (
            <p dir="auto" className="break-words">
              {result.reason}
            </p>
          )}
          {'policies' in result && result.policies.length > 0 && (
            <p className="text-xs text-subtle">
              {t('decision.by', { policies: result.policies.join(', ') })}
            </p>
          )}
          <details>
            <summary className="cursor-pointer text-sm text-muted">
              {'subject' in result
                ? t('decision.subject')
                : t('decision.details', { n: result.evaluatedCount })}
            </summary>
            <pre
              dir="ltr"
              className="mt-2 max-h-64 overflow-auto rounded-md bg-sunken p-3 font-mono text-xs text-fg"
            >
              {JSON.stringify(
                'subject' in result ? result.subject : result.matchedPolicies,
                null,
                2,
              )}
            </pre>
          </details>
        </div>
      )}
    </section>
  );
}
