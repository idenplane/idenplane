import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import { getErrorMessage } from '../../utils/getErrorMessage';
import {
  useRef,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useQueryClient } from '@tanstack/react-query';
import type { Realm } from '../../types';
import type { MagicLinkSettings } from '../../types';
import { updateRealm } from '../../api/realms';
import { usePermissions } from '../../hooks/usePermissions';
import { useFormat, useT } from '../../i18n';
import { Alert, Button, Ltr } from '../ui';

type MagicLinkSettingsFormProps = {
  realm: Realm;
};

function seedFromRealm(realm: Realm): MagicLinkSettings {
  return {
    enabled: realm.magicLinkEnabled ?? false,
    expirySeconds: realm.magicLinkExpirySeconds ?? 300,
    rateLimitPerEmail: realm.magicLinkRateLimitPerEmail ?? 3,
    rateLimitWindowSeconds: realm.magicLinkRateLimitWindowSeconds ?? 900,
    emailSubject: realm.magicLinkEmailSubject ?? null,
    emailTemplate: realm.magicLinkEmailTemplate ?? null,
    emailOtpLoginEnabled: realm.emailOtpLoginEnabled ?? false,
  };
}

const MAGIC_LINK_URL = '{{magicLinkUrl}}';
const EMAIL_VAR = '{{email}}';

export default function MagicLinkSettingsForm({
  realm,
}: MagicLinkSettingsFormProps) {
  const { t, rich } = useT('magic-link');
  const format = useFormat();
  const { canManageServer } = usePermissions();
  const queryClient = useQueryClient();

  const [form, setForm] = useState<MagicLinkSettings>(() =>
    seedFromRealm(realm),
  );

  // Reseed the editable form when the realm prop changes (e.g. after a refetch).
  // Adjusting state during render (vs. an effect) avoids an extra render pass.
  const [seededRealm, setSeededRealm] = useState(realm);
  if (realm !== seededRealm) {
    setSeededRealm(realm);
    setForm(seedFromRealm(realm));
  }

  const formRef = useRef<HTMLFormElement>(null);
  const updateMutation = useActionMutation({
    success: ['magic-link', 'saved'],
    mutationFn: () =>
      updateRealm(realm.name, {
        magicLinkEnabled: form.enabled,
        magicLinkExpirySeconds: form.expirySeconds,
        magicLinkRateLimitPerEmail: form.rateLimitPerEmail,
        magicLinkRateLimitWindowSeconds: form.rateLimitWindowSeconds,
        magicLinkEmailSubject: form.emailSubject,
        magicLinkEmailTemplate: form.emailTemplate,
        emailOtpLoginEnabled: form.emailOtpLoginEnabled,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['realm', realm.name] });
      queryClient.invalidateQueries({ queryKey: ['realms'] });
    },
  });

  const errors = normalizeApiError(updateMutation.error).fieldErrors;
  const field = (name: string) =>
    errors[name] &&
    ({
      'aria-invalid': true,
      'aria-description': errors[name].join(' '),
    } as const);
  useEffect(() => {
    if (updateMutation.error)
      formRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [updateMutation.error]);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (canManageServer) updateMutation.mutate();
  }

  const strong = (chunks: ReactNode) => <strong>{chunks}</strong>;

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      className="space-y-8 rounded-lg border border-line bg-surface p-6 shadow-sm"
    >
      <div>
        <h2 className="text-lg font-semibold text-fg">{t('title')}</h2>
        <p className="mt-1 text-sm text-subtle">{t('description')}</p>
      </div>

      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          id="magicLinkEnabled"
          {...field('magicLinkEnabled')}
          checked={form.enabled}
          onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
          className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
        />
        <label
          htmlFor="magicLinkEnabled"
          className="text-sm font-medium text-muted"
        >
          {t('enabled.label')}
        </label>
      </div>
      <p className="ms-6 -mt-4 text-xs text-subtle">
        {rich('enabled.hint', { b: strong })}
      </p>

      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          id="emailOtpLoginEnabled"
          {...field('emailOtpLoginEnabled')}
          checked={form.emailOtpLoginEnabled}
          onChange={(e) =>
            setForm({ ...form, emailOtpLoginEnabled: e.target.checked })
          }
          className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
        />
        <label
          htmlFor="emailOtpLoginEnabled"
          className="text-sm font-medium text-muted"
        >
          {t('emailOtp.label')}
        </label>
      </div>
      <p className="ms-6 -mt-4 text-xs text-subtle">
        {rich('emailOtp.hint', { b: strong })}
      </p>

      <div className="space-y-6">
        <div>
          <label
            htmlFor="expirySeconds"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('expiry.label')}
          </label>
          <div className="flex items-center gap-3">
            <input
              id="expirySeconds"
              {...field('magicLinkExpirySeconds')}
              type="number"
              min={60}
              value={form.expirySeconds}
              onChange={(e) =>
                setForm({ ...form, expirySeconds: Number(e.target.value) })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">{t('seconds')}</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {format.duration(form.expirySeconds)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">{t('expiry.hint')}</p>
        </div>

        <div>
          <label
            htmlFor="rateLimitPerEmail"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('rateLimit.label')}
          </label>
          <input
            id="rateLimitPerEmail"
            {...field('magicLinkRateLimitPerEmail')}
            type="number"
            min={1}
            max={20}
            value={form.rateLimitPerEmail}
            onChange={(e) =>
              setForm({ ...form, rateLimitPerEmail: Number(e.target.value) })
            }
            className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">{t('rateLimit.hint')}</p>
        </div>

        <div>
          <label
            htmlFor="rateLimitWindowSeconds"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('rateLimitWindow.label')}
          </label>
          <div className="flex items-center gap-3">
            <input
              id="rateLimitWindowSeconds"
              {...field('magicLinkRateLimitWindowSeconds')}
              type="number"
              min={60}
              value={form.rateLimitWindowSeconds}
              onChange={(e) =>
                setForm({
                  ...form,
                  rateLimitWindowSeconds: Number(e.target.value),
                })
              }
              className="w-40 rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
            />
            <span className="text-sm text-subtle">{t('seconds')}</span>
            <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">
              {format.duration(form.rateLimitWindowSeconds)}
            </span>
          </div>
          <p className="mt-1 text-xs text-subtle">
            {t('rateLimitWindow.hint')}
          </p>
        </div>
      </div>

      <div className="space-y-4 border-t border-line pt-6">
        <div>
          <h3 className="text-sm font-semibold text-muted">
            {t('email.title')}
          </h3>
          <p className="mt-1 text-xs text-subtle">{t('email.description')}</p>
        </div>

        <div>
          <label
            htmlFor="emailSubject"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('email.subject.label')}
          </label>
          <input
            id="emailSubject"
            {...field('magicLinkEmailSubject')}
            type="text"
            value={form.emailSubject ?? ''}
            onChange={(e) =>
              setForm({ ...form, emailSubject: e.target.value || null })
            }
            placeholder={t('email.subject.placeholder')}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">{t('email.subject.hint')}</p>
        </div>

        <div>
          <label
            htmlFor="emailTemplate"
            className="mb-1.5 block text-sm font-medium text-muted"
          >
            {t('email.template.label')}
          </label>
          <textarea
            id="emailTemplate"
            {...field('magicLinkEmailTemplate')}
            value={form.emailTemplate ?? ''}
            onChange={(e) =>
              setForm({ ...form, emailTemplate: e.target.value || null })
            }
            placeholder={t('email.template.placeholder', {
              url: MAGIC_LINK_URL,
            })}
            rows={6}
            className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
          />
          <p className="mt-1 text-xs text-subtle">
            {rich('email.template.hint', {
              code: (chunks) => <code>{chunks}</code>,
              url: <Ltr>{MAGIC_LINK_URL}</Ltr>,
              email: <Ltr>{EMAIL_VAR}</Ltr>,
            })}
          </p>
        </div>
      </div>

      {updateMutation.isError && !isAuthInterruption(updateMutation.error) && (
        <Alert>{getErrorMessage(updateMutation.error, t('saveFailed'))}</Alert>
      )}

      {!canManageServer && (
        <p className="text-xs text-subtle">{t('readOnly')}</p>
      )}
      <div className="flex justify-end border-t border-line pt-4">
        <Button
          type="submit"
          disabled={!canManageServer}
          loading={updateMutation.isPending}
          loadingLabel={t('saving')}
        >
          {t('common:actions.saveChanges')}
        </Button>
      </div>
    </form>
  );
}
